#!/usr/bin/env bash
# Despliegue rápido del kiosko con Docker Compose.
# Uso: ./deploy.sh [up|update|down|logs|status|token|help]
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"

COMPOSE=()
NEW_TOKEN=""

info() { printf '  %s\n' "$*"; }
ok() { printf '\342\234\223 %s\n' "$*"; }
fail() { printf '\342\234\227 ERROR: %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
Uso: ./deploy.sh [comando]

Comandos:
  up (por defecto)  Construye y levanta el kiosko y el panel; espera a que respondan.
  update            Reconstruye las imágenes (con --pull) y reinicia los servicios. No toca git.
  pull              Hace git pull --ff-only y después reconstruye y reinicia (código + imágenes).
  down              Detiene y elimina los contenedores (los datos no se tocan).
  logs              Muestra los logs en vivo de ambos servicios.
  status            Estado de los contenedores y comprobación de los puertos locales.
  token             Imprime el token de acceso del panel (ADMIN_TOKEN).
  help              Muestra esta ayuda.

URLs (por defecto escuchan en 0.0.0.0, accesibles desde la LAN):
  Dashboard / kiosko:  http://127.0.0.1:8088/  ·  http://<IP-del-equipo>:8088/
  Panel de config:     http://127.0.0.1:8791/  ·  http://<IP-del-equipo>:8791/
                       <- el túnel de Cloudflare apunta a http://127.0.0.1:8791

KIOSK_BIND y ADMIN_BIND en .env permiten volver a 127.0.0.1 (solo local).
EOF
}

# --------------------------------------------------------------------------- #
# Entorno y .env
# --------------------------------------------------------------------------- #

env_get() {
  local key="$1"
  [[ -f .env ]] || return 0
  grep -E "^${key}=" .env 2>/dev/null | tail -n 1 | cut -d= -f2- || true
}

env_set() {
  local key="$1" value="$2"
  if grep -qE "^${key}=" .env 2>/dev/null; then
    sed -i "s|^${key}=.*|${key}=${value}|" .env
  else
    printf '%s=%s\n' "$key" "$value" >> .env
  fi
}

generate_token() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 24
  else
    od -An -N24 -tx1 /dev/urandom | tr -d ' \n'
  fi
}

is_auth_off() {
  case "$(printf '%s' "${1:-}" | tr '[:upper:]' '[:lower:]')" in
    off | 0 | false | no | disabled) return 0 ;;
    *) return 1 ;;
  esac
}

is_loopback() {
  case "$1" in
    127.0.0.1 | localhost | ::1) return 0 ;;
    *) return 1 ;;
  esac
}

lan_ip() {
  local ip=""
  if command -v ip >/dev/null 2>&1; then
    ip="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i = 1; i <= NF; i++) if ($i == "src") { print $(i + 1); exit }}')" || true
  fi
  if [[ -z "$ip" ]] && command -v hostname >/dev/null 2>&1; then
    ip="$(hostname -I 2>/dev/null | awk '{print $1}')" || true
  fi
  printf '%s' "$ip"
}

ensure_env() {
  local admin_bind
  AUTH_BIND_PROTECTED=0
  if [[ ! -f .env ]]; then
    if [[ -f .env.example ]]; then
      cp .env.example .env
    else
      : > .env
    fi
    chmod 600 .env 2>/dev/null || true
  fi

  [[ -n "$(env_get TZ)" ]] || env_set TZ "America/Mexico_City"
  [[ -n "$(env_get KIOSK_BIND)" ]] || env_set KIOSK_BIND "0.0.0.0"
  [[ -n "$(env_get ADMIN_BIND)" ]] || env_set ADMIN_BIND "0.0.0.0"
  [[ -n "$(env_get KIOSK_PORT)" ]] || env_set KIOSK_PORT "8088"
  [[ -n "$(env_get ADMIN_PORT)" ]] || env_set ADMIN_PORT "8791"
  [[ -n "$(env_get ADMIN_AUTH)" ]] || env_set ADMIN_AUTH "on"

  # Salvaguarda: sin token, el panel no debe quedar abierto en la LAN.
  if is_auth_off "$(env_get ADMIN_AUTH)"; then
    admin_bind="$(env_get ADMIN_BIND)"
    if ! is_loopback "$admin_bind"; then
      env_set ADMIN_BIND "127.0.0.1"
      AUTH_BIND_PROTECTED=1
    fi
  fi

  if [[ -z "$(env_get ADMIN_TOKEN)" ]]; then
    NEW_TOKEN="$(generate_token)"
    env_set ADMIN_TOKEN "$NEW_TOKEN"
  fi

  # El contenedor corre con el UID/GID del dueño de ./data para poder escribir data.json.
  env_set HOST_UID "$(id -u)"
  env_set HOST_GID "$(id -g)"
  chmod 600 .env 2>/dev/null || true
}

# URLs locales y, si el servicio escucha fuera de loopback, URLs de la LAN.
print_endpoints() {
  local kiosk_port="$1" admin_port="$2" kiosk_bind="$3" admin_bind="$4"
  local ip
  ip="$(lan_ip)"
  echo "  Dashboard:                 http://127.0.0.1:${kiosk_port}/"
  echo "  Panel:                     http://127.0.0.1:${admin_port}/"
  if [[ -n "$ip" ]]; then
    if ! is_loopback "$kiosk_bind"; then
      echo "  Dashboard (LAN):           http://${ip}:${kiosk_port}/"
    fi
    if ! is_loopback "$admin_bind"; then
      echo "  Panel (LAN):               http://${ip}:${admin_port}/"
    fi
  fi
}

print_auth_note() {
  local auth="$1"
  if is_auth_off "$auth"; then
    echo "  Autenticación del panel:   desactivada (ADMIN_AUTH=off); el panel queda solo en 127.0.0.1"
  else
    echo "  Token del panel:           $(env_get ADMIN_TOKEN)"
    echo "                             (ADMIN_TOKEN en .env; ./deploy.sh token lo muestra)"
  fi
  if [[ "${AUTH_BIND_PROTECTED:-0}" == "1" ]]; then
    echo
    info "ADMIN_AUTH=off con ADMIN_BIND abierto: se forzó ADMIN_BIND=127.0.0.1 por seguridad."
  fi
}

# --------------------------------------------------------------------------- #
# Docker
# --------------------------------------------------------------------------- #

need_docker() {
  command -v docker >/dev/null 2>&1 || fail "Docker no está instalado. En Rocky Linux: sudo dnf install -y docker-ce docker-compose-plugin (o usa los paquetes de tu distro)."
  docker info >/dev/null 2>&1 || fail "No se puede hablar con el daemon de Docker. Inícialo con: sudo systemctl enable --now docker (y añade tu usuario al grupo docker)."

  if docker compose version >/dev/null 2>&1; then
    COMPOSE=(docker compose)
  elif command -v docker-compose >/dev/null 2>&1; then
    COMPOSE=(docker-compose)
  else
    fail "Falta el plugin de Docker Compose (prueba: sudo dnf install -y docker-compose-plugin)."
  fi
}

http_ok() {
  local url="$1"
  if command -v curl >/dev/null 2>&1; then
    curl -fsS --max-time 2 -o /dev/null "$url" 2>/dev/null
  elif command -v wget >/dev/null 2>&1; then
    wget -q -T 2 -O /dev/null "$url" 2>/dev/null
  elif command -v python3 >/dev/null 2>&1; then
    python3 - "$url" <<'PY' 2>/dev/null
import sys, urllib.request
urllib.request.urlopen(sys.argv[1], timeout=2).read(1)
PY
  else
    return 1
  fi
}

# --------------------------------------------------------------------------- #
# Comandos
# --------------------------------------------------------------------------- #

cmd_up() {
  need_docker
  [[ -f data/data.json ]] || fail "No existe data/data.json. Restaura el archivo antes de desplegar."
  ensure_env

  local kiosk_port admin_port kiosk_bind admin_bind auth
  kiosk_port="$(env_get KIOSK_PORT)"
  admin_port="$(env_get ADMIN_PORT)"
  kiosk_bind="$(env_get KIOSK_BIND)"
  admin_bind="$(env_get ADMIN_BIND)"
  auth="$(env_get ADMIN_AUTH)"

  info "Construyendo y levantando contenedores…"
  "${COMPOSE[@]}" up -d --build --remove-orphans

  info "Esperando a que los servicios respondan…"
  local i web_ok=0 api_ok=0
  for ((i = 1; i <= 45; i++)); do
    http_ok "http://127.0.0.1:${kiosk_port}/data.json" && web_ok=1 || true
    http_ok "http://127.0.0.1:${admin_port}/healthz" && api_ok=1 || true
    if [[ "$web_ok" -eq 1 && "$api_ok" -eq 1 ]]; then
      break
    fi
    sleep 1
  done

  if [[ "$web_ok" -ne 1 || "$api_ok" -ne 1 ]]; then
    "${COMPOSE[@]}" ps || true
    fail "Los servicios no respondieron a tiempo. Revisa los logs con: ./deploy.sh logs"
  fi

  echo
  ok "Kiosko desplegado."
  print_endpoints "$kiosk_port" "$admin_port" "$kiosk_bind" "$admin_bind"
  echo "  Túnel de Cloudflare:       apunta a http://127.0.0.1:${admin_port}"
  print_auth_note "$auth"
  if [[ -n "$NEW_TOKEN" ]]; then
    echo
    info "Se generó un token nuevo en .env (permisos 600)."
  fi
}

cmd_update() {
  need_docker
  info "Reconstruyendo imágenes…"
  "${COMPOSE[@]}" build --pull
  cmd_up_after_build
}

# Actualiza el código desde el remoto y vuelve a desplegar:
#   git pull --ff-only  ->  build --pull  ->  up -d  ->  comprobaciones
cmd_pull() {
  need_docker
  command -v git >/dev/null 2>&1 || fail "git no está instalado."
  git rev-parse --is-inside-work-tree >/dev/null 2>&1 || fail "Esta carpeta no es un repositorio git."
  git remote get-url origin >/dev/null 2>&1 || fail "No hay remoto 'origin' configurado."

  local branch before after dirty
  branch="$(git rev-parse --abbrev-ref HEAD)"
  [[ "$branch" != "HEAD" ]] || fail "Estás en HEAD detached; cámbiate a una rama (por ejemplo main)."
  git rev-parse --abbrev-ref --symbolic-full-name '@{u}' >/dev/null 2>&1 ||
    fail "La rama ${branch} no tiene upstream configurado (git branch --set-upstream-to=origin/${branch})."

  # Solo se comprueban archivos seguidos por git: .env y los respaldos ignorados no estorban.
  dirty="$(git status --porcelain --untracked-files=no)"
  if [[ -n "$dirty" ]]; then
    printf '%s\n' "$dirty" >&2
    fail "Hay cambios locales sin commitear en archivos del repositorio. Haz commit, guárdalos o descártalos antes de ./deploy.sh pull."
  fi

  before="$(git rev-parse --short HEAD)"
  info "Trayendo cambios con git pull --ff-only (${branch})…"
  git pull --ff-only || fail "git pull --ff-only falló. No se reconstruyó nada; revisa el estado de la rama."
  after="$(git rev-parse --short HEAD)"

  if [[ "$before" == "$after" ]]; then
    info "Sin commits nuevos (${after})."
  else
    info "Código actualizado: ${before} -> ${after}"
    git --no-pager log --oneline "${before}..${after}" | sed 's/^/    /' || true
  fi

  ensure_env
  info "Reconstruyendo imágenes…"
  "${COMPOSE[@]}" build --pull
  cmd_up_after_build
}

cmd_up_after_build() {
  ensure_env
  local kiosk_port admin_port kiosk_bind admin_bind auth
  kiosk_port="$(env_get KIOSK_PORT)"
  admin_port="$(env_get ADMIN_PORT)"
  kiosk_bind="$(env_get KIOSK_BIND)"
  admin_bind="$(env_get ADMIN_BIND)"
  auth="$(env_get ADMIN_AUTH)"
  info "Reiniciando servicios…"
  "${COMPOSE[@]}" up -d --remove-orphans
  local i web_ok=0 api_ok=0
  for ((i = 1; i <= 45; i++)); do
    http_ok "http://127.0.0.1:${kiosk_port}/data.json" && web_ok=1 || true
    http_ok "http://127.0.0.1:${admin_port}/healthz" && api_ok=1 || true
    if [[ "$web_ok" -eq 1 && "$api_ok" -eq 1 ]]; then
      break
    fi
    sleep 1
  done
  if [[ "$web_ok" -ne 1 || "$api_ok" -ne 1 ]]; then
    "${COMPOSE[@]}" ps || true
    fail "Los servicios no respondieron tras la actualización. Revisa: ./deploy.sh logs"
  fi
  ok "Kiosko actualizado."
  print_endpoints "$kiosk_port" "$admin_port" "$kiosk_bind" "$admin_bind"
  print_auth_note "$auth"
}

cmd_down() {
  need_docker
  "${COMPOSE[@]}" down
  ok "Contenedores detenidos. Tus datos siguen en data/data.json."
}

cmd_logs() {
  need_docker
  "${COMPOSE[@]}" logs -f --tail=100
}

cmd_status() {
  need_docker
  ensure_env
  local kiosk_port admin_port kiosk_bind admin_bind ip
  kiosk_port="$(env_get KIOSK_PORT)"
  admin_port="$(env_get ADMIN_PORT)"
  kiosk_bind="$(env_get KIOSK_BIND)"
  admin_bind="$(env_get ADMIN_BIND)"
  ip="$(lan_ip)"
  "${COMPOSE[@]}" ps
  echo
  if http_ok "http://127.0.0.1:${kiosk_port}/data.json"; then
    ok "Dashboard respondiendo en http://127.0.0.1:${kiosk_port}/"
  else
    echo "✗ Dashboard sin respuesta en http://127.0.0.1:${kiosk_port}/"
  fi
  if http_ok "http://127.0.0.1:${admin_port}/healthz"; then
    ok "Panel respondiendo en http://127.0.0.1:${admin_port}/"
  else
    echo "✗ Panel sin respuesta en http://127.0.0.1:${admin_port}/"
  fi
  if [[ -n "$ip" ]]; then
    if ! is_loopback "$kiosk_bind"; then
      if http_ok "http://${ip}:${kiosk_port}/data.json"; then
        ok "Dashboard accesible en la LAN: http://${ip}:${kiosk_port}/"
      else
        echo "✗ Dashboard sin respuesta en la LAN (http://${ip}:${kiosk_port}/); revisa el firewall"
      fi
    fi
    if ! is_loopback "$admin_bind"; then
      if http_ok "http://${ip}:${admin_port}/healthz"; then
        ok "Panel accesible en la LAN: http://${ip}:${admin_port}/"
      else
        echo "✗ Panel sin respuesta en la LAN (http://${ip}:${admin_port}/); revisa el firewall"
      fi
    fi
  fi
  if [[ "${AUTH_BIND_PROTECTED:-0}" == "1" ]]; then
    echo
    info "ADMIN_AUTH=off con ADMIN_BIND abierto: se forzó ADMIN_BIND=127.0.0.1 por seguridad."
  fi
}

cmd_token() {
  ensure_env
  env_get ADMIN_TOKEN
  echo
}

# --------------------------------------------------------------------------- #

case "${1:-up}" in
  up | start)
    cmd_up
    ;;
  update)
    cmd_update
    ;;
  pull)
    cmd_pull
    ;;
  down | stop)
    cmd_down
    ;;
  logs)
    cmd_logs
    ;;
  status | ps)
    cmd_status
    ;;
  token)
    cmd_token
    ;;
  help | -h | --help)
    usage
    ;;
  *)
    usage >&2
    exit 1
    ;;
esac
