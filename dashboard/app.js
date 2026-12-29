/* Kiosko · Editorial Nocturno
   Reloj, carga periódica de data.json, renderizado sin dependencias y ajuste
   automático: las comidas son fijas; pendientes y metas se adaptan en su
   columna, con una red de seguridad global para que todo quepa en una pantalla. */
(() => {
  'use strict';

  const REFRESH_MS = 60000;
  const SHIFT_BASE_MS = 180000; // 3 min
  const SHIFT_JITTER_MS = 60000; // hasta 1 min extra
  const MAX_SHIFT = 4; // píxeles máximos de desplazamiento
  const FETCH_TIMEOUT_MS = 5000;
  const FIT_MIN_DENSE = 0.42; // mínimo del ajuste global ya en modo denso (con suelos de letra)
  const FIT_STEP = 0.03;
  const FIT_PEND_MIN = 0.55; // suelo del ajuste local de pendientes (las letras tienen su propio suelo)
  const FIT_META_MIN = 0.6; // suelo del ajuste local de metas
  const FIT_MEAL_MIN = 0.6; // suelo del ajuste local de Horario (eventos con hora)
  const FIT_DISH_MIN = 0.55; // suelo del ajuste local de Platillos (menú sin hora)
  const OVERFLOW_TOLERANCE = 2.5; // px de holgura por redondeos de línea (invisible, sin recorte)
  const RING_R = 51;
  const RING_C = 2 * Math.PI * RING_R;

  const WEEKDAY_KEYS = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];
  const WEEKDAY_NAMES = {
    lunes: 'Lunes',
    martes: 'Martes',
    miercoles: 'Miércoles',
    jueves: 'Jueves',
    viernes: 'Viernes',
    sabado: 'Sábado',
    domingo: 'Domingo',
  };
  const PRIORITY_LABELS = { alta: 'Alta', media: 'Media', baja: 'Baja' };
  const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const DATE_FMT = new Intl.DateTimeFormat('es-MX', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  const LONG_DATE_FMT = new Intl.DateTimeFormat('es-MX', {
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  });

  const FIT_SELECTORS = [
    '.canvas',
    '.masthead',
    '.spread',
    '.col--left',
    '.col--right',
    '.block--meta',
    '.block--pending',
    '.pending',
    '.block--routine',
    '.agenda',
    '.block--diet',
    '.timeline',
    '.meals--timed',
    '.untimed',
    '.meals--untimed',
    '.block--dishes',
    '.dishes',
  ];
  // Las listas no admiten ni un píxel de desborde: si una fila se sale, el
  // marcador "ahora" o el bloque siguiente quedarían pisados.
  const STRICT_SELECTORS = new Set(['.pending', '.meals--timed', '.meals--untimed', '.dishes']);

  const state = {
    data: null,
    rawKey: '',
    failed: false,
    lastError: '',
    lastOk: 0,
    inFlight: false,
    clockDay: '',
    clockMinute: -1,
    clockReady: false,
    shiftX: 0,
    shiftY: 0,
    fit: 1,
    pendFit: 1,
    metaFit: 1,
    mealFit: 1,
    dishFit: 1,
    split: false,
    dense: false,
    overflow: 0,
  };

  const els = {
    stage: document.getElementById('stage'),
    clock: document.getElementById('clock'),
    date: document.getElementById('date'),
    issue: document.getElementById('issue'),
    status: document.getElementById('status'),
    focus: document.getElementById('focus'),
    pendBlock: document.querySelector('.block--pending'),
    pendingCount: document.getElementById('pending-count'),
    pendingList: document.getElementById('pending-list'),
    metaBlock: document.querySelector('.block--meta'),
    goalBody: document.getElementById('goal-body'),
    dietBlock: document.querySelector('.block--diet'),
    routineDay: document.getElementById('routine-day'),
    routineTime: document.getElementById('routine-time'),
    routineGhost: document.getElementById('routine-ghost'),
    routineText: document.getElementById('routine-text'),
    dietCount: document.getElementById('diet-count'),
    timeline: document.getElementById('timeline'),
    timelineTimed: document.getElementById('timeline-timed'),
    slotTop: document.getElementById('slot-top'),
    slotBottom: document.getElementById('slot-bottom'),
    nowMarker: document.getElementById('now-marker'),
    nowLabel: document.getElementById('now-label'),
    dietList: document.getElementById('diet-list'),
    untimedWrap: document.getElementById('untimed-wrap'),
    dietUntimed: document.getElementById('diet-untimed'),
    dishesBlock: document.querySelector('.block--dishes'),
    dishesList: document.getElementById('dishes-list'),
    dishesCount: document.getElementById('dishes-count'),
    reload: document.getElementById('reload'),
  };

  const clockDigits = [];

  /* ---------------------------------------------------------------------- */
  /* Utilidades                                                             */
  /* ---------------------------------------------------------------------- */

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function icon(symbolId, className) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    if (className) svg.setAttribute('class', className);
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS(SVG_NS, 'use');
    use.setAttribute('href', `#${symbolId}`);
    svg.append(use);
    return svg;
  }

  function svgEl(tag, attrs) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs || {})) node.setAttribute(key, String(value));
    return node;
  }

  function isIsoDate(value) {
    return typeof value === 'string' && DATE_RE.test(value);
  }

  function isoToUtcMs(iso) {
    if (!isIsoDate(iso)) return null;
    const [y, m, d] = iso.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
  }

  function localISO(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function dayOfYear(date) {
    const start = Date.UTC(date.getFullYear(), 0, 0);
    const today = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
    return Math.round((today - start) / 86400000);
  }

  function weekdayKeyForIso(iso) {
    const ms = isoToUtcMs(iso);
    if (ms !== null) return WEEKDAY_KEYS[new Date(ms).getUTCDay()];
    return WEEKDAY_KEYS[new Date().getDay()];
  }

  function clampPercent(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 0;
    return Math.min(100, Math.max(0, n));
  }

  function formatProgress(value) {
    return Number.isInteger(value) ? String(value) : value.toFixed(1);
  }

  function hhmmToMinutes(hhmm) {
    if (typeof hhmm !== 'string' || !TIME_RE.test(hhmm)) return null;
    const [h, m] = hhmm.split(':').map(Number);
    return h * 60 + m;
  }

  /* ---------------------------------------------------------------------- */
  /* Normalización de datos                                                 */
  /* ---------------------------------------------------------------------- */

  function isValidPayload(raw) {
    return (
      Boolean(raw) &&
      typeof raw === 'object' &&
      !Array.isArray(raw) &&
      Array.isArray(raw.pendientes) &&
      Array.isArray(raw.metas) &&
      Array.isArray(raw.dieta) &&
      Boolean(raw.rutina) &&
      typeof raw.rutina === 'object' &&
      !Array.isArray(raw.rutina)
    );
  }

  function normalize(raw) {
    const hoy = isIsoDate(raw._hoy) ? raw._hoy : localISO(new Date());

    const pendientes = raw.pendientes
      .filter((p) => p && typeof p === 'object')
      .map((p) => ({
        id: typeof p.id === 'string' ? p.id : '',
        tarea: typeof p.tarea === 'string' ? p.tarea.trim() : '',
        prioridad: PRIORITY_LABELS[p.prioridad] ? p.prioridad : 'media',
        hecho: Boolean(p.hecho),
      }))
      .filter((p) => p.tarea);

    const metas = raw.metas
      .filter((m) => m && typeof m === 'object')
      .map((m) => {
        const dias = Number(m.dias);
        return {
          id: typeof m.id === 'string' ? m.id : '',
          titulo: typeof m.titulo === 'string' ? m.titulo.trim() : '',
          plazo: typeof m.plazo === 'string' ? m.plazo.trim() : '',
          progreso: clampPercent(m.progreso),
          unidad: typeof m.unidad === 'string' && m.unidad.trim() ? m.unidad.trim() : '%',
          inicio: isIsoDate(m.inicio) ? m.inicio : null,
          dias: Number.isFinite(dias) && dias >= 1 ? Math.trunc(dias) : 30,
        };
      })
      .filter((m) => m.titulo);

    const dieta = raw.dieta
      .filter((d) => d && typeof d === 'object')
      .map((d, index) => {
        const fechaHecho = isIsoDate(d.fecha_hecho) ? d.fecha_hecho : null;
        // Si el elemento trae fecha_hecho, manda esa fecha; si no, se usa "hecho".
        const hecho = fechaHecho !== null ? fechaHecho === hoy : Boolean(d.hecho);
        const hora = typeof d.hora === 'string' && TIME_RE.test(d.hora) ? d.hora : '';
        return {
          id: typeof d.id === 'string' ? d.id : '',
          comida: typeof d.comida === 'string' ? d.comida.trim() : '',
          hora,
          detalle: typeof d.detalle === 'string' ? d.detalle.trim() : '',
          tipo: d.tipo === 'mascotas' ? 'mascotas' : 'persona',
          hecho,
          sortKey: hora || '99:99',
          index,
        };
      })
      .filter((d) => d.comida)
      .sort((a, b) => a.sortKey.localeCompare(b.sortKey) || a.index - b.index);

    return {
      hoy,
      enfoque: typeof raw.enfoque_del_dia === 'string' ? raw.enfoque_del_dia.trim() : '',
      pendientes,
      metas,
      horaRutina: typeof raw.hora_rutina === 'string' && TIME_RE.test(raw.hora_rutina) ? raw.hora_rutina : '',
      rutina: raw.rutina,
      dieta,
    };
  }

  /* ---------------------------------------------------------------------- */
  /* Render                                                                 */
  /* ---------------------------------------------------------------------- */

  function renderPending(data) {
    els.pendingList.replaceChildren();
    const items = data.pendientes;
    const done = items.filter((p) => p.hecho).length;
    els.pendingCount.textContent = items.length
      ? `${done} de ${items.length} ${items.length === 1 ? 'hecho' : 'hechos'}`
      : '';

    if (!items.length) {
      els.pendingList.append(el('li', 'empty', 'Sin pendientes por ahora'));
      return;
    }

    const frag = document.createDocumentFragment();
    items.forEach((item, index) => {
      const li = el('li', `pending__item${item.hecho ? ' is-done' : ''}`);
      const num = el('span', 'pending__num', String(index + 1).padStart(2, '0'));
      const mark = el('span', 'pending__mark');
      if (item.hecho) mark.append(icon('i-check'));
      const text = el('span', 'pending__text', item.tarea);
      const prio = el('span', `priority priority--${item.prioridad}`, PRIORITY_LABELS[item.prioridad]);
      li.append(num, mark, text, prio);
      frag.append(li);
    });
    els.pendingList.append(frag);
  }

  function metaDayInfo(meta, hoyIso) {
    if (!meta.inicio) return null;
    const start = isoToUtcMs(meta.inicio);
    const now = isoToUtcMs(hoyIso);
    if (start === null || now === null) return null;
    const diff = Math.round((now - start) / 86400000);
    if (diff < 0) {
      const text = diff === -1 ? 'Empieza mañana' : `Empieza el ${LONG_DATE_FMT.format(new Date(start))}`;
      return { text, muted: diff < -1 };
    }
    if (diff >= meta.dias) {
      return { text: `Plazo concluido · día ${diff + 1} de ${meta.dias}`, muted: true };
    }
    return { text: `Día ${diff + 1} de ${meta.dias}`, muted: false };
  }

  function renderGoals(data) {
    els.goalBody.replaceChildren();
    els.goalBody.dataset.count = String(Math.min(Math.max(data.metas.length, 1), 4));

    if (!data.metas.length) {
      els.goalBody.dataset.count = '1';
      els.goalBody.append(el('p', 'empty', 'Sin meta activa'));
      return;
    }

    for (const meta of data.metas) {
      const goal = el('div', 'goal');

      const ring = el('div', 'goal__ring');
      ring.setAttribute('role', 'progressbar');
      ring.setAttribute('aria-label', `Progreso de ${meta.titulo}`);
      ring.setAttribute('aria-valuemin', '0');
      ring.setAttribute('aria-valuemax', '100');
      ring.setAttribute('aria-valuenow', String(meta.progreso));
      ring.style.setProperty('--pct', '0');

      const svg = svgEl('svg', { viewBox: '0 0 120 120', 'aria-hidden': 'true' });
      svg.append(
        svgEl('circle', { class: 'ring__deco', cx: 60, cy: 60, r: 57.5 }),
        svgEl('circle', { class: 'ring__track', cx: 60, cy: 60, r: RING_R })
      );
      const fill = svgEl('circle', { class: 'ring__fill', cx: 60, cy: 60, r: RING_R });
      fill.style.strokeDasharray = String(RING_C);
      fill.style.strokeDashoffset = String(RING_C);
      const tip = svgEl('g', { class: 'ring__tip' });
      tip.append(svgEl('circle', { class: 'ring__dot', cx: 60, cy: 60 - RING_R, r: 2.6 }));
      svg.append(fill, tip);

      const center = el('div', 'goal__center');
      const pctText = formatProgress(meta.progreso);
      const pct = el('span', 'goal__pct', pctText);
      pct.dataset.len = String(pctText.length);
      center.append(pct, el('span', 'goal__unit', meta.unidad));
      ring.append(svg, center);

      const info = el('div', 'goal__info');
      info.append(el('h3', 'goal__title', meta.titulo));
      const metaRow = el('p', 'goal__meta');
      if (meta.plazo) metaRow.append(el('span', 'goal__plazo', `Plazo · ${meta.plazo}`));
      const dayInfo = metaDayInfo(meta, data.hoy);
      if (dayInfo) metaRow.append(el('span', `chip${dayInfo.muted ? ' chip--muted' : ''}`, dayInfo.text));
      if (metaRow.childElementCount) info.append(metaRow);

      goal.append(ring, info);
      els.goalBody.append(goal);

      // El arco y el punto se dibujan al aparecer (solo cuando cambian los datos).
      const targetOffset = RING_C * (1 - meta.progreso / 100);
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          fill.style.strokeDashoffset = String(targetOffset);
          ring.style.setProperty('--pct', String(meta.progreso));
        });
      });
    }
  }

  function renderRoutine(data) {
    const key = weekdayKeyForIso(data.hoy);
    const name = WEEKDAY_NAMES[key];
    els.routineDay.textContent = `· ${name}`;
    els.routineGhost.textContent = name;
    els.routineTime.textContent = data.horaRutina || '';
    els.routineTime.hidden = !data.horaRutina;
    const raw = data.rutina ? data.rutina[key] : '';
    const text = typeof raw === 'string' ? raw.trim() : '';
    els.routineText.textContent = text || 'Sin rutina definida para hoy';
    els.routineText.classList.toggle('is-empty', !text);
  }

  function buildMeal(item) {
    const pets = item.tipo === 'mascotas';
    const li = el('li', `meal ${pets ? 'meal--pets' : 'meal--person'}${item.hecho ? ' is-done' : ''}`);
    const minutes = hhmmToMinutes(item.hora);
    if (minutes !== null) li.dataset.minutes = String(minutes);

    const time = el('span', 'meal__time', item.hora || '—');
    const node = el('span', 'meal__node');
    node.append(icon(pets ? 'i-paw' : 'i-check'));

    const body = el('div', 'meal__body');
    const head = el('div', 'meal__head');
    head.append(el('span', 'meal__name', item.comida));
    if (pets) {
      const tag = el('span', 'meal__tag');
      tag.append(icon('i-paw'), document.createTextNode('Mascotas'));
      head.append(tag);
    }
    body.append(head);
    if (item.detalle) body.append(el('p', 'meal__detail', item.detalle));

    li.append(time, node, body);
    return li;
  }

  function buildDish(item) {
    const li = el('li', `dish${item.hecho ? ' is-done' : ''}`);
    const mark = el('span', 'dish__mark');
    mark.append(icon('i-check'));
    const body = el('div', 'dish__body');
    body.append(el('h3', 'dish__name', item.comida));
    if (item.detalle) body.append(el('p', 'dish__detail', item.detalle));
    li.append(mark, body);
    return li;
  }

  // Alimentación en dos secciones:
  //   Horario  -> elementos con hora (cualquier tipo) + mascotas sin hora ("Sin hora fija")
  //   Platillos -> comidas de persona sin hora, completas y como menú del día
  function renderDiet(data) {
    els.dietList.replaceChildren();
    els.dietUntimed.replaceChildren();
    els.dishesList.replaceChildren();

    const timed = data.dieta.filter((d) => d.hora);
    const untimedPets = data.dieta.filter((d) => !d.hora && d.tipo === 'mascotas');
    const dishes = data.dieta.filter((d) => !d.hora && d.tipo !== 'mascotas');

    // --- Horario ---
    const horarioDone = timed.filter((d) => d.hecho).length + untimedPets.filter((d) => d.hecho).length;
    const horarioTotal = timed.length + untimedPets.length;
    els.dietCount.textContent = horarioTotal ? `${horarioDone} / ${horarioTotal}` : '';

    if (!horarioTotal) {
      els.dietList.append(el('li', 'empty', 'Sin eventos con hora'));
      els.timelineTimed.hidden = false;
      els.untimedWrap.hidden = true;
    } else {
      if (timed.length) {
        const frag = document.createDocumentFragment();
        timed.forEach((item) => frag.append(buildMeal(item)));
        els.dietList.append(frag);
      }
      if (untimedPets.length) {
        const frag = document.createDocumentFragment();
        untimedPets.forEach((item) => frag.append(buildMeal(item)));
        els.dietUntimed.append(frag);
      }
      // Si solo hay mascotas sin hora, el bloque de carriles no ocupa espacio.
      els.timelineTimed.hidden = timed.length === 0;
      els.untimedWrap.hidden = untimedPets.length === 0;
    }

    // --- Platillos ---
    const dishesDone = dishes.filter((d) => d.hecho).length;
    els.dishesList.dataset.count = String(dishes.length);
    els.dishesCount.textContent = dishes.length ? `${dishesDone} / ${dishes.length}` : '';

    if (!dishes.length) {
      els.dishesList.append(el('li', 'empty', 'Sin platillos para hoy'));
    } else {
      const frag = document.createDocumentFragment();
      dishes.forEach((item) => frag.append(buildDish(item)));
      els.dishesList.append(frag);
    }
  }

  function renderData() {
    const data = state.data;
    if (!data) return;
    els.focus.textContent = data.enfoque || 'Sin enfoque definido';
    els.focus.classList.toggle('is-empty', !data.enfoque);
    renderPending(data);
    renderGoals(data);
    renderRoutine(data);
    renderDiet(data);
    fitLayout();
    updateGeometry();
  }

  function renderUnavailable() {
    els.focus.textContent = 'No se pudieron cargar los datos. Reintentando…';
    els.focus.classList.add('is-empty');
    els.pendingCount.textContent = '';
    els.pendingList.replaceChildren(el('li', 'empty', 'Esperando conexión con el servidor…'));
    els.goalBody.dataset.count = '1';
    els.goalBody.replaceChildren(el('p', 'empty', '—'));
    els.routineDay.textContent = '';
    els.routineTime.textContent = '';
    els.routineTime.hidden = true;
    els.routineGhost.textContent = '';
    els.routineText.textContent = '—';
    els.routineText.classList.add('is-empty');
    els.dietCount.textContent = '';
    els.timelineTimed.hidden = false;
    els.untimedWrap.hidden = true;
    els.dietUntimed.replaceChildren();
    els.dietList.replaceChildren(el('li', 'empty', 'Esperando conexión con el servidor…'));
    els.dishesCount.textContent = '';
    els.dishesList.dataset.count = '0';
    els.dishesList.replaceChildren(el('li', 'empty', 'Esperando conexión con el servidor…'));
    els.nowMarker.classList.remove('is-visible');
    els.nowMarker.style.removeProperty('top');
    els.stage.classList.remove('is-measuring');
    resetLocalFits();
  }

  function updateStatus() {
    const wasVisible = els.status.classList.contains('is-visible');
    if (!state.failed) {
      els.status.textContent = '';
      els.status.classList.remove('is-visible');
      els.status.removeAttribute('title');
      return wasVisible;
    }
    let text;
    if (state.data) {
      const t = new Date(state.lastOk);
      const hh = String(t.getHours()).padStart(2, '0');
      const mm = String(t.getMinutes()).padStart(2, '0');
      text = `Datos sin actualizar · última lectura ${hh}:${mm}`;
    } else {
      text = 'Sin conexión con los datos · reintentando';
    }
    els.status.textContent = text;
    els.status.classList.add('is-visible');
    if (state.lastError) els.status.title = state.lastError;
    return true;
  }

  /* ---------------------------------------------------------------------- */
  /* Reloj                                                                  */
  /* ---------------------------------------------------------------------- */

  function buildClock() {
    // [h1, h2, ':', m1, m2]; los dígitos se actualizan sin recrear nodos.
    for (let i = 0; i < 5; i += 1) {
      if (i === 2) {
        const colon = el('span', 'clock__colon', ':');
        colon.setAttribute('aria-hidden', 'true');
        els.clock.append(colon);
      } else {
        const digit = el('span', 'clock__digit', '');
        digit.setAttribute('aria-hidden', 'true');
        els.clock.append(digit);
        clockDigits.push(digit);
      }
    }
  }

  function tickClock() {
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const digits = [hh[0], hh[1], mm[0], mm[1]];
    digits.forEach((value, i) => {
      const node = clockDigits[i];
      if (node.textContent === value) return;
      node.textContent = value;
      if (state.clockReady) {
        node.classList.remove('is-flip');
        void node.offsetWidth; // reinicia la animación CSS
        node.classList.add('is-flip');
      }
    });
    state.clockReady = true;
    els.clock.setAttribute('aria-label', `Hora actual ${hh}:${mm}`);

    els.date.textContent = DATE_FMT.format(now);

    const day = localISO(now);
    const minuteStamp = now.getHours() * 60 + now.getMinutes();
    if (day !== state.clockDay) {
      const previousDay = state.clockDay;
      state.clockDay = day;
      els.issue.textContent = `Día ${dayOfYear(now)} del año`;
      if (previousDay) {
        // Cambió el día: se vuelven a pedir los datos para reiniciar las comidas.
        refresh(false);
      }
    }
    if (minuteStamp !== state.clockMinute) {
      state.clockMinute = minuteStamp;
      updateNow();
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Geometría: carriles, marcador "ahora" y autoajuste                     */
  /* ---------------------------------------------------------------------- */

  function updateLanes() {
    const list = els.dietList;
    if (els.timelineTimed.hidden) return;
    const rows = list.querySelectorAll('.meal');
    if (!rows.length) {
      list.style.removeProperty('--spine-top');
      list.style.removeProperty('--spine-bottom');
      return;
    }
    const listRect = list.getBoundingClientRect();
    const first = rows[0].querySelector('.meal__node').getBoundingClientRect();
    const last = rows[rows.length - 1].querySelector('.meal__node').getBoundingClientRect();
    list.style.setProperty('--spine-top', `${first.top + first.height / 2 - listRect.top}px`);
    list.style.setProperty('--spine-bottom', `${last.top + last.height / 2 - listRect.top}px`);
  }

  function updateNow() {
    const now = new Date();
    const mins = now.getHours() * 60 + now.getMinutes();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    els.nowLabel.textContent = `Ahora · ${hh}:${mm}`;

    const rows = [...els.dietList.querySelectorAll('.meal')];
    for (const row of rows) {
      const m = Number(row.dataset.minutes);
      const done = row.classList.contains('is-done');
      row.classList.toggle('is-past', Number.isFinite(m) && m <= mins && !done);
    }

    if (!rows.length || els.timelineTimed.hidden) {
      els.nowMarker.classList.remove('is-visible');
      els.nowMarker.style.removeProperty('top');
      return;
    }

    const wrapRect = els.timelineTimed.getBoundingClientRect();
    const rects = rows.map((row) => row.getBoundingClientRect());
    const idx = rows.findIndex((row) => Number(row.dataset.minutes) > mins);
    const topSlot = els.slotTop.getBoundingClientRect().height;
    const bottomSlot = els.slotBottom.getBoundingClientRect().height;
    let y;
    let compact = false;
    if (idx === -1) {
      // Después del último evento: en la franja inferior reservada.
      y = wrapRect.height - bottomSlot / 2;
    } else if (idx === 0) {
      // Antes del primer evento: en la franja superior reservada.
      y = topSlot / 2;
    } else {
      // Entre dos eventos: en el punto medio del hueco. Si el hueco es más
      // estrecho que la píldora, se muestra solo la línea para no tapar texto.
      const gap = rects[idx].top - rects[idx - 1].bottom;
      compact = gap < 22;
      y = (rects[idx - 1].bottom + rects[idx].top) / 2 - wrapRect.top;
      const minY = topSlot;
      const maxY = Math.max(minY, wrapRect.height - bottomSlot);
      y = Math.min(maxY, Math.max(minY, y));
    }
    els.nowMarker.style.top = `${y}px`;
    els.nowMarker.classList.toggle('is-compact', compact);
    els.nowMarker.classList.add('is-visible');
  }

  function updateGeometry() {
    if (!state.data) return;
    updateLanes();
    updateNow();
  }

  /* --- Ajuste automático --------------------------------------------------
     - Comidas: tamaño fijo (--fit-meal solo actúa como emergencia local).
     - Metas y pendientes: cada bloque tiene su factor local (--fit-meta,
       --fit-pend) y los pendientes pueden pasar a dos columnas.
     - El ajuste global (--fit + modo denso) es la red de seguridad para
       cabecera, enfoque o rutina largos, o volúmenes extremos.
  ------------------------------------------------------------------------- */

  function round3(value) {
    return Number(value.toFixed(3));
  }

  function applyFit(fit) {
    state.fit = fit;
    els.stage.style.setProperty('--fit', fit.toFixed(3));
  }

  function applyPendFit(fit) {
    state.pendFit = fit;
    els.pendBlock.style.setProperty('--fit-pend', fit.toFixed(3));
  }

  function applyMetaFit(fit) {
    state.metaFit = fit;
    els.metaBlock.style.setProperty('--fit-meta', fit.toFixed(3));
  }

  function applyMealFit(fit) {
    state.mealFit = fit;
    els.dietBlock.style.setProperty('--fit-meal', fit.toFixed(3));
    // Solo si el Horario necesita su propia emergencia se permite que el modo
    // denso compacte sus filas; con los eventos habituales nunca se activa.
    els.dietBlock.classList.toggle('is-tight', fit < 0.999);
  }

  function applyDishFit(fit) {
    state.dishFit = fit;
    els.dishesBlock.style.setProperty('--fit-dish', fit.toFixed(3));
  }

  function excessOf(node, tolerance) {
    if (!node || node.hidden || node.closest('[hidden]')) return 0;
    const dy = node.scrollHeight - node.clientHeight - tolerance;
    const dx = node.scrollWidth - node.clientWidth - tolerance;
    return Math.max(0, dy, dx);
  }

  // Devuelve el exceso de desborde ya descontada la holgura (0 = todo cabe).
  function measureOverflow() {
    let worst = 0;
    for (const selector of FIT_SELECTORS) {
      const node = document.querySelector(selector);
      if (!node) continue;
      const tolerance = STRICT_SELECTORS.has(selector) ? 0.25 : OVERFLOW_TOLERANCE;
      const excess = excessOf(node, tolerance);
      if (excess > worst) worst = excess;
    }
    const stageExcess = excessOf(els.stage, OVERFLOW_TOLERANCE);
    if (stageExcess > worst) worst = stageExcess;
    return worst;
  }

  // Desborde propio de la columna izquierda (pendientes y metas).
  function pendingExcess() {
    return Math.max(excessOf(els.pendingList, 0.25), excessOf(els.pendBlock, 1));
  }

  function metaExcess() {
    return Math.max(excessOf(els.goalBody, 0.25), excessOf(els.metaBlock, 1));
  }

  // Desborde del timeline de Horario (eventos con hora + mascotas sin hora).
  function mealExcess() {
    return Math.max(
      excessOf(els.dietList, 0.25),
      excessOf(els.dietUntimed, 0.25),
      excessOf(els.timeline, 1),
      excessOf(els.dietBlock, 1)
    );
  }

  // Desborde de la sección de Platillos (menú sin hora).
  function dishExcess() {
    return Math.max(excessOf(els.dishesList, 0.25), excessOf(els.dishesBlock, 1));
  }

  // Ajuste local de pendientes y metas. No toca nada fuera de la columna izquierda.
  function fitLocalLeft() {
    els.pendBlock.classList.remove('is-split');
    let pendFit = 1;
    let metaFit = 1;
    let split = false;
    applyPendFit(pendFit);
    applyMetaFit(metaFit);

    const pendingNeeds = () => pendingExcess() > 0;
    const anyNeeds = () => pendingNeeds() || metaExcess() > 0;

    const shrinkPending = () => {
      while (pendingNeeds() && pendFit > FIT_PEND_MIN + 1e-6) {
        pendFit = Math.max(FIT_PEND_MIN, round3(pendFit - 0.04));
        applyPendFit(pendFit);
      }
    };

    // 1) Una columna, compactando solo los pendientes.
    shrinkPending();

    // 2) Si aún no caben, dos columnas dentro del propio bloque.
    if (pendingNeeds()) {
      split = true;
      els.pendBlock.classList.add('is-split');
      pendFit = 1;
      applyPendFit(pendFit);
      shrinkPending();
    }

    // 3) Si sigue sin caber, se compactan las metas para ceder espacio.
    while (anyNeeds() && metaFit > FIT_META_MIN + 1e-6) {
      metaFit = Math.max(FIT_META_MIN, round3(metaFit - 0.06));
      applyMetaFit(metaFit);
      if (pendingNeeds()) {
        pendFit = 1;
        applyPendFit(pendFit);
        shrinkPending();
      }
    }

    state.split = split;
  }

  // Ajuste local de Horario: solo se activa si su timeline no cabe por sí mismo
  // (por ejemplo, si se añaden más eventos con hora de los habituales).
  function fitLocalMeals() {
    let mealFit = 1;
    applyMealFit(mealFit);
    while (mealExcess() > 0 && mealFit > FIT_MEAL_MIN + 1e-6) {
      mealFit = Math.max(FIT_MEAL_MIN, round3(mealFit - 0.04));
      applyMealFit(mealFit);
    }
  }

  // Ajuste local de Platillos: su propio factor, sin tocar Horario ni el resto.
  function fitLocalDishes() {
    let dishFit = 1;
    applyDishFit(dishFit);
    while (dishExcess() > 0 && dishFit > FIT_DISH_MIN + 1e-6) {
      dishFit = Math.max(FIT_DISH_MIN, round3(dishFit - 0.04));
      applyDishFit(dishFit);
    }
  }

  function resetLocalFits() {
    els.pendBlock.classList.remove('is-split');
    els.stage.classList.remove('is-dense');
    state.dense = false;
    state.split = false;
    applyFit(1);
    applyPendFit(1);
    applyMetaFit(1);
    applyMealFit(1);
    applyDishFit(1);
  }

  // Garantiza que todo el contenido quepa en la pantalla. Primero adapta la
  // columna izquierda (metas y pendientes) sin tocar el resto; solo si algo más
  // desborda (cabecera, rutina, enfoque largos o límites agotados) entra el modo
  // denso con el factor global --fit. Las capas decorativas (carriles, marcador
  // "ahora") se ocultan durante la medición.
  function fitLayout() {
    if (!state.data) return;
    els.stage.classList.add('is-measuring');
    resetLocalFits();

    fitLocalLeft();
    fitLocalMeals();
    fitLocalDishes();

    let overflow = measureOverflow();
    if (overflow > 0) {
      // Red de seguridad global.
      els.stage.classList.add('is-dense');
      state.dense = true;
      els.pendBlock.classList.remove('is-split');
      applyPendFit(1);
      applyMetaFit(1);
      fitLocalLeft();
      fitLocalMeals();
      fitLocalDishes();
      overflow = measureOverflow();

      let fit = 1;
      while (overflow > 0 && fit > FIT_MIN_DENSE + 1e-6) {
        fit = Math.max(FIT_MIN_DENSE, round3(fit - FIT_STEP));
        applyFit(fit);
        // Al liberar espacio (cabecera/rutina más compactas), Horario y
        // Platillos recuperan su tamaño si ya no lo necesitan.
        fitLocalMeals();
        fitLocalDishes();
        overflow = measureOverflow();
      }
    }

    els.stage.classList.remove('is-measuring');
    state.overflow = overflow;
  }

  /* ---------------------------------------------------------------------- */
  /* Carga de datos                                                         */
  /* ---------------------------------------------------------------------- */

  function flashReload() {
    els.reload.classList.remove('is-spinning');
    void els.reload.offsetWidth; // reinicia la animación CSS
    els.reload.classList.add('is-spinning');
  }

  async function refresh(manual) {
    if (state.inFlight) return;
    state.inFlight = true;
    if (manual) flashReload();

    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    try {
      const response = await fetch(`./data.json?t=${Date.now()}`, {
        cache: 'no-store',
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const raw = await response.json();
      if (!isValidPayload(raw)) throw new Error('Formato de datos inválido');

      const rawKey = JSON.stringify(raw);
      const changed = rawKey !== state.rawKey;
      state.rawKey = rawKey;
      state.data = normalize(raw);
      state.lastOk = Date.now();
      state.failed = false;
      state.lastError = '';
      if (changed || manual) {
        renderData();
      } else {
        updateGeometry();
      }
    } catch (error) {
      state.failed = true;
      state.lastError =
        error && error.name === 'AbortError'
          ? 'Tiempo de espera agotado'
          : String((error && error.message) || error);
      // Si ya había datos válidos se conservan tal cual; solo se marca el estado.
      if (!state.data) renderUnavailable();
    } finally {
      window.clearTimeout(timeoutId);
      state.inFlight = false;
      const statusChanged = updateStatus();
      if (statusChanged && state.data) {
        fitLayout();
        updateGeometry();
      }
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Pixel shift (protección de panel)                                      */
  /* ---------------------------------------------------------------------- */

  function randInt(min, max) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
  }

  function nextShift() {
    let nx = 0;
    let ny = 0;
    let guard = 0;
    do {
      nx = randInt(-MAX_SHIFT, MAX_SHIFT);
      ny = randInt(-MAX_SHIFT, MAX_SHIFT);
      guard += 1;
    } while (guard < 60 && (Math.abs(nx) + Math.abs(ny) < 2 || (nx === state.shiftX && ny === state.shiftY)));

    state.shiftX = nx;
    state.shiftY = ny;
    els.stage.style.transform = `translate3d(${nx}px, ${ny}px, 0)`;
  }

  function scheduleShift() {
    const delay = SHIFT_BASE_MS + Math.random() * SHIFT_JITTER_MS;
    window.setTimeout(() => {
      nextShift();
      scheduleShift();
    }, delay);
  }

  /* ---------------------------------------------------------------------- */
  /* Inicio                                                                 */
  /* ---------------------------------------------------------------------- */

  function init() {
    buildClock();

    els.reload.addEventListener('click', () => refresh(true));
    els.reload.addEventListener('animationend', () => els.reload.classList.remove('is-spinning'));
    els.clock.addEventListener('animationend', (event) => {
      if (event.target instanceof HTMLElement && event.target.classList.contains('clock__digit')) {
        event.target.classList.remove('is-flip');
      }
    });

    let resizeRaf = 0;
    window.addEventListener('resize', () => {
      window.cancelAnimationFrame(resizeRaf);
      resizeRaf = window.requestAnimationFrame(() => {
        if (!state.data) return;
        fitLayout();
        updateGeometry();
      });
    });

    // Si las fuentes locales terminan de cargar después del primer render,
    // se vuelve a ajustar para que las medidas sean exactas.
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => {
        if (!state.data) return;
        fitLayout();
        updateGeometry();
      });
    }

    tickClock();
    // Un solo intervalo por propósito, creado una única vez.
    window.setInterval(tickClock, 1000);
    window.setInterval(() => refresh(false), REFRESH_MS);
    scheduleShift();
    refresh(false);

    if (typeof window.__kiosko !== 'object') {
      // Pequeña superficie de depuración/pruebas; no altera el comportamiento.
      window.__kiosko = { nextShift, refresh, state, MAX_SHIFT, fitLayout, updateGeometry, updateNow, measureOverflow };
    }
  }

  init();
})();
