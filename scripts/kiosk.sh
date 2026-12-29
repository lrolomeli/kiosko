#!/usr/bin/env bash
# Lanza el dashboard a pantalla completa en modo kiosco.
# No instala autostart ni deja nada corriendo por sí solo: se ejecuta a mano
# (o se engancha al arranque del entorno gráfico cuando lo necesites).
#
# Variables opcionales:
#   KIOSK_URL        URL del dashboard        (por defecto http://127.0.0.1:8088/)
#   KIOSK_BROWSER    Navegador a usar         (por defecto autodetecta Chromium/Brave/Chrome)
#   KIOSK_WAIT       Segundos de espera       (por defecto 60)
set -euo pipefail

URL="${KIOSK_URL:-http://127.0.0.1:8088/}"
WAIT_SECONDS="${KIOSK_WAIT:-60}"
HEALTH_URL="${URL%/}/data.json"

# 1) Elegir navegador
BROWSER="${KIOSK_BROWSER:-}"
if [[ -z "$BROWSER" ]]; then
  for candidate in chromium chromium-browser brave-browser google-chrome-stable google-chrome; do
    if command -v "$candidate" >/dev/null 2>&1; then
      BROWSER="$candidate"
      break
    fi
  done
fi
if [[ -z "$BROWSER" ]]; then
  echo "ERROR: no se encontró Chromium, Brave ni Chrome. Instala uno o define KIOSK_BROWSER." >&2
  exit 1
fi

# 2) Esperar a que el servidor local responda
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

echo "Esperando a que responda ${URL} …"
deadline=$(( $(date +%s) + WAIT_SECONDS ))
until http_ok "$HEALTH_URL"; do
  if (( $(date +%s) >= deadline )); then
    echo "ERROR: el servidor no respondió en ${WAIT_SECONDS}s. ¿Ya ejecutaste ./deploy.sh?" >&2
    exit 1
  fi
  sleep 1
done

# 3) Lanzar el navegador en modo kiosco
#    (el puntero se oculta por CSS; el botón de recarga aparece solo al pasar el ratón)
exec "$BROWSER" \
  --kiosk \
  --noerrdialogs \
  --disable-infobars \
  --no-first-run \
  --no-default-browser-check \
  --disable-session-crashed-bubble \
  --disable-features=Translate,MediaRouter,OptimizationHints \
  --password-store=basic \
  --check-for-update-interval=31536000 \
  "$URL"
