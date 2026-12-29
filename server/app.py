#!/usr/bin/env python3
"""API mínima del kiosko: datos públicos, panel de administración y sesión.

Solo usa la biblioteca estándar de Python. La fuente de verdad es
DATA_DIR/data.json; las escrituras son atómicas y dejan DATA_DIR/data.json.bak.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import math
import os
import re
import secrets
import shutil
import sys
import threading
import time
import uuid
from datetime import date, datetime, timedelta
from http import cookies
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

# --------------------------------------------------------------------------- #
# Configuración
# --------------------------------------------------------------------------- #

DATA_DIR = Path(os.environ.get("DATA_DIR", "/data"))
ADMIN_DIR = Path(os.environ.get("ADMIN_DIR", "/admin"))
DATA_FILE = DATA_DIR / "data.json"
BACKUP_FILE = DATA_DIR / "data.json.bak"
API_PORT = int(os.environ.get("API_PORT", "8000"))

TZ_NAME = os.environ.get("TZ", "America/Mexico_City").strip() or "America/Mexico_City"
try:
    TZ = ZoneInfo(TZ_NAME)
except ZoneInfoNotFoundError:  # imagen sin tzdata: México permanece en UTC-6
    from datetime import timezone

    TZ = timezone(timedelta(hours=-6), "America/Mexico_City")

ADMIN_TOKEN = os.environ.get("ADMIN_TOKEN", "").strip()
_auth_mode = os.environ.get("ADMIN_AUTH", "on").strip().lower()
AUTH_REQUIRED = _auth_mode not in ("off", "0", "false", "no", "disabled")

SESSION_COOKIE = "kiosk_admin"
SESSION_TTL = 30 * 24 * 3600  # 30 días
MAX_BODY = 1_000_000  # 1 MiB

WEEKDAYS = ["lunes", "martes", "miercoles", "jueves", "viernes", "sabado", "domingo"]
PRIORITIES = ["alta", "media", "baja"]
DIET_TYPES = ["persona", "mascotas"]

TIME_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
ID_RE = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")

ADMIN_STATIC = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/index.html": ("index.html", "text/html; charset=utf-8"),
    "/admin.css": ("admin.css", "text/css; charset=utf-8"),
    "/admin.js": ("admin.js", "text/javascript; charset=utf-8"),
}

DATA_LOCK = threading.Lock()
LOGIN_LOCK = threading.Lock()


# --------------------------------------------------------------------------- #
# Utilidades de fecha y validación
# --------------------------------------------------------------------------- #


class ValidationError(Exception):
    """Error de validación con mensaje pensado para mostrar en el panel."""


def now_local() -> datetime:
    return datetime.now(TZ)


def today_iso() -> str:
    return now_local().date().isoformat()


def parse_iso_date(value: object, field: str) -> date:
    if not isinstance(value, str) or not DATE_RE.match(value):
        raise ValidationError(f"{field}: usa el formato AAAA-MM-DD")
    try:
        return date.fromisoformat(value)
    except ValueError as exc:
        raise ValidationError(f"{field}: la fecha no existe") from exc


def new_id(prefix: str, used: set[str]) -> str:
    while True:
        candidate = f"{prefix}-{uuid.uuid4().hex[:10]}"
        if candidate not in used:
            used.add(candidate)
            return candidate


def clean_id(value: object, prefix: str, used: set[str]) -> str:
    if isinstance(value, str) and ID_RE.match(value) and value not in used:
        used.add(value)
        return value
    return new_id(prefix, used)


def as_text(value: object, field: str, max_len: int, *, required: bool = True) -> str:
    if value is None:
        value = ""
    if not isinstance(value, str):
        raise ValidationError(f"{field}: debe ser texto")
    text = value.strip()
    if required and not text:
        raise ValidationError(f"{field}: no puede estar vacío")
    if len(text) > max_len:
        raise ValidationError(f"{field}: máximo {max_len} caracteres")
    return text


def as_bool(value: object, field: str) -> bool:
    if isinstance(value, bool):
        return value
    raise ValidationError(f"{field}: debe ser verdadero o falso")


def as_optional_time(value: object, field: str) -> str:
    if value is None or value == "":
        return ""
    if not isinstance(value, str) or not TIME_RE.match(value):
        raise ValidationError(f"{field}: usa el formato HH:MM o déjalo vacío")
    return value


def as_int(value: object, field: str, lo: int, hi: int) -> int:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValidationError(f"{field}: debe ser un número entero")
    if isinstance(value, float) and (not value.is_integer() or not math.isfinite(value)):
        raise ValidationError(f"{field}: debe ser un número entero")
    number = int(value)
    if number < lo or number > hi:
        raise ValidationError(f"{field}: debe estar entre {lo} y {hi}")
    return number


def as_progress(value: object, field: str) -> int | float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValidationError(f"{field}: debe ser un número entre 0 y 100")
    number = float(value)
    if number < 0 or number > 100:
        raise ValidationError(f"{field}: debe estar entre 0 y 100")
    return int(number) if number.is_integer() else round(number, 2)


# --------------------------------------------------------------------------- #
# Normalización del documento
# --------------------------------------------------------------------------- #


def normalize_pendientes(raw: object) -> list[dict]:
    if not isinstance(raw, list):
        raise ValidationError("pendientes: debe ser una lista")
    used: set[str] = set()
    result = []
    for i, item in enumerate(raw, start=1):
        if not isinstance(item, dict):
            raise ValidationError(f"pendientes[{i}]: elemento inválido")
        tarea = as_text(item.get("tarea"), f"pendientes[{i}].tarea", 300)
        prioridad = item.get("prioridad", "media")
        if prioridad not in PRIORITIES:
            raise ValidationError(f"pendientes[{i}].prioridad: usa alta, media o baja")
        result.append(
            {
                "id": clean_id(item.get("id"), "p", used),
                "tarea": tarea,
                "prioridad": prioridad,
                "hecho": as_bool(item.get("hecho", False), f"pendientes[{i}].hecho"),
            }
        )
    return result


def normalize_metas(raw: object) -> list[dict]:
    if not isinstance(raw, list):
        raise ValidationError("metas: debe ser una lista")
    used: set[str] = set()
    result = []
    for i, item in enumerate(raw, start=1):
        if not isinstance(item, dict):
            raise ValidationError(f"metas[{i}]: elemento inválido")
        inicio_raw = item.get("inicio")
        inicio = None
        if inicio_raw not in (None, ""):
            inicio = parse_iso_date(inicio_raw, f"metas[{i}].inicio").isoformat()
        unidad = item.get("unidad", "%")
        if not isinstance(unidad, str) or not unidad.strip():
            unidad = "%"
        resultado = {
            "id": clean_id(item.get("id"), "m", used),
            "titulo": as_text(item.get("titulo"), f"metas[{i}].titulo", 160),
            "plazo": as_text(item.get("plazo"), f"metas[{i}].plazo", 60, required=False),
            "progreso": as_progress(item.get("progreso", 0), f"metas[{i}].progreso"),
            "unidad": unidad.strip()[:6],
            "inicio": inicio,
            "dias": as_int(item.get("dias", 30), f"metas[{i}].dias", 1, 3650),
        }
        result.append(resultado)
    return result


def normalize_rutina(raw: object) -> dict:
    if not isinstance(raw, dict):
        raise ValidationError("rutina: debe ser un objeto con los días de la semana")
    result = {}
    for day in WEEKDAYS:
        result[day] = as_text(raw.get(day, ""), f"rutina.{day}", 500, required=False)
    return result


def normalize_dieta(raw: object, today: str) -> list[dict]:
    if not isinstance(raw, list):
        raise ValidationError("dieta: debe ser una lista")
    used: set[str] = set()
    result = []
    for i, item in enumerate(raw, start=1):
        if not isinstance(item, dict):
            raise ValidationError(f"dieta[{i}]: elemento inválido")
        hora = item.get("hora", "")
        if hora is None:
            hora = ""
        if not isinstance(hora, str) or (hora != "" and not TIME_RE.match(hora)):
            raise ValidationError(f"dieta[{i}].hora: usa el formato HH:MM o déjalo vacío")
        tipo = item.get("tipo", "persona")
        if tipo not in DIET_TYPES:
            raise ValidationError(f"dieta[{i}].tipo: usa persona o mascotas")
        if "fecha_hecho" in item:
            fecha_hecho = item.get("fecha_hecho")
        else:
            # Compatibilidad: si solo llega "hecho", se interpreta como hecho hoy.
            fecha_hecho = today if item.get("hecho") is True else None
        if fecha_hecho in (None, ""):
            fecha_hecho = None
        else:
            parsed = parse_iso_date(fecha_hecho, f"dieta[{i}].fecha_hecho")
            # Una fecha futura (reloj desfasado) se trata como hoy.
            fecha_hecho = min(parsed, date.fromisoformat(today)).isoformat()
        result.append(
            {
                "id": clean_id(item.get("id"), "d", used),
                "comida": as_text(item.get("comida"), f"dieta[{i}].comida", 80),
                "hora": hora,
                "detalle": as_text(item.get("detalle"), f"dieta[{i}].detalle", 300, required=False),
                "tipo": tipo,
                "hecho": fecha_hecho == today,
                "fecha_hecho": fecha_hecho,
            }
        )
    return result


def normalize_document(raw: object, today: str) -> dict:
    if not isinstance(raw, dict):
        raise ValidationError("El documento debe ser un objeto JSON")
    return {
        "enfoque_del_dia": as_text(raw.get("enfoque_del_dia"), "enfoque_del_dia", 500, required=False),
        "pendientes": normalize_pendientes(raw.get("pendientes", [])),
        "metas": normalize_metas(raw.get("metas", [])),
        "hora_rutina": as_optional_time(raw.get("hora_rutina", ""), "hora_rutina"),
        "rutina": normalize_rutina(raw.get("rutina", {})),
        "dieta": normalize_dieta(raw.get("dieta", []), today),
    }


def effective_view(doc: dict, today: str) -> dict:
    """Copia para leer: los checks de dieta solo cuentan si son de hoy."""
    view = json.loads(json.dumps(doc))
    view["_hoy"] = today
    for item in view.get("dieta", []):
        if "fecha_hecho" in item:
            item["hecho"] = item.get("fecha_hecho") == today
    view["_resumen"] = {
        "pendientes_hechos": sum(1 for p in view.get("pendientes", []) if p.get("hecho")),
        "pendientes_total": len(view.get("pendientes", [])),
        "comidas_hechas": sum(1 for d in view.get("dieta", []) if d.get("hecho")),
        "comidas_total": len(view.get("dieta", [])),
    }
    return view


# --------------------------------------------------------------------------- #
# Persistencia
# --------------------------------------------------------------------------- #


def read_document() -> dict:
    """Lee data.json del disco. Debe llamarse con DATA_LOCK tomado."""
    try:
        with open(DATA_FILE, "r", encoding="utf-8") as fh:
            doc = json.load(fh)
    except FileNotFoundError as exc:
        raise RuntimeError(f"No existe {DATA_FILE}") from exc
    except (OSError, json.JSONDecodeError) as exc:
        raise RuntimeError(f"No se pudo leer {DATA_FILE}: {exc}") from exc
    if not isinstance(doc, dict):
        raise RuntimeError(f"{DATA_FILE} no contiene un objeto JSON")
    return doc


def write_document(doc: dict) -> None:
    """Escritura atómica con respaldo. Debe llamarse con DATA_LOCK tomado."""
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(doc, ensure_ascii=False, indent=2) + "\n"
    tmp = DATA_DIR / f".data.json.{os.getpid()}.{secrets.token_hex(4)}.tmp"
    try:
        with open(tmp, "w", encoding="utf-8") as fh:
            fh.write(payload)
            fh.flush()
            os.fsync(fh.fileno())
        if DATA_FILE.exists():
            try:
                shutil.copy2(DATA_FILE, BACKUP_FILE)
            except OSError as exc:
                print(f"[aviso] no se pudo crear el respaldo: {exc}", file=sys.stderr)
        os.replace(tmp, DATA_FILE)
    finally:
        try:
            if tmp.exists():
                tmp.unlink()
        except OSError:
            pass
    try:
        dir_fd = os.open(DATA_DIR, os.O_RDONLY)
        try:
            os.fsync(dir_fd)
        finally:
            os.close(dir_fd)
    except OSError:
        pass


# --------------------------------------------------------------------------- #
# Sesión del panel
# --------------------------------------------------------------------------- #


def session_key() -> bytes:
    return hashlib.sha256(("kiosk-admin-session:" + ADMIN_TOKEN).encode("utf-8")).digest()


def make_session_value() -> str:
    expires = int(time.time()) + SESSION_TTL
    sig = hmac.new(session_key(), str(expires).encode("ascii"), hashlib.sha256).hexdigest()
    return f"{expires}.{sig}"


def valid_session_value(value: str | None) -> bool:
    if not AUTH_REQUIRED:
        return True
    if not value or "." not in value:
        return False
    expires_raw, sig = value.split(".", 1)
    if not expires_raw.isdigit():
        return False
    expected = hmac.new(session_key(), expires_raw.encode("ascii"), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig, expected):
        return False
    return int(expires_raw) > int(time.time())


# --------------------------------------------------------------------------- #
# HTTP
# --------------------------------------------------------------------------- #


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "kiosko-api/1.0"
    sys_version = ""

    # ---- helpers ---------------------------------------------------------- #

    def log_message(self, fmt: str, *args) -> None:  # noqa: A003
        stamp = now_local().strftime("%Y-%m-%d %H:%M:%S")
        sys.stdout.write(f"[{stamp}] {self.address_string()} {fmt % args}\n")
        sys.stdout.flush()

    def send_body(self, status: int, body: bytes, content_type: str, extra: dict | None = None) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        for key, value in (extra or {}).items():
            self.send_header(key, value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_json(self, status: int, payload: dict, extra: dict | None = None) -> None:
        headers = {"Cache-Control": "no-store"}
        headers.update(extra or {})
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_body(status, body, "application/json; charset=utf-8", headers)

    def send_error_json(self, status: int, message: str) -> None:
        self.send_json(status, {"error": message})

    def read_json_body(self) -> dict:
        length_raw = self.headers.get("Content-Length")
        if length_raw is None:
            raise ValidationError("Falta Content-Length")
        try:
            length = int(length_raw)
        except ValueError as exc:
            raise ValidationError("Content-Length inválido") from exc
        if length < 0 or length > MAX_BODY:
            raise BodyTooLarge()
        raw = self.rfile.read(length) if length else b""
        if not raw:
            raise ValidationError("El cuerpo de la petición está vacío")
        try:
            payload = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise ValidationError("El cuerpo no es JSON válido") from exc
        if not isinstance(payload, dict):
            raise ValidationError("El cuerpo debe ser un objeto JSON")
        return payload

    def session_cookie_value(self) -> str | None:
        jar = cookies.SimpleCookie()
        try:
            jar.load(self.headers.get("Cookie", ""))
        except cookies.CookieError:
            return None
        morsel = jar.get(SESSION_COOKIE)
        return morsel.value if morsel else None

    def is_authenticated(self) -> bool:
        if not AUTH_REQUIRED:
            return True
        return valid_session_value(self.session_cookie_value())

    def require_auth(self) -> bool:
        if self.is_authenticated():
            return True
        self.send_error_json(401, "Sesión no válida o caducada. Vuelve a iniciar sesión.")
        return False

    def cookie_header(self, value: str, max_age: int) -> str:
        return f"{SESSION_COOKIE}={value}; Path=/; HttpOnly; SameSite=Lax; Max-Age={max_age}"

    # ---- rutas ------------------------------------------------------------ #

    def do_GET(self) -> None:  # noqa: N802
        path = urlparse(self.path).path

        if path == "/healthz":
            self.send_json(200, {"ok": True, "tz": TZ_NAME, "hoy": today_iso()})
            return

        if path == "/data.json":
            try:
                with DATA_LOCK:
                    doc = read_document()
                self.send_json(200, effective_view(doc, today_iso()))
            except RuntimeError as exc:
                self.log_message("error leyendo datos: %s", exc)
                self.send_error_json(500, "No se pudieron leer los datos")
            return

        if path == "/api/session":
            self.send_json(
                200,
                {"auth_required": AUTH_REQUIRED, "authenticated": self.is_authenticated()},
            )
            return

        if path == "/api/admin/data":
            if not self.require_auth():
                return
            try:
                with DATA_LOCK:
                    doc = read_document()
                self.send_json(200, effective_view(doc, today_iso()))
            except RuntimeError as exc:
                self.log_message("error leyendo datos: %s", exc)
                self.send_error_json(500, "No se pudieron leer los datos")
            return

        if path in ADMIN_STATIC:
            filename, content_type = ADMIN_STATIC[path]
            file_path = ADMIN_DIR / filename
            try:
                body = file_path.read_bytes()
            except OSError:
                self.send_error_json(404, "Archivo del panel no encontrado")
                return
            self.send_body(200, body, content_type, {"Cache-Control": "no-store"})
            return

        if path == "/favicon.ico":
            self.send_body(204, b"", "image/x-icon")
            return

        self.send_error_json(404, "Ruta no encontrada")

    def do_POST(self) -> None:  # noqa: N802
        path = urlparse(self.path).path

        if path == "/api/login":
            try:
                payload = self.read_json_body()
            except BodyTooLarge:
                self.send_error_json(413, "La petición es demasiado grande")
                return
            except ValidationError as exc:
                self.send_error_json(400, str(exc))
                return

            if AUTH_REQUIRED:
                supplied = payload.get("token")
                if not isinstance(supplied, str) or not supplied:
                    self.send_error_json(400, "Escribe el token de acceso")
                    return
                with LOGIN_LOCK:
                    ok = hmac.compare_digest(supplied.strip().encode("utf-8"), ADMIN_TOKEN.encode("utf-8"))
                if not ok:
                    time.sleep(0.5)  # frena intentos por fuerza bruta
                    self.log_message("login fallido")
                    self.send_error_json(401, "Token incorrecto")
                    return

            value = make_session_value()
            self.send_json(
                200,
                {"ok": True, "auth_required": AUTH_REQUIRED},
                {"Set-Cookie": self.cookie_header(value, SESSION_TTL)},
            )
            return

        if path == "/api/logout":
            self.send_json(
                200,
                {"ok": True},
                {"Set-Cookie": self.cookie_header("", 0)},
            )
            return

        self.send_error_json(404, "Ruta no encontrada")

    def do_PUT(self) -> None:  # noqa: N802
        path = urlparse(self.path).path

        if path != "/api/admin/data":
            self.send_error_json(404, "Ruta no encontrada")
            return

        if not self.require_auth():
            return

        try:
            payload = self.read_json_body()
        except BodyTooLarge:
            self.send_error_json(413, "El documento es demasiado grande")
            return
        except ValidationError as exc:
            self.send_error_json(400, str(exc))
            return

        today = today_iso()
        try:
            doc = normalize_document(payload.get("data"), today)
        except ValidationError as exc:
            self.send_error_json(400, str(exc))
            return

        try:
            with DATA_LOCK:
                write_document(doc)
        except OSError as exc:
            self.log_message("error escribiendo datos: %s", exc)
            self.send_error_json(500, "No se pudieron guardar los datos")
            return

        self.send_json(200, effective_view(doc, today))


class BodyTooLarge(Exception):
    pass


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def main() -> int:
    if AUTH_REQUIRED and not ADMIN_TOKEN:
        print(
            "ERROR: ADMIN_TOKEN está vacío y ADMIN_AUTH=on. "
            "Define ADMIN_TOKEN en .env o desactiva la autenticación con ADMIN_AUTH=off.",
            file=sys.stderr,
        )
        return 2
    if not DATA_FILE.exists():
        print(f"ERROR: no existe {DATA_FILE}. Monta la carpeta data/ en /data.", file=sys.stderr)
        return 2
    if not (ADMIN_DIR / "index.html").exists():
        print(f"ERROR: no se encontró el panel en {ADMIN_DIR}. Monta admin/ en /admin.", file=sys.stderr)
        return 2

    # Comprobación temprana: el JSON debe poder leerse al arrancar.
    try:
        with DATA_LOCK:
            read_document()
    except RuntimeError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2

    server = Server(("0.0.0.0", API_PORT), Handler)
    mode = "con token" if AUTH_REQUIRED else "SIN autenticación (ADMIN_AUTH=off)"
    print(
        f"kiosko-api escuchando en :{API_PORT} · TZ={TZ_NAME} · hoy={today_iso()} · panel {mode}",
        flush=True,
    )
    try:
        server.serve_forever(poll_interval=0.5)
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
