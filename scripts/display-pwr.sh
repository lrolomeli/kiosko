#!/usr/bin/env bash
# Enciende, apaga o consulta la pantalla del equipo. Sin temporizadores:
# tú decides cuándo ejecutarlo (a mano, por SSH o con un atajo del compositor).
#
# Uso: display-pwr.sh on|off|toggle|status
#
# Entornos soportados (se detectan solos):
#   niri      -> niri msg output <salida> on|off
#   Hyprland  -> hyprctl dispatch dpms on|off
#   Sway      -> swaymsg "output * power on|off"
#   X11       -> xset dpms force on|off
#
# Si lo ejecutas por SSH, las variables del entorno gráfico no están disponibles:
# exporta NIRI_SOCKET / WAYLAND_DISPLAY / DISPLAY antes de llamarlo, o fuerza el
# entorno con DISPLAY_PWR_ENV=niri|hyprland|sway|x11.
set -euo pipefail

ACTION="${1:-status}"
STATE_FILE="${XDG_RUNTIME_DIR:-/tmp}/kiosko-display.state"
OUTPUTS_FILE="${STATE_FILE}.outputs"

usage() {
  echo "Uso: $(basename "$0") on|off|toggle|status" >&2
}

save_state() { printf '%s\n' "$1" > "$STATE_FILE" 2>/dev/null || true; }
last_state() {
  if [[ -f "$STATE_FILE" ]]; then cat "$STATE_FILE"; else echo "desconocido"; fi
}

detect_env() {
  if [[ -n "${DISPLAY_PWR_ENV:-}" ]]; then
    echo "$DISPLAY_PWR_ENV"
    return
  fi
  if [[ -n "${NIRI_SOCKET:-}" ]] && command -v niri >/dev/null 2>&1; then
    echo "niri"
  elif [[ -n "${HYPRLAND_INSTANCE_SIGNATURE:-}" ]] && command -v hyprctl >/dev/null 2>&1; then
    echo "hyprland"
  elif [[ -n "${SWAYSOCK:-}" ]] && command -v swaymsg >/dev/null 2>&1; then
    echo "sway"
  elif [[ -n "${DISPLAY:-}" ]] && command -v xset >/dev/null 2>&1; then
    echo "x11"
  else
    echo "unknown"
  fi
}

niri_outputs() {
  if command -v python3 >/dev/null 2>&1; then
    niri msg -j outputs | python3 -c 'import json, sys; print("\n".join(json.load(sys.stdin).keys()))'
  elif command -v jq >/dev/null 2>&1; then
    niri msg -j outputs | jq -r 'keys[]'
  else
    echo "ERROR: para listar las salidas de niri hace falta python3 o jq." >&2
    return 1
  fi
}

niri_off() {
  local outputs=() out
  mapfile -t outputs < <(niri_outputs || true)
  if [[ ${#outputs[@]} -eq 0 ]]; then
    echo "niri no reporta salidas activas; puede que ya estén apagadas."
    save_state "off"
    return 0
  fi
  printf '%s\n' "${outputs[@]}" > "$OUTPUTS_FILE" 2>/dev/null || true
  for out in "${outputs[@]}"; do
    niri msg output "$out" off >/dev/null
  done
  echo "Pantalla: off (niri; salidas: ${outputs[*]})"
}

niri_on() {
  local names=() out
  # Salidas activas ahora mismo + las que se apagaron la última vez
  # (cuando una salida está apagada, niri puede dejar de listarla).
  mapfile -t names < <(
    {
      niri_outputs 2>/dev/null || true
      [[ -f "$OUTPUTS_FILE" ]] && cat "$OUTPUTS_FILE"
    } | awk 'NF && !seen[$0]++'
  )
  if [[ ${#names[@]} -eq 0 ]]; then
    echo "ERROR: niri no reporta salidas conectadas y no hay salidas guardadas." >&2
    return 1
  fi
  for out in "${names[@]}"; do
    niri msg output "$out" on >/dev/null 2>&1 || true
  done
  echo "Pantalla: on (niri; salidas: ${names[*]})"
}

apply() {
  local action="$1" env_kind
  env_kind="$(detect_env)"
  case "$env_kind" in
    niri)
      if [[ "$action" == "off" ]]; then niri_off; else niri_on; fi
      ;;
    hyprland)
      hyprctl dispatch dpms "$action" >/dev/null
      echo "Pantalla: $action (Hyprland)"
      ;;
    sway)
      swaymsg "output * power $action" >/dev/null
      echo "Pantalla: $action (Sway)"
      ;;
    x11)
      xset dpms force "$action"
      echo "Pantalla: $action (X11)"
      ;;
    *)
      echo "ERROR: no se detectó un entorno gráfico soportado (niri, Hyprland, Sway o X11)." >&2
      echo "Si lo ejecutas por SSH, exporta NIRI_SOCKET / WAYLAND_DISPLAY / DISPLAY o define DISPLAY_PWR_ENV." >&2
      return 2
      ;;
  esac
  save_state "$action"
}

show_status() {
  local env_kind
  env_kind="$(detect_env)"
  echo "Entorno detectado: ${env_kind}"
  echo "Último estado conocido: $(last_state)"
  case "$env_kind" in
    niri)
      echo "Salidas activas:"
      niri msg outputs | grep -E '^Output ' || echo "  (ninguna)"
      ;;
    hyprland)
      hyprctl monitors | grep -E '^Monitor ' || true
      ;;
    sway)
      swaymsg -t get_outputs -r 2>/dev/null | grep -E '^(Output|  Current mode)' || true
      ;;
    x11)
      xset q | grep -iE 'DPMS|Monitor is' || true
      ;;
    *)
      echo "No se detectó entorno gráfico soportado. Si lo llamas por SSH, exporta las variables del entorno o DISPLAY_PWR_ENV."
      ;;
  esac
}

case "$ACTION" in
  on | off)
    apply "$ACTION"
    ;;
  toggle)
    case "$(last_state)" in
      on) apply off ;;
      *) apply on ;;
    esac
    ;;
  status)
    show_status
    ;;
  help | -h | --help)
    usage
    ;;
  *)
    usage
    exit 1
    ;;
esac
