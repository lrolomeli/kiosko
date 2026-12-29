/* Kiosko · Editorial Nocturno
   Reloj, carga periódica de data.json, renderizado sin dependencias y ajuste
   automático: Horario, Platillo de ahora, pendientes y metas se adaptan cada
   uno en su zona, con una red de seguridad global para que todo quepa. */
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
  const FIT_PLATO_MIN = 0.55; // suelo del ajuste local del Platillo de ahora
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

  // Franjas del «Platillo de ahora» (hora local): un solo platillo a la vez.
  // Cena cubre también la madrugada (19:30–05:59).
  const DISH_SLOTS = [
    { key: 'desayuno', from: 6 * 60, to: 12 * 60, fromLabel: '06:00', toLabel: '11:59' },
    { key: 'comida', from: 12 * 60, to: 17 * 60, fromLabel: '12:00', toLabel: '16:59' },
    { key: 'colacion', from: 17 * 60, to: 19 * 60 + 30, fromLabel: '17:00', toLabel: '19:29' },
    { key: 'cena', from: 19 * 60 + 30, to: 30 * 60, fromLabel: '19:30', toLabel: '05:59' },
  ];

  const FIT_SELECTORS = [
    '.canvas',
    '.masthead',
    '.spread',
    '.col--left',
    '.col--right',
    '.block--meta',
    '.block--dish-now',
    '.dish-now',
    '.block--pending',
    '.pending',
    '.block--diet',
    '.timeline',
    '.meals--timed',
    '.untimed',
    '.meals--untimed',
  ];
  // Las listas no admiten ni un píxel de desborde: si una fila se sale, el
  // marcador "ahora" o el bloque siguiente quedarían pisados.
  const STRICT_SELECTORS = new Set(['.pending', '.meals--timed', '.meals--untimed', '.dish-now']);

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
    platoFit: 1,
    split: false,
    dense: false,
    overflow: 0,
    dishNowKey: '',
  };

  const els = {
    stage: document.getElementById('stage'),
    clock: document.getElementById('clock'),
    date: document.getElementById('date'),
    issue: document.getElementById('issue'),
    status: document.getElementById('status'),
    pendBlock: document.querySelector('.block--pending'),
    pendingCount: document.getElementById('pending-count'),
    pendingList: document.getElementById('pending-list'),
    metaBlock: document.querySelector('.block--meta'),
    goalBody: document.getElementById('goal-body'),
    dishNowBlock: document.querySelector('.block--dish-now'),
    dishNow: document.getElementById('dish-now'),
    dishNowRange: document.getElementById('dish-now-range'),
    dietBlock: document.querySelector('.block--diet'),
    routineDay: document.getElementById('routine-day'),
    routineTime: document.getElementById('routine-time'),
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

  function normalizeName(text) {
    return String(text || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
  }

  function dishSlotForMinutes(minutes) {
    if (minutes < 6 * 60) return DISH_SLOTS[3]; // madrugada: Cena (19:30–05:59)
    return DISH_SLOTS.find((slot) => minutes >= slot.from && minutes < slot.to) || DISH_SLOTS[3];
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
    // El Horario muestra solo hora y nombre: el detalle se conserva en el panel.

    li.append(time, node, body);
    return li;
  }

  // Horario: elementos con hora (cualquier tipo) + mascotas sin hora («Sin hora fija»).
  // Las comidas de persona sin hora se muestran de una en una en «Platillo de ahora».
  function renderDiet(data) {
    els.dietList.replaceChildren();
    els.dietUntimed.replaceChildren();

    const timed = data.dieta.filter((d) => d.hora);
    const untimedPets = data.dieta.filter((d) => !d.hora && d.tipo === 'mascotas');

    const horarioDone = timed.filter((d) => d.hecho).length + untimedPets.filter((d) => d.hecho).length;
    const horarioTotal = timed.length + untimedPets.length;
    els.dietCount.textContent = horarioTotal ? `${horarioDone} / ${horarioTotal}` : '';

    if (!horarioTotal) {
      els.dietList.append(el('li', 'empty', 'Sin eventos con hora'));
      els.timelineTimed.hidden = false;
      els.untimedWrap.hidden = true;
      return;
    }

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

  // Elige el platillo de la franja actual: por nombre (Desayuno, Comida, Colación,
  // Cena; sin distinguir acentos ni mayúsculas). Si ningún platillo usa esos nombres,
  // se asignan por orden a las cuatro franjas.
  function dishForNow(dishes, slot) {
    const byKey = new Map();
    let matched = 0;
    for (const dish of dishes) {
      const key = normalizeName(dish.comida);
      if (DISH_SLOTS.some((s) => s.key === key)) {
        matched += 1;
        if (!byKey.has(key)) byKey.set(key, dish);
      }
    }
    if (byKey.has(slot.key)) return byKey.get(slot.key);
    if (matched === 0) return dishes[DISH_SLOTS.indexOf(slot)] || null;
    return null;
  }

  function updateDishNow() {
    if (!state.data) return;
    const now = new Date();
    const slot = dishSlotForMinutes(now.getHours() * 60 + now.getMinutes());
    const dishes = state.data.dieta.filter((d) => !d.hora && d.tipo !== 'mascotas');
    const dish = dishForNow(dishes, slot);
    const key = `${slot.key}|${dish ? `${dish.id}|${dish.comida}|${dish.detalle}|${dish.hecho}` : 'none'}`;
    if (key === state.dishNowKey) return;
    state.dishNowKey = key;

    els.dishNow.replaceChildren();
    els.dishNowRange.textContent = dish ? `${slot.fromLabel} – ${slot.toLabel}` : '';
    if (!dish) {
      els.dishNow.append(el('p', 'empty', 'Sin platillo para esta hora'));
      return;
    }
    const wrap = el('div', `dish-now${dish.hecho ? ' is-done' : ''}`);
    const mark = el('span', 'dish__mark');
    mark.append(icon('i-check'));
    const body = el('div', 'dish-now__body');
    body.append(el('h3', 'dish-now__name', dish.comida));
    if (dish.detalle) body.append(el('p', 'dish-now__detail', dish.detalle));
    wrap.append(mark, body);
    els.dishNow.append(wrap);
  }

  function renderData() {
    const data = state.data;
    if (!data) return;
    renderPending(data);
    renderGoals(data);
    renderRoutine(data);
    renderDiet(data);
    state.dishNowKey = ''; // recalcula el platillo con los datos nuevos
    fitLayout();
    updateGeometry();
  }

  function renderUnavailable() {
    els.pendingCount.textContent = '';
    els.pendingList.replaceChildren(el('li', 'empty', 'Esperando conexión con el servidor…'));
    els.goalBody.dataset.count = '1';
    els.goalBody.replaceChildren(el('p', 'empty', '—'));
    els.routineDay.textContent = '';
    els.routineTime.textContent = '';
    els.routineTime.hidden = true;
    els.routineText.textContent = '—';
    els.routineText.classList.add('is-empty');
    els.dishNowRange.textContent = '';
    els.dishNow.replaceChildren(el('p', 'empty', '—'));
    state.dishNowKey = '';
    els.dietCount.textContent = '';
    els.timelineTimed.hidden = false;
    els.untimedWrap.hidden = true;
    els.dietUntimed.replaceChildren();
    els.dietList.replaceChildren(el('li', 'empty', 'Esperando conexión con el servidor…'));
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
      updateDishNow();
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
    updateDishNow();
  }

  /* --- Ajuste automático --------------------------------------------------
     - Comidas: tamaño fijo (--fit-meal solo actúa como emergencia local).
     - Metas y pendientes: cada bloque tiene su factor local (--fit-meta,
       --fit-pend) y los pendientes pueden pasar a dos columnas.
     - El ajuste global (--fit + modo denso) es la red de seguridad para
       cabecera o rutina largas, o volúmenes extremos.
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

  function applyPlatoFit(fit) {
    state.platoFit = fit;
    els.dishNowBlock.style.setProperty('--fit-plato', fit.toFixed(3));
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

  // Desborde del bloque «Platillo de ahora».
  function dishNowExcess() {
    return Math.max(excessOf(els.dishNow, 0.25), excessOf(els.dishNowBlock, 1));
  }

  // Ajuste local de la columna izquierda: pendientes, metas y Platillo de ahora.
  // No toca nada fuera de la columna izquierda.
  function fitLocalLeft() {
    els.pendBlock.classList.remove('is-split');
    let pendFit = 1;
    let metaFit = 1;
    let platoFit = 1;
    let split = false;
    applyPendFit(pendFit);
    applyMetaFit(metaFit);
    applyPlatoFit(platoFit);

    const pendingNeeds = () => pendingExcess() > 0;
    const metaNeeds = () => metaExcess() > 0;
    const platoNeeds = () => dishNowExcess() > 0;

    const shrinkPending = () => {
      while (pendingNeeds() && pendFit > FIT_PEND_MIN + 1e-6) {
        pendFit = Math.max(FIT_PEND_MIN, round3(pendFit - 0.04));
        applyPendFit(pendFit);
      }
    };

    // 1) Desbordes propios de metas y del platillo.
    while (metaNeeds() && metaFit > FIT_META_MIN + 1e-6) {
      metaFit = Math.max(FIT_META_MIN, round3(metaFit - 0.06));
      applyMetaFit(metaFit);
    }
    while (platoNeeds() && platoFit > FIT_PLATO_MIN + 1e-6) {
      platoFit = Math.max(FIT_PLATO_MIN, round3(platoFit - 0.06));
      applyPlatoFit(platoFit);
    }

    // 2) Pendientes: una columna, luego dos, compactando solo ellos.
    shrinkPending();
    if (pendingNeeds()) {
      split = true;
      els.pendBlock.classList.add('is-split');
      pendFit = 1;
      applyPendFit(pendFit);
      shrinkPending();
    }

    // 3) Si siguen sin caber, se compactan las metas para ceder espacio.
    while (pendingNeeds() && metaFit > FIT_META_MIN + 1e-6) {
      metaFit = Math.max(FIT_META_MIN, round3(metaFit - 0.06));
      applyMetaFit(metaFit);
      pendFit = 1;
      applyPendFit(pendFit);
      shrinkPending();
    }

    // 4) Después, el Platillo de ahora cede espacio (y se asegura de no desbordar).
    while ((pendingNeeds() || platoNeeds()) && platoFit > FIT_PLATO_MIN + 1e-6) {
      platoFit = Math.max(FIT_PLATO_MIN, round3(platoFit - 0.06));
      applyPlatoFit(platoFit);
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

  function resetLocalFits() {
    els.pendBlock.classList.remove('is-split');
    els.stage.classList.remove('is-dense');
    state.dense = false;
    state.split = false;
    applyFit(1);
    applyPendFit(1);
    applyMetaFit(1);
    applyMealFit(1);
    applyPlatoFit(1);
  }

  // Garantiza que todo el contenido quepa en la pantalla. Primero adapta la
  // columna izquierda (metas, platillo y pendientes) y Horario, cada uno en su
  // zona; solo si algo más desborda (cabecera/rutina largas o límites agotados)
  // entra el modo denso con el factor global --fit. Las capas decorativas
  // (carriles, marcador "ahora") se ocultan durante la medición.
  function fitLayout() {
    if (!state.data) return;
    els.stage.classList.add('is-measuring');
    resetLocalFits();

    fitLocalLeft();
    fitLocalMeals();

    let overflow = measureOverflow();
    if (overflow > 0) {
      // Red de seguridad global.
      els.stage.classList.add('is-dense');
      state.dense = true;
      els.pendBlock.classList.remove('is-split');
      applyPendFit(1);
      applyMetaFit(1);
      applyPlatoFit(1);
      fitLocalLeft();
      fitLocalMeals();
      overflow = measureOverflow();

      let fit = 1;
      while (overflow > 0 && fit > FIT_MIN_DENSE + 1e-6) {
        fit = Math.max(FIT_MIN_DENSE, round3(fit - FIT_STEP));
        applyFit(fit);
        // Al liberar espacio (cabecera/rutina más compactas), Horario recupera
        // su tamaño si ya no lo necesita.
        fitLocalMeals();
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
