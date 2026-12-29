# Kiosko

Dashboard personal para un monitor 1080p (16:9) en modo kiosco, con un panel de configuración aparte. Todo corre en local con Docker: HTML, CSS y JavaScript puro, sin frameworks ni peticiones externas.

- **Dashboard** (`http://127.0.0.1:8088/` en el mini PC · `http://<IP-del-miniPC>:8088/` en la LAN): solo lectura y **siempre en una sola pantalla, sin scroll**. Diseño propio «Editorial Nocturno»: reloj 24 h, fecha en español, **rutina del día en la cabecera** con su hora, meta activa en un anillo orbital, **Platillo de ahora** (un solo platillo según la franja horaria), pendientes y **Horario** (línea de tiempo de dos carriles con los eventos que tienen hora: estudio, paseo y comidas de los perros, práctica de piano…). Se ajusta solo para que todo el contenido quepa.
- **Panel de configuración** (`http://127.0.0.1:8791/` · `http://<IP-del-miniPC>:8791/` en la LAN): edita todos los campos de `data.json` desde el navegador, pensado para móvil y escritorio. En la LAN pide el token; además lo puedes publicar con un túnel de Cloudflare Zero Trust.
- **Fuente de verdad**: `data/data.json`. Las escrituras son atómicas y dejan una copia en `data/data.json.bak`.

## Estructura

```
kiosko/
├── dashboard/              Lo único que ve el kiosko (index.html, styles.css, app.js, fonts/)
├── admin/                  Panel de configuración (index.html, admin.css, admin.js)
├── server/                 API + panel + sesión: app.py (solo stdlib) y Dockerfile
├── data/data.json          Fuente única de verdad
├── nginx/default.conf      Nginx: sirve el dashboard y proxea /data.json a la API
├── scripts/kiosk.sh        Lanza Chromium en modo kiosco (no instala autostart)
├── scripts/display-pwr.sh  Enciende/apaga la pantalla a mano (sin temporizadores)
├── docker-compose.yml      Servicios web (Nginx) y api (Python)
├── .env.example            Plantilla de configuración
├── deploy.sh               Despliegue rápido: up, update, down, logs, status, token
└── README.md
```

## Requisitos (Rocky Linux u otra distro con Docker)

- Docker Engine y el plugin `docker compose` (`docker compose version` debe funcionar; `deploy.sh` también acepta `docker-compose`).
- Usuario con permiso para usar Docker (`sudo usermod -aG docker "$USER"` y volver a iniciar sesión).
- 2 GB de RAM son suficientes; las imágenes son `python:3.12-alpine` y `nginx:1.27-alpine`.

En Rocky Linux, instala Docker desde el repositorio oficial de Docker para RHEL/Rocky (`docker-ce`, `docker-ce-cli`, `containerd.io`, `docker-buildx-plugin`, `docker-compose-plugin`), y después:

```bash
sudo systemctl enable --now docker
```

SELinux y red:

- Los volúmenes llevan la etiqueta `:z`, así que funcionan con SELinux en modo enforcing sin tocar nada.
- Por defecto ambos servicios escuchan en `0.0.0.0` para que se puedan abrir desde la LAN. Si `firewalld` está activo y no se alcanzan desde otro equipo, hay que abrir los puertos (ver [Acceso desde la LAN](#acceso-desde-la-lan)).

## Despliegue rápido

```bash
./deploy.sh            # construye, levanta y espera a que ambos servicios respondan
./deploy.sh status     # estado de contenedores y comprobación de los puertos (local y LAN)
./deploy.sh logs       # logs en vivo
./deploy.sh update     # reconstruye imágenes (con --pull) y reinicia; no toca git
./deploy.sh pull       # git pull --ff-only + reconstruir + reiniciar (código e imágenes)
./deploy.sh down       # detiene los contenedores; los datos no se tocan
./deploy.sh token      # imprime el token de acceso del panel
```

La primera vez, `deploy.sh` crea `.env` (permisos 600) a partir de `.env.example`, genera un `ADMIN_TOKEN` aleatorio y lo imprime. También rellena `HOST_UID`/`HOST_GID` con tu usuario para que el contenedor pueda escribir `data/data.json` sin cambiar el dueño del archivo.

`./deploy.sh pull` es la forma de actualizar el mini PC tras subir cambios al repositorio:

- Comprueba que la carpeta sea un repo git con remoto `origin` y que la rama actual tenga upstream.
- Si hay cambios locales sin commitear en archivos seguidos por git, se detiene y los lista sin tocar nada (`.env` y los respaldos ignorados no cuentan).
- Ejecuta `git pull --ff-only` (nunca crea merges), muestra los commits nuevos y después reconstruye las imágenes y reinicia los servicios igual que `update`.
- `./deploy.sh update` sigue existiendo para reconstruir sin hacer git pull (por ejemplo, tras cambiar solo el código de `server/app.py` que ya tienes en local).
- Tras el pull no hay que tocar nada más: `dashboard/`, `admin/`, `nginx/` y `data/` están montados desde el repo; `pull` reconstruye la imagen de la API (donde va `server/app.py`) y recrea los contenedores para aplicar también cambios de `docker-compose.yml` o `.env`.

Variables de `.env`:

| Variable | Por defecto | Uso |
|---|---|---|
| `TZ` | `America/Mexico_City` | Zona horaria para la fecha del kiosko y el reinicio diario de comidas. |
| `KIOSK_BIND` | `0.0.0.0` | Dirección de escucha del dashboard: `0.0.0.0` = LAN, `127.0.0.1` = solo local. |
| `ADMIN_BIND` | `0.0.0.0` | Dirección de escucha del panel: `0.0.0.0` = LAN, `127.0.0.1` = solo local. |
| `KIOSK_PORT` | `8088` | Puerto del dashboard. |
| `ADMIN_PORT` | `8791` | Puerto del panel (poco común, también para tu túnel). |
| `ADMIN_AUTH` | `on` | `on` pide token (obligatorio con el panel en LAN); `off` lo desactiva y `deploy.sh` fuerza `ADMIN_BIND=127.0.0.1`. |
| `ADMIN_TOKEN` | generado | Token de acceso al panel. |

Si cambias `.env`, aplica con `./deploy.sh` (o `docker compose up -d`). `deploy.sh` añade las claves nuevas que falten si vienes de una versión anterior.

## Acceso desde la LAN

Con la configuración por defecto ambos servicios escuchan en `0.0.0.0`, así que se abren desde cualquier equipo de tu red:

- **Dashboard:** `http://<IP-del-miniPC>:8088/` (solo lectura, sin login).
- **Panel:** `http://<IP-del-miniPC>:8791/` (pide el token del panel mientras `ADMIN_AUTH=on`).

`./deploy.sh` detecta la IP de red del equipo y muestra las URLs locales y de LAN al terminar; `./deploy.sh status` comprueba también que respondan por la IP de LAN. Para ver la IP a mano:

```bash
ip -4 route get 1.1.1.1 | awk '{for (i = 1; i <= NF; i++) if ($i == "src") print $(i + 1)}'
```

- Reserva esa IP por DHCP en tu router (o usa el nombre del equipo) para que la URL no cambie.
- Para limitar un servicio al propio equipo, pon `KIOSK_BIND=127.0.0.1` o `ADMIN_BIND=127.0.0.1` en `.env` y ejecuta `./deploy.sh`.
- **`firewalld` en Rocky Linux:** Docker suele insertar sus propias reglas de iptables y saltarse `firewalld`, pero si desde otro equipo no responde, abre los puertos:

  ```bash
  sudo firewall-cmd --permanent --add-port=8088/tcp
  sudo firewall-cmd --permanent --add-port=8791/tcp
  sudo firewall-cmd --reload
  ```

- El kiosco local (`scripts/kiosk.sh`) sigue usando `http://127.0.0.1:8088/`; el túnel de Cloudflare sigue apuntando a `http://127.0.0.1:8791`.
- En la LAN el panel viaja por HTTP sin cifrar: úsalo con `ADMIN_AUTH=on` y reserva el acceso remoto para el túnel con Cloudflare Access.

## Cloudflare Zero Trust Tunnel

`cloudflared` corre en el host del mini PC y apunta al panel por loopback; el puerto no se abre a internet:

```yaml
# ~/.cloudflared/config.yml (ejemplo)
tunnel: <UUID-del-túnel>
credentials-file: /etc/cloudflared/<UUID>.json
ingress:
  - hostname: kiosko.tudominio.com
    service: http://127.0.0.1:8791
  - service: http_status:404
```

```bash
cloudflared tunnel run <nombre-del-túnel>
```

- Crea una aplicación en **Access → Applications** para `kiosko.tudominio.com` con la política que quieras (correo, Google, etc.).
- Con Cloudflare Access delante puedes dejar `ADMIN_AUTH=on` (doble login) o poner `ADMIN_AUTH=off` para que solo Access pida credenciales. Con `ADMIN_AUTH=off`, `deploy.sh` fuerza `ADMIN_BIND=127.0.0.1`: el panel deja de estar en la LAN y solo queda accesible por el túnel.
- Si en lugar de en el host corres `cloudflared` como contenedor, usa `network_mode: host` para que pueda alcanzar `127.0.0.1:8791`.
- El dashboard (`8088`) no hace falta exponerlo por el túnel; para remoto está el panel.

## Panel de configuración

- **Acceso:** token de `.env` (si `ADMIN_AUTH=on`). La sesión es una cookie `HttpOnly` firmada que dura 30 días. Hay una pequeña espera tras cada intento fallido.
- **Hoy:** checks rápidos de pendientes y de comidas/eventos; se guardan al instante. Ideal desde el móvil.
- **Pendientes:** tarea, prioridad (alta/media/baja) y hecho. Los pendientes **no** se reinician por día.
- **Metas:** título, plazo, progreso (0–100 %, con deslizador), fecha de inicio opcional y duración en días. El kiosko muestra "Día X de N" mientras esté dentro del plazo, "Empieza mañana" el día anterior al inicio y "Plazo concluido" al terminar.
- **Rutina:** hora de la rutina (opcional; se muestra como «A las HH:MM» en la cabecera del kiosko) y texto de cada día de la semana. El kiosko elige el día automáticamente.
- **Comidas y eventos** (antes «Dieta»): nombre, hora (opcional), tipo `persona` o `mascotas`, detalle y "Hecha hoy". El kiosko los reparte así: **con hora** → «Horario» (solo se muestran hora y nombre; el detalle queda guardado aquí); **sin hora y tipo persona** → candidatos a «Platillo de ahora»; **sin hora y tipo mascotas** → «Horario», dentro del grupo «Sin hora fija».

Detalles de guardado:

- Los formularios se guardan con **Guardar cambios** (o `Ctrl/Cmd+S`); **Descartar cambios** recarga lo último del servidor.
- El servidor valida tipos, formato de hora `HH:MM`, fechas, progreso 0–100 y prioridades. Los elementos nuevos reciben un `id` estable.
- **Reinicio diario de comidas:** cada comida guarda `fecha_hecho`. Solo cuenta como hecha si esa fecha es la de hoy en `America/Mexico_City`; a medianoche se ve como pendiente sin escribir nada. El kiosko lo refleja en su siguiente consulta (cada 60 s o al cambiar el día).
- Si dos pestañas editan a la vez, gana la última que guarde (hay un solo usuario). Cada guardado deja `data/data.json.bak` con la versión anterior.

## Dashboard del kiosko (Editorial Nocturno)

**Estética**

- Tema tinta casi negra con un único acento ámbar y tipografías editoriales empaquetadas en `dashboard/fonts/` (Instrument Serif, Manrope y JetBrains Mono; licencias SIL OFL incluidas). Se sirven desde el propio contenedor: cero peticiones externas y funciona sin internet.
- Reloj serif gigante cuyas cifras hacen un giro breve al cambiar de minuto; debajo, fecha en versalitas y el número de día del año.
- **Cabecera:** reloj serif gigante a la izquierda; a la derecha, la **rutina del día** ocupando el lugar del antiguo enfoque: `01 RUTINA · Martes` con el día en cursiva ámbar, `A LAS 11:30` a la derecha y el texto de la rutina en serif grande. Debajo, la fecha en versalitas y el número de día del año.
- **Columna izquierda:** `02 Meta activa` en anillo orbital con porcentaje central, arco animado, punto luminoso y chip de día; `03 Platillo de ahora` justo debajo, con un solo platillo (nombre en serif, detalle completo, marca de hecho) y su franja horaria a la derecha del encabezado; `04 Pendientes` en lista numerada con filetes finos.
- **Platillo de ahora:** se elige por la hora local. Desayuno 06:00–11:59, Comida 12:00–16:59, Colación 17:00–19:29 y Cena 19:30–05:59 (cubre la madrugada). Se empareja por nombre (sin distinguir acentos ni mayúsculas); si ningún platillo usa esos nombres, se asignan por orden a las cuatro franjas. Si falta el platillo de la franja actual se muestra «Sin platillo para esta hora». Cambia solo al cruzar cada límite.
- **05 Horario:** línea de tiempo de dos carriles para lo que tiene hora fija y ocupa toda la columna derecha. Personas = línea sólida con estaciones circulares; mascotas = línea discontinua ámbar con nodos de huella, etiqueta `MASCOTAS` y veladura cálida. **Solo muestra hora y nombre** (sin descripciones). Un marcador `AHORA · HH:MM` se coloca entre eventos según la hora local (con franjas reservadas arriba y abajo; si el hueco es muy estrecho se queda en línea para no tapar texto) y los eventos ya pasados atenúan su hora. Contador en formato `0 / 5`. Las mascotas sin hora se agrupan en «Sin hora fija».
- **Fondo vivo:** tres halos ámbar que derivan muy despacio, grano fino y viñeta, todo con CSS; el fondo sigue siendo ~95 % oscuro. Respeta `prefers-reduced-motion`.

**Siempre todo en una sola pantalla (sin scroll, ni interno)**

- No hay `overflow: auto` en ninguna lista ni texto truncado: tareas, platillo del momento, eventos y rutina se muestran completos (en Horario solo faltan las descripciones, por diseño). El marcador «ahora» es una capa absoluta con franjas reservadas y no participa en la medición.
- **Cada zona se adapta por su cuenta:**
  - **Horario** tiene su propio factor `--fit-meal`; su ancho y sus tipografías no dependen de cuántos pendientes o metas haya ni del ajuste global. Si se añaden más eventos, el timeline se compacta solo con su suelo de legibilidad.
  - **Columna izquierda** (metas, Platillo de ahora y pendientes): metas con niveles (1 anillo grande, 2 medianos, 3 mini, 4+ filas compactas con anillo mínimo de 56 px) y su factor `--fit-meta`; platillo con su factor `--fit-plato`; pendientes con `--fit-pend`, luego dos columnas dentro de su bloque (`is-split`) y, si aún no caben, compactando metas y platillo para ceder espacio.
- **Red de seguridad global.** Si desborda algo fuera de esas zonas (una rutina mucho más larga) o se agotan los ajustes locales con volúmenes altos, entra el modo denso con el factor global `--fit`, que comprime cabecera/rutina, espaciados y columna izquierda. Horario conserva su estilo y tamaño (solo cambia su posición vertical) y los anchos de columna no cambian.
- **Capacidad probada** (capturas revisadas en 1920×1080 y 1280×720):
  - Matriz de 0–10 pendientes × 0–4 metas con la vista real: 30/30 combinaciones caben sin recortes en ambos tamaños y con Horario idéntico. En 1080p todas se resuelven solo con ajuste local de la columna izquierda; en 720p, 19 de 30 (las 11 más cargadas, 6–10 pendientes con 2–4 metas, usan la red global y el platillo se compacta localmente si hace falta) sin dejar nada fuera.
  - Horario: los 5 eventos habituales caben a tamaño completo en ambos tamaños; añadiendo un 6.º evento (p. ej. una llamada a las 21:00) también caben a tamaño completo. Con más eventos se activa `--fit-meal` automáticamente.
  - Rutina: los 7 textos de día caben en una línea en 1080p y en 720p (incluido el viernes, el más largo) con la cabecera a tamaño completo.
- Los textos conservan tamaños mínimos legibles: el ajuste sacrifica aire y decoración antes que tamaño de letra.

**Datos y comportamiento**

- Carga `./data.json?t=<timestamp>` cada 60 s con `cache: 'no-store'`, timeout de 5 s y sin peticiones solapadas. Si falla, conserva el último estado válido y muestra el aviso "Datos sin actualizar · última lectura HH:MM" junto a la fecha; si nunca hubo datos, muestra "Sin conexión con los datos". Si la respuesta no cambió, no se redibuja (solo se recalcula la geometría).
- Reloj y fecha se actualizan cada segundo en el navegador; el día efectivo para comidas y rutina viene del servidor (`_hoy`), así que el reinicio no depende del reloj del kiosko. En cada cambio de minuto se recalcula el marcador «ahora» y el Platillo de ahora (así cambia solo al cruzar cada franja horaria).
- **Pixel shift:** el contenedor se desplaza entre −4 y +4 px cada 3–4 minutos. El `body` tiene 10 px de margen, así que nunca se recortan bordes ni aparece scroll.
- **Botón de recarga:** oculto hasta pasar el ratón por el panel; fuerza una lectura inmediata.
- Un solo `setInterval` por propósito, listeners por delegación y render con `textContent`/`replaceChildren`: sin fugas tras horas abierto.

### Lanzar el kiosco (cuando lo necesites)

`scripts/kiosk.sh` no instala nada ni deja autostart configurado. Espera a que el servidor responda y abre Chromium a pantalla completa:

```bash
./scripts/kiosk.sh
```

- Detecta `chromium`, `chromium-browser`, `brave-browser`, `google-chrome-stable` o `google-chrome`. Puedes forzarlo con `KIOSK_BROWSER=brave-browser`.
- Opciones: `KIOSK_URL` (por defecto `http://127.0.0.1:8088/`) y `KIOSK_WAIT` (segundos de espera, 60 por defecto).
- Flags: `--kiosk --noerrdialogs --disable-infobars --no-first-run --disable-session-crashed-bubble`, entre otros.
- Debe ejecutarse dentro de la sesión gráfica (necesita `DISPLAY` o `WAYLAND_DISPLAY`). Cuando quieras autostart, puedes añadirlo al compositor (por ejemplo `spawn-at-startup` en Niri) o a un `.desktop` de autostart.

## Apagar y encender la pantalla a mano

No hay temporizadores ni servicios programados; tú decides cuándo:

```bash
./scripts/display-pwr.sh status   # muestra entorno, salidas activas y último estado conocido
./scripts/display-pwr.sh off      # apaga la salida de video
./scripts/display-pwr.sh on       # la vuelve a encender
./scripts/display-pwr.sh toggle
```

Detección automática del entorno:

| Entorno | Acción |
|---|---|
| Niri (`NIRI_SOCKET`) | `niri msg output <salida> off/on` para todas las salidas activas. Recuerda los nombres para poder reactivarlas aunque el compositor deje de listarlas apagadas. |
| Hyprland | `hyprctl dispatch dpms on/off` |
| Sway / wlroots | `swaymsg "output * power on/off"` |
| X11 | `xset dpms force on/off` |

- Si lo ejecutas por SSH, exporta antes las variables de la sesión gráfica (`NIRI_SOCKET`, `WAYLAND_DISPLAY` o `DISPLAY` con `XAUTHORITY`), o fuerza el entorno con `DISPLAY_PWR_ENV=niri|hyprland|sway|x11`.
- En un Rocky Linux con GNOME/KDE en Wayland no hay un comando estándar equivalente; el script solo cubre los entornos de la tabla. Si tu mini PC usa otro compositor, dímelo y añado su comando.

## data.json

```jsonc
{
  "pendientes": [
    { "id": "p-…", "tarea": "…", "prioridad": "alta|media|baja", "hecho": false }
  ],
  "metas": [
    { "id": "m-…", "titulo": "…", "plazo": "1 mes", "progreso": 0, "unidad": "%",
      "inicio": "2026-12-29", "dias": 30 }
  ],
  "hora_rutina": "11:30",
  "rutina": { "lunes": "…", "martes": "…", "miercoles": "…", "jueves": "…",
              "viernes": "…", "sabado": "…", "domingo": "…" },
  "dieta": [
    { "id": "d-desayuno", "comida": "Desayuno", "hora": "", "detalle": "…",
      "tipo": "persona", "hecho": false, "fecha_hecho": null },
    { "id": "d-perros-paseo", "comida": "Paseo de perros", "hora": "09:30",
      "detalle": "Sacar a pasear a los perros", "tipo": "mascotas",
      "hecho": false, "fecha_hecho": null },
    { "id": "d-estudio", "comida": "Estudio", "hora": "16:00",
      "detalle": "Curso de entrevistas full stack", "tipo": "persona",
      "hecho": false, "fecha_hecho": null }
  ]
}
```

- `fecha_hecho` es la que manda para las comidas y eventos: `null` = pendiente; una fecha distinta de hoy = pendiente; hoy = hecha.
- Cómo se coloca cada elemento de `dieta` en el kiosko: con `hora` → **Horario** (se muestra solo hora y nombre); sin `hora` y `tipo: "persona"` → candidato a **Platillo de ahora** (se muestra uno según la franja horaria); sin `hora` y `tipo: "mascotas"` → **Horario · Sin hora fija**. `hora` vacía (`""`) significa sin hora fija.
- El campo `enfoque_del_dia` ya no existe: la cabecera la ocupa la rutina. Si un cliente antiguo lo envía, la API lo ignora.
- Las claves de `rutina` van sin acento (`miercoles`, `sabado`).
- `hora_rutina` es opcional (`HH:MM` o vacío). Si está vacía, el kiosko no muestra la hora junto a la rutina.
- La API añade `_hoy` y `_resumen` solo en las respuestas; no se guardan en disco.
- También puedes editar `data/data.json` a mano con el contenedor detenido; al arrancar, la API valida que sea JSON legible.

## Respaldo y recuperación

```bash
cp data/data.json data/data.json.mi-respaldo    # respaldar
cp data/data.json.bak data/data.json            # volver a la versión anterior
./deploy.sh                                     # aplicar
```

## Notas de seguridad

- El dashboard (`8088`) es de solo lectura y está pensado para la red local; no tiene login.
- El panel (`8791`) pide token siempre que `ADMIN_AUTH=on` (por defecto). Si lo desactivas, `deploy.sh` fuerza `ADMIN_BIND=127.0.0.1` para que no quede abierto en la LAN.
- En la LAN el panel viaja por HTTP sin cifrar; para acceso fuera de casa usa el túnel con Cloudflare Access y añade una política de Access a la aplicación.
- El token del panel se guarda en `.env` con permisos 600 y nunca se sirve al navegador.
