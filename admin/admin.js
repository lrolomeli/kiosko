/* Panel de configuración del kiosko: edita data.json a través de la API local. */
(() => {
  'use strict';

  const WEEKDAYS = [
    ['lunes', 'Lunes'],
    ['martes', 'Martes'],
    ['miercoles', 'Miércoles'],
    ['jueves', 'Jueves'],
    ['viernes', 'Viernes'],
    ['sabado', 'Sábado'],
    ['domingo', 'Domingo'],
  ];
  const PRIORITIES = [
    ['alta', 'Alta'],
    ['media', 'Media'],
    ['baja', 'Baja'],
  ];
  const PRIORITY_LABELS = Object.fromEntries(PRIORITIES);
  const DIET_TYPES = [
    ['persona', 'Persona'],
    ['mascotas', 'Mascotas'],
  ];
  const TABS = [
    { id: 'hoy', label: 'Hoy' },
    { id: 'enfoque', label: 'Enfoque' },
    { id: 'pendientes', label: 'Pendientes' },
    { id: 'metas', label: 'Metas' },
    { id: 'rutina', label: 'Rutina' },
    { id: 'dieta', label: 'Dieta' },
  ];
  const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

  const state = {
    view: 'hoy',
    model: null,
    hoy: localISO(new Date()),
    dirty: false,
    saving: false,
    authRequired: true,
    lastSavedAt: 0,
    saveError: '',
    focusSelector: '',
  };

  const els = {
    login: document.getElementById('login'),
    loginForm: document.getElementById('login-form'),
    loginHint: document.getElementById('login-hint'),
    loginTokenField: document.getElementById('login-token-field'),
    loginToken: document.getElementById('login-token'),
    loginError: document.getElementById('login-error'),
    loginSubmit: document.getElementById('login-submit'),
    app: document.getElementById('app'),
    tabs: document.getElementById('tabs'),
    view: document.getElementById('view'),
    saveState: document.getElementById('save-state'),
    logout: document.getElementById('logout'),
    savebarText: document.getElementById('savebar-text'),
    save: document.getElementById('save'),
    revert: document.getElementById('revert'),
    toast: document.getElementById('toast'),
  };

  let toastTimer = 0;

  /* ---------------------------------------------------------------------- */
  /* Utilidades                                                             */
  /* ---------------------------------------------------------------------- */

  function localISO(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function h(tag, props, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key === 'value') node.value = value ?? '';
      else if (key === 'checked') node.checked = Boolean(value);
      else if (key === 'dataset') Object.assign(node.dataset, value);
      else if (value === true) node.setAttribute(key, '');
      else node.setAttribute(key, String(value));
    }
    for (const child of children.flat(Infinity)) {
      if (child === null || child === undefined || child === false) continue;
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  function toast(message, isError = false) {
    window.clearTimeout(toastTimer);
    els.toast.textContent = message;
    els.toast.classList.toggle('is-error', isError);
    els.toast.classList.add('is-visible');
    toastTimer = window.setTimeout(() => els.toast.classList.remove('is-visible'), isError ? 4200 : 2400);
  }

  async function api(path, options = {}) {
    const response = await fetch(path, {
      cache: 'no-store',
      credentials: 'same-origin',
      ...options,
      headers: { Accept: 'application/json', ...(options.headers || {}) },
    });
    let body = null;
    try {
      body = await response.json();
    } catch (error) {
      body = null;
    }
    if (!response.ok) {
      const err = new Error((body && body.error) || `Error ${response.status}`);
      err.status = response.status;
      throw err;
    }
    return body;
  }

  /* ---------------------------------------------------------------------- */
  /* Modelo                                                                 */
  /* ---------------------------------------------------------------------- */

  function setModel(raw) {
    const data = raw && typeof raw === 'object' ? JSON.parse(JSON.stringify(raw)) : {};
    state.hoy = typeof data._hoy === 'string' && DATE_RE.test(data._hoy) ? data._hoy : localISO(new Date());
    const rutina = data.rutina && typeof data.rutina === 'object' ? data.rutina : {};
    const metas = Array.isArray(data.metas) ? data.metas : [];
    const dieta = Array.isArray(data.dieta) ? data.dieta : [];
    const pendientes = Array.isArray(data.pendientes) ? data.pendientes : [];

    state.model = {
      enfoque_del_dia: typeof data.enfoque_del_dia === 'string' ? data.enfoque_del_dia : '',
      pendientes: pendientes
        .filter((p) => p && typeof p === 'object')
        .map((p) => ({
          id: typeof p.id === 'string' ? p.id : '',
          tarea: typeof p.tarea === 'string' ? p.tarea : '',
          prioridad: PRIORITY_LABELS[p.prioridad] ? p.prioridad : 'media',
          hecho: Boolean(p.hecho),
        })),
      metas: metas
        .filter((m) => m && typeof m === 'object')
        .map((m) => {
          const progreso = Number(m.progreso);
          const dias = Number(m.dias);
          return {
            id: typeof m.id === 'string' ? m.id : '',
            titulo: typeof m.titulo === 'string' ? m.titulo : '',
            plazo: typeof m.plazo === 'string' ? m.plazo : '',
            progreso: Number.isFinite(progreso) ? Math.min(100, Math.max(0, progreso)) : 0,
            unidad: '%',
            inicio: typeof m.inicio === 'string' && DATE_RE.test(m.inicio) ? m.inicio : null,
            dias: Number.isFinite(dias) && dias >= 1 ? Math.trunc(dias) : 30,
          };
        }),
      hora_rutina: typeof data.hora_rutina === 'string' && TIME_RE.test(data.hora_rutina) ? data.hora_rutina : '',
      rutina: Object.fromEntries(
        WEEKDAYS.map(([key]) => [key, typeof rutina[key] === 'string' ? rutina[key] : ''])
      ),
      dieta: dieta
        .filter((d) => d && typeof d === 'object')
        .map((d) => {
          const fecha = typeof d.fecha_hecho === 'string' && DATE_RE.test(d.fecha_hecho) ? d.fecha_hecho : null;
          return {
            id: typeof d.id === 'string' ? d.id : '',
            comida: typeof d.comida === 'string' ? d.comida : '',
            hora: typeof d.hora === 'string' && TIME_RE.test(d.hora) ? d.hora : '',
            detalle: typeof d.detalle === 'string' ? d.detalle : '',
            tipo: d.tipo === 'mascotas' ? 'mascotas' : 'persona',
            fecha_hecho: fecha,
            hecho: fecha === state.hoy,
          };
        }),
    };
    state.dirty = false;
    state.saveError = '';
  }

  function serializeModel() {
    const m = state.model;
    return {
      enfoque_del_dia: m.enfoque_del_dia,
      pendientes: m.pendientes.map((p) => ({
        id: p.id || undefined,
        tarea: p.tarea,
        prioridad: p.prioridad,
        hecho: Boolean(p.hecho),
      })),
      metas: m.metas.map((meta) => ({
        id: meta.id || undefined,
        titulo: meta.titulo,
        plazo: meta.plazo,
        progreso: Number(meta.progreso) || 0,
        unidad: '%',
        inicio: meta.inicio || null,
        dias: Number(meta.dias) || 30,
      })),
      hora_rutina: m.hora_rutina || '',
      rutina: { ...m.rutina },
      dieta: m.dieta.map((d) => ({
        id: d.id || undefined,
        comida: d.comida,
        hora: d.hora || '',
        detalle: d.detalle,
        tipo: d.tipo,
        fecha_hecho: d.fecha_hecho || null,
      })),
    };
  }

  function validateModel() {
    const m = state.model;
    if (m.enfoque_del_dia.length > 500) return 'El enfoque no puede pasar de 500 caracteres.';
    if (m.hora_rutina && !TIME_RE.test(m.hora_rutina)) return 'Hora de la rutina: usa el formato HH:MM o déjala vacía.';
    for (let i = 0; i < m.pendientes.length; i += 1) {
      if (!m.pendientes[i].tarea.trim()) return `Pendiente ${i + 1}: escribe la tarea.`;
      if (m.pendientes[i].tarea.length > 300) return `Pendiente ${i + 1}: máximo 300 caracteres.`;
    }
    for (let i = 0; i < m.metas.length; i += 1) {
      const meta = m.metas[i];
      if (!meta.titulo.trim()) return `Meta ${i + 1}: escribe el título.`;
      const progreso = Number(meta.progreso);
      if (!Number.isFinite(progreso) || progreso < 0 || progreso > 100) {
        return `Meta ${i + 1}: el progreso debe estar entre 0 y 100.`;
      }
      const dias = Number(meta.dias);
      if (!Number.isFinite(dias) || dias < 1 || dias > 3650) {
        return `Meta ${i + 1}: la duración debe estar entre 1 y 3650 días.`;
      }
    }
    for (let i = 0; i < m.dieta.length; i += 1) {
      const item = m.dieta[i];
      if (!item.comida.trim()) return `Comida ${i + 1}: escribe el nombre.`;
      if (item.hora && !TIME_RE.test(item.hora)) return `Comida ${i + 1}: la hora debe tener formato HH:MM.`;
    }
    return '';
  }

  /* ---------------------------------------------------------------------- */
  /* Render: pestañas y vistas                                              */
  /* ---------------------------------------------------------------------- */

  function renderTabs() {
    els.tabs.replaceChildren(
      ...TABS.map((tab) =>
        h(
          'button',
          {
            class: 'tab',
            type: 'button',
            role: 'tab',
            id: `tab-${tab.id}`,
            'aria-selected': state.view === tab.id ? 'true' : 'false',
            'aria-controls': 'view',
            'data-tab': tab.id,
          },
          tab.label
        )
      )
    );
  }

  function sectionHead(title, description) {
    return h('header', { class: 'section-head' }, h('h2', {}, title), description ? h('p', {}, description) : null);
  }

  function addButton(action, label) {
    return h('div', { class: 'section-actions' }, h('button', { class: 'btn btn--primary', type: 'button', 'data-action': action }, label));
  }

  function emptyNote(text) {
    return h('p', { class: 'empty-note' }, text);
  }

  function deleteButton(list, index, label) {
    return h(
      'button',
      {
        class: 'btn btn--danger btn--sm',
        type: 'button',
        'data-action': 'remove',
        'data-list': list,
        'data-index': index,
        'aria-label': label,
      },
      'Eliminar'
    );
  }

  function renderHoy() {
    const m = state.model;
    const pendingDone = m.pendientes.filter((p) => p.hecho).length;
    const dietSorted = m.dieta
      .map((item, index) => ({ item, index }))
      .sort((a, b) => (a.item.hora || '99:99').localeCompare(b.item.hora || '99:99') || a.index - b.index);
    const dietDone = m.dieta.filter((d) => d.fecha_hecho === state.hoy).length;

    const pendingRows = m.pendientes.length
      ? m.pendientes.map((p, i) =>
          h(
            'label',
            { class: `check${p.hecho ? ' is-done' : ''}` },
            h('input', {
              type: 'checkbox',
              checked: p.hecho,
              'data-bind': 'pendientes',
              'data-index': i,
              'data-key': 'hecho',
              'data-quick': true,
              'aria-label': `Pendiente: ${p.tarea}`,
            }),
            h(
              'span',
              { class: 'check__body' },
              h(
                'span',
                { class: 'check__title' },
                p.tarea || '(sin tarea)',
                h('span', { class: `pill pill--${p.prioridad}` }, PRIORITY_LABELS[p.prioridad])
              )
            )
          )
        )
      : [emptyNote('Sin pendientes.')];

    const dietRows = dietSorted.length
      ? dietSorted.map(({ item: d, index: i }) => {
          const done = d.fecha_hecho === state.hoy;
          const pets = d.tipo === 'mascotas';
          return h(
            'label',
            { class: `check${done ? ' is-done' : ''}` },
            h('input', {
              type: 'checkbox',
              checked: done,
              'data-diet-today': i,
              'data-quick': true,
              'aria-label': `Comida: ${d.comida}`,
            }),
            h(
              'span',
              { class: 'check__body' },
              h(
                'span',
                { class: 'check__title' },
                h('span', { class: 'check__time' }, d.hora || '—'),
                d.comida || '(sin nombre)',
                pets ? h('span', { class: 'pill pill--pets' }, 'Mascotas') : null
              ),
              d.detalle ? h('span', { class: 'check__meta' }, d.detalle) : null
            )
          );
        })
      : [emptyNote('Sin comidas registradas.')];

    return h(
      'section',
      {},
      sectionHead(
        'Check de hoy',
        'Marca lo que ya hiciste. Las comidas se reinician solas cada día a medianoche; los pendientes siguen marcados hasta que los completes. Se guarda al instante.'
      ),
      h(
        'div',
        { class: 'today-grid' },
        h(
          'div',
          { class: 'panel' },
          h('h3', {}, `Pendientes · ${pendingDone} de ${m.pendientes.length}`),
          h('div', { class: 'check-list' }, pendingRows)
        ),
        h(
          'div',
          { class: 'panel' },
          h('h3', {}, `Comidas de hoy · ${dietDone} de ${m.dieta.length}`),
          h('div', { class: 'check-list' }, dietRows)
        )
      )
    );
  }

  function renderEnfoque() {
    return h(
      'section',
      {},
      sectionHead('Enfoque del día', 'Es la frase que aparece en el encabezado del kiosko. Cámbiala cuando quieras.'),
      h(
        'div',
        { class: 'single-card' },
        h(
          'label',
          { class: 'field' },
          'Enfoque',
          h('textarea', {
            'data-bind': 'enfoque',
            maxlength: 500,
            rows: 3,
            placeholder: '¿En qué te vas a enfocar hoy?',
            value: state.model.enfoque_del_dia,
          })
        )
      )
    );
  }

  function renderPendientes() {
    const list = state.model.pendientes;
    return h(
      'section',
      {},
      sectionHead('Pendientes', 'Tareas visibles en la tarjeta "Pendientes". La prioridad se muestra como etiqueta; "Hecho" las tacha en el kiosko y no se reinician por día.'),
      addButton('add-pending', '+ Añadir pendiente'),
      list.length
        ? list.map((p, i) =>
            h(
              'article',
              { class: 'item-card' },
              h(
                'div',
                { class: 'item-card__head' },
                h('span', { class: 'item-card__num' }, `Pendiente ${i + 1}`),
                deleteButton('pendientes', i, `Eliminar pendiente ${i + 1}`)
              ),
              h(
                'div',
                { class: 'item-grid' },
                h(
                  'label',
                  { class: 'field field--wide' },
                  'Tarea',
                  h('input', {
                    type: 'text',
                    maxlength: 300,
                    placeholder: 'Describe la tarea',
                    value: p.tarea,
                    'data-bind': 'pendientes',
                    'data-index': i,
                    'data-key': 'tarea',
                  })
                ),
                h(
                  'label',
                  { class: 'field' },
                  'Prioridad',
                  h(
                    'select',
                    { 'data-bind': 'pendientes', 'data-index': i, 'data-key': 'prioridad' },
                    PRIORITIES.map(([value, label]) => h('option', { value, selected: p.prioridad === value }, label))
                  )
                ),
                h(
                  'label',
                  { class: 'field field--check' },
                  h('input', {
                    type: 'checkbox',
                    checked: p.hecho,
                    'data-bind': 'pendientes',
                    'data-index': i,
                    'data-key': 'hecho',
                  }),
                  'Hecho'
                )
              )
            )
          )
        : [emptyNote('No hay pendientes. Añade el primero con el botón de arriba.')]
    );
  }

  function renderMetas() {
    const list = state.model.metas;
    return h(
      'section',
      {},
      sectionHead(
        'Metas',
        'La tarjeta "Meta activa" muestra el porcentaje, el plazo y, si defines una fecha de inicio, el día en curso respecto a la duración.'
      ),
      addButton('add-meta', '+ Añadir meta'),
      list.length
        ? list.map((meta, i) => {
            const syncId = `meta-${i}-progreso`;
            return h(
              'article',
              { class: 'item-card' },
              h(
                'div',
                { class: 'item-card__head' },
                h('span', { class: 'item-card__num' }, `Meta ${i + 1}`),
                deleteButton('metas', i, `Eliminar meta ${i + 1}`)
              ),
              h(
                'div',
                { class: 'item-grid' },
                h(
                  'label',
                  { class: 'field field--wide' },
                  'Título',
                  h('input', {
                    type: 'text',
                    maxlength: 160,
                    placeholder: 'Ej. Aprender una canción en piano',
                    value: meta.titulo,
                    'data-bind': 'metas',
                    'data-index': i,
                    'data-key': 'titulo',
                  })
                ),
                h(
                  'label',
                  { class: 'field' },
                  'Plazo',
                  h('input', {
                    type: 'text',
                    maxlength: 60,
                    placeholder: 'Ej. 1 mes',
                    value: meta.plazo,
                    'data-bind': 'metas',
                    'data-index': i,
                    'data-key': 'plazo',
                  })
                ),
                h(
                  'label',
                  { class: 'field' },
                  'Progreso (%)',
                  h(
                    'div',
                    { class: 'range-row' },
                    h('input', {
                      type: 'number',
                      min: 0,
                      max: 100,
                      step: 1,
                      value: meta.progreso,
                      'data-bind': 'metas',
                      'data-index': i,
                      'data-key': 'progreso',
                      'data-kind': 'float',
                      'data-sync': syncId,
                    }),
                    h('input', {
                      type: 'range',
                      min: 0,
                      max: 100,
                      step: 1,
                      value: meta.progreso,
                      'data-bind': 'metas',
                      'data-index': i,
                      'data-key': 'progreso',
                      'data-kind': 'float',
                      'data-sync': syncId,
                      'aria-label': 'Progreso con deslizador',
                    })
                  )
                ),
                h(
                  'label',
                  { class: 'field' },
                  'Inicio',
                  h('input', {
                    type: 'date',
                    value: meta.inicio || '',
                    'data-bind': 'metas',
                    'data-index': i,
                    'data-key': 'inicio',
                    'data-kind': 'date-or-null',
                  }),
                  h('span', { class: 'field__hint' }, 'Opcional. Si está vacío no se muestra el día.')
                ),
                h(
                  'label',
                  { class: 'field' },
                  'Duración (días)',
                  h('input', {
                    type: 'number',
                    min: 1,
                    max: 3650,
                    step: 1,
                    value: meta.dias,
                    'data-bind': 'metas',
                    'data-index': i,
                    'data-key': 'dias',
                    'data-kind': 'int',
                  })
                )
              )
            );
          })
        : [emptyNote('No hay metas. Añade una con el botón de arriba.')]
    );
  }

  function renderRutina() {
    return h(
      'section',
      {},
      sectionHead(
        'Rutina semanal',
        'El kiosko elige automáticamente el día actual. Define la hora de la rutina (se muestra como «A las HH:MM» junto al bloque de rutina) y escribe el entrenamiento o descanso de cada día.'
      ),
      h(
        'div',
        { class: 'days-grid' },
        h(
          'label',
          { class: 'field days-grid__wide' },
          'Hora de la rutina',
          h('input', {
            type: 'time',
            value: state.model.hora_rutina,
            'data-bind': 'hora_rutina',
          }),
          h('span', { class: 'field__hint' }, 'Déjala vacía para no mostrar ninguna hora en el kiosko.')
        ),
        WEEKDAYS.map(([key, label]) =>
          h(
            'label',
            { class: 'field' },
            label,
            h('textarea', {
              rows: 2,
              maxlength: 500,
              placeholder: 'Entrenamiento o descanso',
              value: state.model.rutina[key],
              'data-rutina': key,
            })
          )
        )
      )
    );
  }

  function renderDieta() {
    const sorted = state.model.dieta
      .map((item, index) => ({ item, index }))
      .sort((a, b) => (a.item.hora || '99:99').localeCompare(b.item.hora || '99:99') || a.index - b.index);

    return h(
      'section',
      {},
      sectionHead(
        'Alimentación',
        'Así se reparten en el kiosko: con hora → «Horario» (línea de tiempo; las mascotas van por su carril con huella y etiqueta). Sin hora y tipo Persona → «Platillos» (menú completo del día). Sin hora y tipo Mascotas → «Horario · Sin hora fija». "Hecha hoy" se borra sola cada día.'
      ),
      addButton('add-diet', '+ Añadir comida'),
      sorted.length
        ? sorted.map(({ item: d, index: i }) => {
            const pets = d.tipo === 'mascotas';
            const doneToday = d.fecha_hecho === state.hoy;
            const lastNote = d.fecha_hecho && !doneToday ? ` · última marca: ${d.fecha_hecho}` : '';
            return h(
              'article',
              { class: 'item-card' },
              h(
                'div',
                { class: 'item-card__head' },
                h(
                  'span',
                  { class: 'item-card__num' },
                  `Comida ${i + 1}`,
                  pets ? h('span', { class: 'pill pill--pets' }, 'Mascotas') : null
                ),
                deleteButton('dieta', i, `Eliminar comida ${i + 1}`)
              ),
              h(
                'div',
                { class: 'item-grid' },
                h(
                  'label',
                  { class: 'field' },
                  'Nombre',
                  h('input', {
                    type: 'text',
                    maxlength: 80,
                    placeholder: 'Ej. Desayuno',
                    value: d.comida,
                    'data-bind': 'dieta',
                    'data-index': i,
                    'data-key': 'comida',
                  })
                ),
                h(
                  'label',
                  { class: 'field' },
                  'Hora',
                  h('input', {
                    type: 'time',
                    value: d.hora,
                    'data-bind': 'dieta',
                    'data-index': i,
                    'data-key': 'hora',
                  })
                ),
                h(
                  'label',
                  { class: 'field' },
                  'Tipo',
                  h(
                    'select',
                    { 'data-bind': 'dieta', 'data-index': i, 'data-key': 'tipo' },
                    DIET_TYPES.map(([value, label]) => h('option', { value, selected: d.tipo === value }, label))
                  )
                ),
                h(
                  'label',
                  { class: 'field field--check' },
                  h('input', {
                    type: 'checkbox',
                    checked: doneToday,
                    'data-diet-today': i,
                  }),
                  `Hecha hoy${lastNote}`
                ),
                h(
                  'label',
                  { class: 'field field--wide' },
                  'Detalle',
                  h('textarea', {
                    rows: 2,
                    maxlength: 300,
                    placeholder: 'Qué incluye o qué hay que hacer',
                    value: d.detalle,
                    'data-bind': 'dieta',
                    'data-index': i,
                    'data-key': 'detalle',
                  })
                )
              )
            );
          })
        : [emptyNote('No hay comidas registradas. Añade la primera con el botón de arriba.')]
    );
  }

  function renderView() {
    switch (state.view) {
      case 'enfoque':
        return renderEnfoque();
      case 'pendientes':
        return renderPendientes();
      case 'metas':
        return renderMetas();
      case 'rutina':
        return renderRutina();
      case 'dieta':
        return renderDieta();
      case 'hoy':
      default:
        return renderHoy();
    }
  }

  function updateFooter() {
    if (!state.model) return;
    const saving = state.saving;
    els.save.disabled = saving || !state.dirty;
    els.revert.disabled = saving || !state.dirty;
    els.save.textContent = saving ? 'Guardando…' : 'Guardar cambios';
    els.saveState.textContent = saving ? 'Guardando…' : state.dirty ? 'Cambios sin guardar' : '';

    let text = '';
    if (saving) text = 'Guardando cambios…';
    else if (state.dirty && state.saveError) text = `No se pudo guardar: ${state.saveError}. Sigues teniendo cambios sin guardar.`;
    else if (state.dirty) text = 'Tienes cambios sin guardar.';
    else if (state.view === 'hoy') text = 'Los checks de Hoy se guardan al instante.';
    else if (state.lastSavedAt) {
      const d = new Date(state.lastSavedAt);
      text = `Todo guardado · ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    }
    els.savebarText.textContent = text;
    els.savebarText.classList.toggle('error', Boolean(state.saveError) && !saving);
  }

  function render() {
    if (!state.model) return;
    const scrollY = window.scrollY;
    renderTabs();
    els.view.replaceChildren(renderView());
    els.view.setAttribute('aria-labelledby', `tab-${state.view}`);
    updateFooter();
    window.scrollTo(0, scrollY);

    if (state.focusSelector) {
      const nodes = els.view.querySelectorAll(state.focusSelector);
      state.focusSelector = '';
      const node = nodes[nodes.length - 1];
      if (node) {
        node.focus();
        node.scrollIntoView({ block: 'nearest' });
      }
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Edición del modelo                                                     */
  /* ---------------------------------------------------------------------- */

  function markDirty() {
    state.dirty = true;
    state.saveError = '';
    updateFooter();
  }

  function applyField(target) {
    const m = state.model;
    if (!m) return;
    const { bind, rutina, dietToday, index, key, kind } = target.dataset;
    let changed = false;
    let normalizedValue = null;

    if (rutina !== undefined) {
      m.rutina[rutina] = target.value;
      changed = true;
    } else if (dietToday !== undefined) {
      const item = m.dieta[Number(dietToday)];
      if (item) {
        const checked = Boolean(target.checked);
        item.fecha_hecho = checked ? state.hoy : null;
        item.hecho = checked;
        changed = true;
      }
    } else if (bind === 'enfoque') {
      m.enfoque_del_dia = target.value;
      changed = true;
    } else if (bind === 'hora_rutina') {
      m.hora_rutina = TIME_RE.test(target.value) ? target.value : '';
      changed = true;
    } else if (bind !== undefined) {
      const list = m[bind];
      const item = Array.isArray(list) ? list[Number(index)] : null;
      if (item) {
        let value;
        if (target.type === 'checkbox') {
          value = Boolean(target.checked);
        } else if (kind === 'int' || kind === 'float') {
          const parsed = Number(String(target.value).replace(',', '.'));
          if (!Number.isFinite(parsed)) {
            target.value = item[key] ?? '';
            return;
          }
          value = kind === 'int' ? Math.trunc(parsed) : parsed;
        } else if (kind === 'date-or-null') {
          value = target.value || null;
        } else {
          value = target.value;
        }
        if (key === 'progreso') {
          value = Math.min(100, Math.max(0, value));
          if (String(value) !== target.value) normalizedValue = String(value);
        }
        if (key === 'hora') value = TIME_RE.test(value) ? value : '';
        item[key] = value;
        changed = true;
      }
    }

    if (!changed) return;
    markDirty();

    if (target.dataset.sync && (target.type === 'number' || target.type === 'range')) {
      const peers = els.view.querySelectorAll(`[data-sync="${target.dataset.sync}"]`);
      peers.forEach((peer) => {
        if (peer !== target) peer.value = normalizedValue !== null ? normalizedValue : target.value;
      });
    }
    if (normalizedValue !== null) target.value = normalizedValue;
  }

  function addItem(kind) {
    const m = state.model;
    if (kind === 'pending') {
      m.pendientes.push({ id: '', tarea: '', prioridad: 'media', hecho: false });
      state.focusSelector = '[data-bind="pendientes"][data-key="tarea"]';
    } else if (kind === 'meta') {
      m.metas.push({ id: '', titulo: '', plazo: '', progreso: 0, unidad: '%', inicio: null, dias: 30 });
      state.focusSelector = '[data-bind="metas"][data-key="titulo"]';
    } else if (kind === 'diet') {
      m.dieta.push({ id: '', comida: '', hora: '', detalle: '', tipo: 'persona', fecha_hecho: null, hecho: false });
      state.focusSelector = '[data-bind="dieta"][data-key="comida"]';
    }
    markDirty();
    render();
  }

  function removeItem(listName, index) {
    const list = state.model[listName];
    if (!Array.isArray(list) || index < 0 || index >= list.length) return;
    list.splice(index, 1);
    state.focusSelector = '';
    markDirty();
    render();
  }

  /* ---------------------------------------------------------------------- */
  /* Guardar / recargar                                                     */
  /* ---------------------------------------------------------------------- */

  async function saveNow({ quick = false } = {}) {
    if (state.saving || !state.model) return;
    if (!quick) {
      const validation = validateModel();
      if (validation) {
        toast(validation, true);
        return;
      }
    }
    state.saving = true;
    state.saveError = '';
    updateFooter();
    try {
      const data = await api('/api/admin/data', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: serializeModel() }),
      });
      setModel(data);
      state.lastSavedAt = Date.now();
      toast(quick ? 'Guardado' : 'Cambios guardados');
      render();
    } catch (error) {
      if (error.status === 401) {
        showLogin('Tu sesión expiró. Vuelve a entrar.');
        return;
      }
      state.saveError = error.message;
      toast(`No se pudo guardar: ${error.message}`, true);
    } finally {
      state.saving = false;
      if (state.model && !els.app.hidden) updateFooter();
    }
  }

  async function reloadFromServer({ toastMessage = '' } = {}) {
    try {
      const data = await api('/api/admin/data');
      setModel(data);
      state.lastSavedAt = Date.now();
      render();
      if (toastMessage) toast(toastMessage);
    } catch (error) {
      if (error.status === 401) {
        showLogin('Tu sesión expiró. Vuelve a entrar.');
        return;
      }
      toast(`No se pudieron cargar los datos: ${error.message}`, true);
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Sesión y navegación                                                    */
  /* ---------------------------------------------------------------------- */

  function showLogin(message) {
    els.app.hidden = true;
    els.login.hidden = false;
    els.loginError.textContent = message || '';
    els.loginHint.hidden = !state.authRequired;
    els.loginTokenField.hidden = !state.authRequired;
    els.loginSubmit.hidden = !state.authRequired;
    if (state.authRequired) {
      window.setTimeout(() => els.loginToken.focus(), 30);
    }
  }

  function showApp() {
    els.login.hidden = true;
    els.app.hidden = false;
  }

  async function loadInitial() {
    try {
      const data = await api('/api/admin/data');
      setModel(data);
      state.lastSavedAt = Date.now();
      showApp();
      render();
    } catch (error) {
      if (error.status === 401) {
        showLogin('');
        return;
      }
      showLogin(`No se pudo cargar la configuración: ${error.message}`);
    }
  }

  function bindEvents() {
    els.loginForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const token = els.loginToken.value.trim();
      if (!token) {
        els.loginError.textContent = 'Escribe el token de acceso.';
        return;
      }
      els.loginSubmit.disabled = true;
      els.loginError.textContent = '';
      try {
        await api('/api/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token }),
        });
        els.loginToken.value = '';
        await loadInitial();
      } catch (error) {
        els.loginError.textContent = error.message || 'No se pudo iniciar sesión.';
        els.loginToken.select();
      } finally {
        els.loginSubmit.disabled = false;
      }
    });

    els.loginToken.addEventListener('input', () => {
      if (els.loginError.textContent) els.loginError.textContent = '';
    });

    els.tabs.addEventListener('click', (event) => {
      const button = event.target.closest('[data-tab]');
      if (!button) return;
      const tab = button.dataset.tab;
      if (!TABS.some((t) => t.id === tab) || tab === state.view) return;
      state.view = tab;
      state.focusSelector = '';
      render();
      window.scrollTo(0, 0);
    });

    els.view.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-action]');
      if (!button) return;
      const action = button.dataset.action;
      if (action === 'add-pending') addItem('pending');
      else if (action === 'add-meta') addItem('meta');
      else if (action === 'add-diet') addItem('diet');
      else if (action === 'remove') removeItem(button.dataset.list, Number(button.dataset.index));
    });

    const isBindable = (target) =>
      target instanceof HTMLElement &&
      (target.matches('[data-bind]') || target.matches('[data-rutina]') || target.matches('[data-diet-today]'));

    els.view.addEventListener('input', (event) => {
      const target = event.target;
      if (!isBindable(target)) return;
      if (target.matches('input[type="checkbox"], select, input[type="time"], input[type="date"]')) return;
      applyField(target);
    });

    els.view.addEventListener('change', (event) => {
      const target = event.target;
      if (!isBindable(target)) return;
      const quick = target.matches('[data-quick]');
      if (quick && state.saving) {
        if (target.type === 'checkbox') target.checked = !target.checked;
        return;
      }
      applyField(target);
      if (quick) saveNow({ quick: true });
    });

    els.save.addEventListener('click', () => saveNow());
    els.revert.addEventListener('click', () => {
      if (!state.dirty || state.saving) return;
      reloadFromServer({ toastMessage: 'Cambios descartados' });
    });

    els.logout.addEventListener('click', async () => {
      if (state.dirty && !window.confirm('Hay cambios sin guardar. ¿Salir de todos modos?')) return;
      try {
        await api('/api/logout', { method: 'POST' });
      } catch (error) {
        /* aunque falle en el servidor, se limpia la sesión local */
      }
      state.model = null;
      state.dirty = false;
      state.saveError = '';
      showLogin('');
    });

    window.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        if (els.app.hidden) return;
        event.preventDefault();
        if (state.dirty && !state.saving) saveNow();
      }
    });

    window.addEventListener('beforeunload', (event) => {
      if (state.dirty) {
        event.preventDefault();
        event.returnValue = '';
      }
    });
  }

  async function boot() {
    bindEvents();
    try {
      const session = await api('/api/session');
      state.authRequired = Boolean(session.auth_required);
      if (session.authenticated) await loadInitial();
      else showLogin('');
    } catch (error) {
      showLogin('No se pudo contactar con el servidor.');
    }
  }

  boot();
})();
