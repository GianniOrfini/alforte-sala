/* Al Forte · Sala & Cucina */
(() => {
'use strict';
const M = window.MENU;
const C = window.CONFIG;
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const euro = n => '€ ' + Number(n || 0).toFixed(2).replace('.', ',');
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random()*16|0; return (c==='x'?r:(r&3|8)).toString(16); }));
const ls = { get(k, d) { try { const v = localStorage.getItem('af:' + k); return v == null ? d : JSON.parse(v); } catch { return d; } }, set(k, v) { try { localStorage.setItem('af:' + k, JSON.stringify(v)); } catch {} } };
const cap = s => s ? s.charAt(0).toUpperCase() + s.slice(1) : s;

const ALL_ITEMS = [...M.dishes.map(d => ({...d, kind: 'food'})), ...M.drinks.map(d => ({...d, kind: 'drink'}))];
const BY_ID = Object.fromEntries(ALL_ITEMS.map(d => [d.id, d]));
const CAT_LABEL = Object.fromEntries(M.categories.map(c => [c.key, c]));
const ALLERGENS = ['Grano', 'Latte', 'Uova', 'Frutta a Guscio', 'Pesce', 'Sedano', 'Soia', 'Senape', 'Arachidi', 'Solfiti', 'Lupini'];
const ALLERGEN_LABEL = {'Grano': 'Glutine', 'Latte': 'Lattosio', 'Frutta a Guscio': 'Frutta a guscio'};
const COURSE_ORDER = ['antipasti', 'primi', 'secondi', 'contorni', 'panini', 'pane', 'dolci', 'bevande'];
const STATUS_LABEL = {new: 'Inviato', doing: 'In preparazione', ready: 'PRONTO', served: 'Servito', cancelled: 'Annullato', draft: 'Da inviare'};

const db = window.supabase ? window.supabase.createClient(C.SUPABASE_URL, C.SUPABASE_KEY, {realtime: {params: {eventsPerSecond: 20}}}) : null;

const S = {
  me: ls.get('me', ''), tables: [], orders: [], items: [], dish: {}, loaded: false, live: false, online: navigator.onLine,
  zone: ls.get('zone', 'Sala'), editing: false, cat: 'antipasti', q: '', avoid: [], kfilter: ls.get('kfilter', 'food'),
  sound: false, seenBatches: new Set(), quiz: null, score: ls.get('score', {ok: 0, tot: 0}),
};

/* ---------- Data ---------- */
async function loadAll() {
  if (!db) { S.loaded = true; render(); return; }
  try {
    const [t, o, ds] = await Promise.all([
      db.from('alforte_tables').select('*').order('zone').order('name'),
      db.from('alforte_orders').select('*').eq('status', 'open'),
      db.from('alforte_dish_state').select('*'),
    ]);
    if (t.error) throw t.error;
    S.tables = t.data || [];
    S.orders = o.data || [];
    S.dish = Object.fromEntries((ds.data || []).map(r => [r.dish_id, r]));
    const ids = S.orders.map(x => x.id);
    if (ids.length) {
      const it = await db.from('alforte_items').select('*').in('order_id', ids).order('created_at');
      S.items = it.data || [];
    } else S.items = [];
    S.items.forEach(i => S.seenBatches.add(i.batch));
    S.loaded = true; S.loadError = null;
  } catch (e) {
    console.error(e); S.loadError = e.message || String(e); S.loaded = true;
  }
  render();
}

function upsert(arr, row) { const i = arr.findIndex(x => x.id === row.id); if (i >= 0) arr[i] = row; else arr.push(row); }
function removeRow(arr, id) { const i = arr.findIndex(x => x.id === id); if (i >= 0) arr.splice(i, 1); }

function subscribe() {
  if (!db) return;
  const ch = db.channel('alforte-live');
  ch.on('postgres_changes', {event: '*', schema: 'public', table: 'alforte_tables'}, p => {
    if (p.eventType === 'DELETE') removeRow(S.tables, p.old.id); else upsert(S.tables, p.new);
    if (!S.dragging) softRender();
  });
  ch.on('postgres_changes', {event: '*', schema: 'public', table: 'alforte_orders'}, p => {
    if (p.eventType === 'DELETE' || (p.new && p.new.status !== 'open')) {
      const id = (p.old && p.old.id) || p.new.id; removeRow(S.orders, id); S.items = S.items.filter(i => i.order_id !== id);
    } else upsert(S.orders, p.new);
    softRender();
  });
  ch.on('postgres_changes', {event: '*', schema: 'public', table: 'alforte_items'}, p => {
    if (p.eventType === 'DELETE') { removeRow(S.items, p.old.id); softRender(); return; }
    const row = p.new;
    if (!S.orders.find(o => o.id === row.order_id)) { softRender(); return; }
    const prev = S.items.find(i => i.id === row.id);
    upsert(S.items, row);
    if (p.eventType === 'INSERT' && !S.seenBatches.has(row.batch)) { S.seenBatches.add(row.batch); onNewBatch(row); }
    if (prev && prev.status !== 'ready' && row.status === 'ready') onReady(row);
    softRender();
  });
  ch.on('postgres_changes', {event: '*', schema: 'public', table: 'alforte_dish_state'}, p => {
    if (p.eventType === 'DELETE') delete S.dish[p.old.dish_id]; else S.dish[p.new.dish_id] = p.new;
    softRender();
  });
  ch.subscribe(status => { S.live = status === 'SUBSCRIBED'; updateLive(); if (S.live) loadAll(); });
}

function onNewBatch(row) {
  if (route().name === 'cucina') { beep(); S.flash = row.batch; }
}
function onReady(row) {
  const o = S.orders.find(x => x.id === row.order_id);
  if (o && (o.waiter === S.me) && route().name !== 'cucina') {
    toast(`✅ Tavolo ${o.table_name}: pronto ${row.qty}× ${row.dish_name}`, 4000);
    ding();
  }
}

/* ---------- Helpers ---------- */
const openOrder = tid => S.orders.find(o => o.table_id === tid && o.status === 'open');
const orderItems = oid => S.items.filter(i => i.order_id === oid);
const tableById = id => S.tables.find(t => t.id === id);
const photoOf = d => (S.dish[d.id] && S.dish[d.id].photo_url) || d.photo || '';
const soldOut = id => !!(S.dish[id] && S.dish[id].sold_out);
function tableState(t) {
  const o = openOrder(t.id);
  if (!o) return {cls: 'free', o: null, ready: 0, pending: 0};
  const its = orderItems(o.id);
  const ready = its.filter(i => i.status === 'ready').reduce((a, i) => a + i.qty, 0);
  const pending = its.filter(i => i.status === 'new' || i.status === 'doing').length;
  return {cls: ready ? 'ready' : pending ? 'wait' : 'busy', o, ready, pending};
}
function draft(tid) { return ls.get('draft:' + tid, []); }
function setDraft(tid, d) { ls.set('draft:' + tid, d); }
function sinceMin(ts) { return Math.max(0, Math.floor((Date.now() - new Date(ts).getTime()) / 60000)); }
function hhmm(ts) { const d = new Date(ts); return d.toLocaleTimeString('it-IT', {hour: '2-digit', minute: '2-digit'}); }

let toastT;
function toast(msg, ms = 2200) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), ms); }

let actx;
function audio() { if (!actx) { try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch {} } if (actx && actx.state === 'suspended') actx.resume(); return actx; }
function tone(freq, start, dur, ctx) { const o = ctx.createOscillator(), g = ctx.createGain(); o.type = 'sine'; o.frequency.value = freq; g.gain.setValueAtTime(0.0001, ctx.currentTime + start); g.gain.exponentialRampToValueAtTime(0.5, ctx.currentTime + start + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + start + dur); o.connect(g).connect(ctx.destination); o.start(ctx.currentTime + start); o.stop(ctx.currentTime + start + dur + 0.05); }
function beep() { if (!S.sound) return; const c = audio(); if (!c) return; tone(880, 0, .18, c); tone(1175, .2, .18, c); tone(1568, .4, .35, c); }
function ding() { const c = actx; if (!c || c.state !== 'running') return; tone(1318, 0, .15, c); tone(1760, .16, .25, c); }
document.addEventListener('touchend', () => { if (S.me) audio(); }, {once: true});

/* ---------- Routing ---------- */
function route() {
  const h = location.hash.replace(/^#\/?/, '');
  const p = h.split('/').filter(Boolean);
  if (!p.length) return {name: 'map'};
  if (p[0] === 't' && p[1]) return {name: p[2] === 'add' ? 'add' : 'table', id: decodeURIComponent(p[1])};
  if (p[0] === 'edit') return {name: 'map', edit: true};
  return {name: p[0]};
}
const go = h => { location.hash = h; };
window.addEventListener('hashchange', () => { closeSheet(); S.editing = route().edit || false; render(); window.scrollTo(0, 0); });

/* ---------- Render ---------- */
let softT;
function softRender() { clearTimeout(softT); softT = setTimeout(() => { const r = route(); if ((r.name === 'menu' || r.name === 'add') && document.activeElement && document.activeElement.id === 'q') { renderDishList(); renderCartBar(); } else render(); refreshSheet(); }, 60); }

function nav(active) {
  const kcount = S.items.filter(i => i.status === 'new' && (S.kfilter === 'all' || i.kind === S.kfilter)).length;
  const tabs = [['#/', '🗺️', 'Tavoli', 'map'], ['#/menu', '📖', 'Menu', 'menu'], ['#/impara', '🎓', 'Impara', 'impara'], ['#/cucina', '👨‍🍳', 'Cucina', 'cucina']];
  return `<nav class="nav">${tabs.map(([h, i, l, k]) => `<a href="${h}" class="${active === k ? 'on' : ''}"><span class="i">${i}</span>${l}${k === 'cucina' && kcount ? `<span class="badge">${kcount}</span>` : ''}</a>`).join('')}</nav>`;
}
function top(title, sub = '', back = '') {
  return `${S.online ? '' : '<div class="offline">Sei offline · le modifiche non vengono salvate</div>'}
  <header class="top">${back ? `<a class="back" href="${back}" aria-label="Indietro">‹</a>` : ''}
  <h1>${esc(title)}${sub ? `<span class="sub">${sub}</span>` : ''}</h1>
  <button class="chip-me" data-act="me"><span class="dot-live ${S.live ? 'on' : ''}"></span>${esc(S.me || '—')}</button></header>`;
}
function updateLive() { document.querySelectorAll('.dot-live').forEach(d => d.classList.toggle('on', S.live)); }

function render() {
  const app = $('#app');
  if (!S.me) { app.innerHTML = welcome(); return; }
  const r = route();
  if (!S.loaded) { app.innerHTML = top('Al Forte') + `<div class="page"><div class="empty"><div class="big">⏳</div>Caricamento…</div></div>`; return; }
  const sy = window.scrollY;
  if (r.name === 'map') app.innerHTML = pageMap(r);
  else if (r.name === 'table') app.innerHTML = pageTable(r.id);
  else if (r.name === 'add') { app.innerHTML = pageMenu(r.id); renderDishList(); renderCartBar(); }
  else if (r.name === 'menu') { app.innerHTML = pageMenu(null); renderDishList(); }
  else if (r.name === 'cucina') { app.innerHTML = pageKitchen(); keepAwake(); }
  else if (r.name === 'impara') app.innerHTML = pageLearn();
  else { go('#/'); return; }
  if (r.name === 'map' && S.editing) bindEditor();
  window.scrollTo(0, sy);
  const oc = $('#catbar .on'); if (oc) { const bar = $('#catbar'); bar.scrollLeft = oc.offsetLeft - bar.clientWidth / 2 + oc.clientWidth / 2; }
}

/* ---------- Welcome ---------- */
function welcome() {
  return `<div class="welcome">
    <div class="logo">🏔️</div>
    <h1>Al Forte · Sala</h1>
    <p class="muted">Mappa dei tavoli, menu con ingredienti e ordini direttamente in cucina.</p>
    <label class="small muted" for="nm" style="margin-top:18px">Come ti chiami?</label>
    <input id="nm" class="field" placeholder="Il tuo nome" autocomplete="given-name" style="margin:6px 0 12px">
    <button class="btn primary block" data-act="setme">Entra come cameriere</button>
    <button class="btn ghost block" style="margin-top:10px" data-act="setkitchen">👨‍🍳 Questo è il tablet della cucina</button>
  </div>`;
}

/* ---------- Map ---------- */
function pageMap(r) {
  const zones = [...new Set(S.tables.map(t => t.zone))];
  if (!zones.includes(S.zone) && zones.length) S.zone = zones[0];
  const list = S.tables.filter(t => t.zone === S.zone);
  const st = S.tables.map(tableState);
  const busy = st.filter(s => s.o).length, ready = st.filter(s => s.ready).length;
  const covers = S.orders.reduce((a, o) => a + (o.covers || 0), 0);
  const readyItems = S.items.filter(i => i.status === 'ready');
  const mineReady = readyItems.filter(i => { const o = S.orders.find(x => x.id === i.order_id); return o && o.waiter === S.me; });
  const showReady = mineReady.length ? mineReady : readyItems;
  return top(S.editing ? 'Modifica mappa' : 'Tavoli', S.editing ? 'Trascina i tavoli · tocca per modificare' : `${busy} occupati · ${S.tables.length - busy} liberi`) + `
  <div class="page">
    ${S.loadError ? `<div class="card" style="padding:12px;margin-bottom:10px;border-left:5px solid var(--bad)"><b>Problema di connessione</b><div class="small muted">${esc(S.loadError)}</div><button class="btn sm" data-act="reload" style="margin-top:8px">Riprova</button></div>` : ''}
    <div class="seg">${zones.map(z => `<button class="${z === S.zone ? 'on' : ''}" data-act="zone" data-z="${esc(z)}">${z === 'Terrazza' ? '☀️ ' : '🏠 '}${esc(z)}</button>`).join('')}</div>
    <div class="legend"><span><i style="background:#fff;border:2px solid #b9a88f"></i>Libero</span><span><i style="background:var(--wood)"></i>Occupato</span><span><i style="background:var(--warn)"></i>In cucina</span><span><i style="background:var(--ok)"></i>Piatti pronti</span></div>
    <div class="map ${S.editing ? 'editing' : ''}" id="map">
      <span class="zonelabel">${esc(S.zone)}</span>
      ${list.map(t => { const s = tableState(t); return `<button class="tbl ${esc(t.shape)} ${s.cls === 'free' ? '' : s.cls} ${s.o && s.o.waiter === S.me ? 'mine' : ''}" style="left:${t.x}%;top:${t.y}%" data-act="table" data-id="${esc(t.id)}">
        <span class="n">${esc(t.name)}</span><span class="s">${s.o ? (s.o.covers ? s.o.covers + ' 👤' : 'occupato') : t.seats + ' posti'}</span>${s.ready ? `<span class="pill">${s.ready}</span>` : ''}</button>`; }).join('')}
    </div>
    ${S.editing ? `<div class="row" style="margin-top:12px"><button class="btn primary grow" data-act="addtable">＋ Aggiungi tavolo</button><a class="btn" href="#/">Fatto ✓</a></div>
      <p class="small muted">Le modifiche si salvano subito e le vedono tutti.</p>` : `
    <div class="stats"><div class="card stat"><b>${busy}</b><span>tavoli occupati</span></div><div class="card stat"><b>${covers}</b><span>coperti</span></div><div class="card stat"><b style="color:${ready ? 'var(--ok)' : 'inherit'}">${ready}</b><span>tavoli con piatti pronti</span></div></div>
    ${showReady.length ? `<div class="sectiontitle">✅ Pronti da portare ${mineReady.length ? '(tuoi)' : ''}</div><div class="readylist">${showReady.map(i => `<a class="card" href="#/t/${encodeURIComponent(i.table_id)}" style="text-decoration:none;color:inherit"><b style="font-size:20px;min-width:40px">${esc(i.table_name)}</b><span class="grow"><b>${i.qty}× ${esc(i.dish_name)}</b>${i.removed.length ? `<div class="small" style="color:var(--bad)">senza ${esc(i.removed.join(', '))}</div>` : ''}</span><span class="st ready">Pronto</span></a>`).join('')}</div>` : ''}
    <div class="row" style="margin-top:16px"><a class="btn ghost sm" href="#/edit">✏️ Modifica mappa</a><span class="grow"></span><span class="small muted">${S.live ? 'Sincronizzato in tempo reale' : 'Connessione…'}</span></div>`}
  </div>` + nav('map');
}

function bindEditor() {
  const map = $('#map'); if (!map) return;
  map.querySelectorAll('.tbl').forEach(el => {
    el.addEventListener('pointerdown', e => {
      e.preventDefault();
      const id = el.dataset.id, t = tableById(id), rect = map.getBoundingClientRect();
      const sx = e.clientX, sy = e.clientY, ox = t.x, oy = t.y; let moved = false;
      el.setPointerCapture(e.pointerId); el.classList.add('drag'); S.dragging = true;
      const mv = ev => { const dx = (ev.clientX - sx) / rect.width * 100, dy = (ev.clientY - sy) / rect.height * 100; if (Math.abs(dx) + Math.abs(dy) > 1.2) moved = true; t.x = Math.max(0, Math.min(88, ox + dx)); t.y = Math.max(0, Math.min(88, oy + dy)); el.style.left = t.x + '%'; el.style.top = t.y + '%'; };
      const up = async () => { el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); el.classList.remove('drag'); S.dragging = false;
        if (moved) { const {error} = await db.from('alforte_tables').update({x: Math.round(t.x * 10) / 10, y: Math.round(t.y * 10) / 10, updated_at: new Date().toISOString()}).eq('id', id); if (error) toast('Errore salvataggio'); }
        else editTableSheet(t); };
      el.addEventListener('pointermove', mv); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    });
  });
}

function editTableSheet(t) {
  const isNew = !t;
  t = t || {id: 'X' + Date.now().toString(36), name: String(S.tables.filter(x => x.zone === S.zone).length + 1), zone: S.zone, x: 40, y: 40, seats: 4, shape: 'square'};
  openSheet(`<div class="grab"></div><div class="body">
    <h2>${isNew ? 'Nuovo tavolo' : 'Tavolo ' + esc(t.name)}</h2>
    <label class="small muted">Nome / numero</label><input class="field" id="tn" value="${esc(t.name)}" style="margin:4px 0 10px">
    <label class="small muted">Posti</label><input class="field" id="ts" type="number" inputmode="numeric" value="${t.seats}" style="margin:4px 0 10px">
    <label class="small muted">Forma</label>
    <div class="seg" id="tsh" style="margin:4px 0 10px">${[['square', '◻️ Quadrato'], ['rect', '▭ Lungo'], ['round', '◯ Rotondo']].map(([k, l]) => `<button class="${t.shape === k ? 'on' : ''}" data-v="${k}">${l}</button>`).join('')}</div>
    <label class="small muted">Zona</label><input class="field" id="tz" value="${esc(t.zone)}" list="zl" style="margin:4px 0 14px"><datalist id="zl"><option>Sala</option><option>Terrazza</option></datalist>
    <button class="btn primary block" id="tsave">Salva</button>
    ${isNew ? '' : '<button class="btn danger block" id="tdel" style="margin-top:8px">Elimina tavolo</button>'}
  </div>`);
  let shape = t.shape;
  $('#tsh').onclick = e => { const b = e.target.closest('button'); if (!b) return; shape = b.dataset.v; [...$('#tsh').children].forEach(x => x.classList.toggle('on', x === b)); };
  $('#tsave').onclick = async () => {
    const row = {id: t.id, name: $('#tn').value.trim() || t.name, seats: parseInt($('#ts').value) || 4, shape, zone: $('#tz').value.trim() || 'Sala', x: t.x, y: t.y, updated_at: new Date().toISOString()};
    const {error} = await db.from('alforte_tables').upsert(row); if (error) return toast('Errore: ' + error.message);
    upsert(S.tables, row); S.zone = row.zone; closeSheet(); render();
  };
  if (!isNew) $('#tdel').onclick = async () => {
    if (openOrder(t.id)) return toast('Il tavolo ha un ordine aperto');
    if (!confirm('Eliminare il tavolo ' + t.name + '?')) return;
    const {error} = await db.from('alforte_tables').delete().eq('id', t.id); if (error) return toast('Errore');
    removeRow(S.tables, t.id); closeSheet(); render();
  };
}

/* ---------- Table ---------- */
function pageTable(id) {
  const t = tableById(id);
  if (!t) return top('Tavolo', '', '#/') + `<div class="page"><div class="empty">Tavolo non trovato</div></div>` + nav('map');
  const o = openOrder(id), d = draft(id);
  const head = top('Tavolo ' + t.name, `${esc(t.zone)} · ${t.seats} posti`, '#/');
  if (!o) {
    return head + `<div class="page">
      <div class="card" style="padding:22px;text-align:center">
        <div style="font-size:46px">🪑</div><h2 style="margin:6px 0 4px">Tavolo libero</h2>
        <p class="muted small">Quanti coperti?</p>
        <div class="row" style="justify-content:center;margin:10px 0 16px"><div class="stepper"><button data-act="cov" data-d="-1">−</button><span id="cov">${Math.min(t.seats, 2)}</span><button data-act="cov" data-d="1">＋</button></div></div>
        <button class="btn primary block" data-act="open" data-id="${esc(id)}">Apri tavolo</button>
      </div>
      ${d.length ? `<p class="small muted" style="text-align:center;margin-top:10px">Hai ${d.length} piatti in bozza per questo tavolo.</p>` : ''}
    </div>` + nav('map');
  }
  const its = orderItems(o.id).slice().sort((a, b) => COURSE_ORDER.indexOf(a.category) - COURSE_ORDER.indexOf(b.category) || new Date(a.created_at) - new Date(b.created_at));
  const active = its.filter(i => i.status !== 'cancelled');
  const total = active.reduce((a, i) => a + i.qty * Number(i.price), 0) + (o.covers || 0) * M.restaurant.cover;
  const readyN = its.filter(i => i.status === 'ready').length;
  const itemRow = (i, isDraft, idx) => `<div class="it">
      <span class="q">${i.qty}×</span>
      <div class="grow"><div class="nm">${esc(i.dish_name || i.name)}</div>
        ${i.removed && i.removed.length ? `<div class="mods">SENZA ${esc(i.removed.join(', ').toUpperCase())}</div>` : ''}
        ${i.note ? `<div class="note">📝 ${esc(i.note)}</div>` : ''}
        ${isDraft ? '' : `<div class="small muted">${hhmm(i.created_at)}${i.waiter && i.waiter !== S.me ? ' · ' + esc(i.waiter) : ''}</div>`}
      </div>
      <div style="text-align:right;display:flex;flex-direction:column;gap:6px;align-items:flex-end">
        <span class="st ${isDraft ? 'draft' : i.status}">${STATUS_LABEL[isDraft ? 'draft' : i.status]}</span>
        ${isDraft ? `<button class="btn sm danger" data-act="deldraft" data-i="${idx}">Rimuovi</button>` :
          i.status === 'ready' ? `<button class="btn sm ok" data-act="served" data-id="${i.id}">Servito ✓</button>` :
          i.status === 'new' ? `<button class="small muted" data-act="cancelitem" data-id="${i.id}" style="text-decoration:underline">annulla</button>` : ''}
      </div></div>`;
  return head + `<div class="page">
    <div class="card tablehead"><div class="big">${esc(t.name)}</div>
      <div class="grow"><b>${o.covers || 0} coperti</b><div class="small muted">Aperto alle ${hhmm(o.created_at)} · ${esc(o.waiter || '')}</div></div>
      <button class="btn sm ghost" data-act="covers" data-id="${o.id}">👤 ±</button></div>
    ${d.length ? `<div class="sectiontitle">🕐 Da inviare in cucina</div><div class="card items">${d.map((x, k) => itemRow(x, true, k)).join('')}</div>
      <button class="btn accent block" style="margin-top:10px;min-height:54px;font-size:17px" data-act="send" data-id="${esc(id)}">🔥 Invia in cucina (${d.reduce((a, x) => a + x.qty, 0)})</button>` : ''}
    <a class="btn primary block" style="margin-top:12px" href="#/t/${encodeURIComponent(id)}/add">＋ Aggiungi piatti / bevande</a>
    ${readyN ? `<button class="btn ok block" style="margin-top:8px" data-act="allserved" data-id="${o.id}">✓ Tutto il pronto è servito (${readyN})</button>` : ''}
    ${its.length ? `<div class="sectiontitle">Ordinato</div><div class="card items">${its.map(i => itemRow(i, false)).join('')}</div>` : `<div class="empty"><div class="big">🍽️</div>Ancora niente ordinato</div>`}
    <div class="card total" style="margin-top:12px"><span>Totale (con ${o.covers || 0} coperti)</span><span>${euro(total)}</span></div>
    <div class="row" style="margin-top:12px"><button class="btn ghost grow" data-act="move" data-id="${o.id}">↔ Sposta</button><button class="btn ghost grow" data-act="bill" data-id="${o.id}">🧾 Conto</button><button class="btn danger grow" data-act="close" data-id="${o.id}">Chiudi</button></div>
  </div>` + nav('map');
}

async function openTable(id) {
  const t = tableById(id); const covers = parseInt($('#cov').textContent) || 0;
  const existing = await db.from('alforte_orders').select('id').eq('table_id', id).eq('status', 'open').limit(1);
  if (existing.data && existing.data.length) { await loadAll(); return toast('Il tavolo era già aperto'); }
  const row = {id: uid(), table_id: id, table_name: t.name, waiter: S.me, covers, status: 'open'};
  const {data, error} = await db.from('alforte_orders').insert(row).select().single();
  if (error) return toast('Errore: ' + error.message);
  upsert(S.orders, data); render();
}

async function sendDraft(tid) {
  const o = openOrder(tid), d = draft(tid); if (!o || !d.length) return;
  const batch = uid(); S.seenBatches.add(batch);
  const rows = d.map(x => ({id: uid(), order_id: o.id, table_id: tid, table_name: o.table_name, batch, waiter: S.me, dish_id: x.dish_id, dish_name: x.name, category: x.cat, kind: x.kind, qty: x.qty, price: x.price, removed: x.removed || [], note: x.note || null, status: 'new'}));
  const btn = $('[data-act="send"]'); if (btn) { btn.disabled = true; btn.textContent = 'Invio…'; }
  const {data, error} = await db.from('alforte_items').insert(rows).select();
  if (error) { toast('Non inviato! Riprova · ' + error.message, 4000); render(); return; }
  data.forEach(r => upsert(S.items, r)); setDraft(tid, []); toast('🔥 Inviato in cucina'); render();
}

async function setItemStatus(ids, status) {
  ids = [].concat(ids); if (!ids.length) return;
  ids.forEach(id => { const it = S.items.find(i => i.id === id); if (it) it.status = status; });
  softRender();
  const {error} = await db.from('alforte_items').update({status, updated_at: new Date().toISOString()}).in('id', ids);
  if (error) { toast('Errore: ' + error.message); loadAll(); }
}

function billSheet(oid) {
  const o = S.orders.find(x => x.id === oid); if (!o) return;
  const groups = {};
  orderItems(oid).filter(i => i.status !== 'cancelled').forEach(i => { const k = i.dish_name + '|' + i.price; groups[k] = groups[k] || {n: i.dish_name, p: Number(i.price), q: 0}; groups[k].q += i.qty; });
  const lines = Object.values(groups);
  if (o.covers) lines.push({n: 'Coperto', p: M.restaurant.cover, q: o.covers});
  const total = lines.reduce((a, l) => a + l.p * l.q, 0);
  openSheet(`<div class="grab"></div><div class="body"><h2>🧾 Conto · Tavolo ${esc(o.table_name)}</h2>
    <div class="card items" style="margin-top:12px;box-shadow:none;border:1px solid var(--line)">${lines.map(l => `<div class="it"><span class="q">${l.q}×</span><span class="grow nm">${esc(l.n)}</span><span class="pr">${euro(l.p * l.q)}</span></div>`).join('')}</div>
    <div class="total"><span>Totale</span><span>${euro(total)}</span></div>
    <p class="small muted">Riepilogo per la cassa. Prezzi dal menu digitale.</p>
    <button class="btn block" data-act="closesheet">Chiudi</button></div>`);
}

function moveSheet(oid) {
  const o = S.orders.find(x => x.id === oid);
  const free = S.tables.filter(t => !openOrder(t.id));
  openSheet(`<div class="grab"></div><div class="body"><h2>Sposta tavolo ${esc(o.table_name)} su…</h2>
    <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(70px,1fr));gap:8px;margin-top:14px">${free.map(t => `<button class="btn" data-act="moveto" data-o="${oid}" data-t="${esc(t.id)}">${esc(t.name)}</button>`).join('')}</div>
    ${free.length ? '' : '<p class="muted">Nessun tavolo libero.</p>'}</div>`);
}

function coversSheet(oid) {
  const o = S.orders.find(x => x.id === oid);
  openSheet(`<div class="grab"></div><div class="body" style="text-align:center"><h2>Coperti · Tavolo ${esc(o.table_name)}</h2>
    <div class="row" style="justify-content:center;margin:16px 0"><div class="stepper"><button data-act="cov" data-d="-1">−</button><span id="cov">${o.covers || 0}</span><button data-act="cov" data-d="1">＋</button></div></div>
    <button class="btn primary block" data-act="savecovers" data-id="${oid}">Salva</button></div>`);
}

/* ---------- Menu ---------- */
function pageMenu(tid) {
  const t = tid ? tableById(tid) : null;
  const head = tid ? top('Ordina · Tavolo ' + (t ? t.name : ''), 'Tocca un piatto per ingredienti e modifiche', '#/t/' + encodeURIComponent(tid)) : top('Menu', `${M.dishes.length} piatti · ${M.drinks.length} bevande`);
  return head + `<div class="page" style="padding-top:0">
    <div class="catbar" id="catbar">${M.categories.map(c => `<button class="${S.cat === c.key ? 'on' : ''}" data-act="cat" data-c="${c.key}">${c.icon} ${esc(c.label)}</button>`).join('')}</div>
    <div class="search"><input id="q" type="search" placeholder="🔎 Cerca piatto o ingrediente…" value="${esc(S.q)}" autocomplete="off"></div>
    <div class="filters"><span class="small muted" style="align-self:center">Il cliente non può mangiare:</span>${['Grano', 'Latte', 'Uova', 'Frutta a Guscio', 'Pesce', 'Sedano'].map(a => `<button class="${S.avoid.includes(a) ? 'on' : ''}" data-act="avoid" data-a="${a}">${ALLERGEN_LABEL[a] || a}</button>`).join('')}</div>
    <div id="dl"></div>
  </div><div id="cartbar"></div>` + nav(tid ? 'map' : 'menu');
}

function dishCard(d, tid) {
  const ph = photoOf(d), so = soldOut(d.id);
  const flagged = S.avoid.some(a => d.all.includes(a));
  const inDraft = tid ? draft(tid).filter(x => x.dish_id === d.id).reduce((a, x) => a + x.qty, 0) : 0;
  return `<button class="card dish ${so ? 'off' : ''} ${flagged ? 'flag' : ''}" data-act="dish" data-id="${d.id}">
    <div class="ph" style="${ph ? `background-image:url('${esc(ph)}')` : ''}">${ph ? '' : CAT_LABEL[d.cat].icon}</div>
    ${inDraft ? `<span class="qtyb">${inDraft}</span>` : ''}
    <div class="grow"><div class="row" style="align-items:flex-start"><div class="grow"><div class="nm">${esc(d.name)}</div><div class="en">${esc(d.en)}</div></div><span class="pr">${d.price ? euro(d.price) : ''}</span></div>
      <div class="ing">${esc(d.ing.join(', '))}</div>
      <div style="margin-top:4px">${so ? '<span class="tag bad">Esaurito</span> ' : ''}${flagged ? `<span class="tag bad">Contiene ${esc(S.avoid.filter(a => d.all.includes(a)).map(a => ALLERGEN_LABEL[a] || a).join(', '))}</span>` : ''}</div>
    </div></button>`;
}

function renderDishList() {
  const el = $('#dl'); if (!el) return;
  const r = route(); const tid = r.name === 'add' ? r.id : null;
  const q = S.q.trim().toLowerCase();
  if (q) {
    const ds = M.dishes.filter(d => (d.name + ' ' + d.en + ' ' + d.ing.join(' ')).toLowerCase().includes(q));
    const dr = M.drinks.filter(d => (d.name + ' ' + d.group + ' ' + d.cellar).toLowerCase().includes(q));
    el.innerHTML = (ds.length ? `<div class="dishes">${ds.map(d => dishCard(d, tid)).join('')}</div>` : '') +
      (dr.length ? `<div class="sectiontitle">Bevande</div><div class="card">${dr.map(d => drinkRow(d, tid)).join('')}</div>` : '') +
      (!ds.length && !dr.length ? `<div class="empty">Nessun risultato per “${esc(S.q)}”</div>` : '');
    return;
  }
  if (S.cat === 'bevande') {
    const groups = [...new Set(M.drinks.map(d => d.group))];
    el.innerHTML = groups.map(g => `<div class="sectiontitle">${esc(g)}</div><div class="card drinkgroup">${M.drinks.filter(d => d.group === g).map(d => drinkRow(d, tid)).join('')}</div>`).join('');
    return;
  }
  const ds = M.dishes.filter(d => d.cat === S.cat);
  el.innerHTML = `<div class="dishes">${ds.map(d => dishCard(d, tid)).join('')}</div>`;
}

function drinkRow(d, tid) {
  const n = tid ? draft(tid).filter(x => x.dish_id === d.id).reduce((a, x) => a + x.qty, 0) : 0;
  const so = soldOut(d.id);
  return `<button class="drink ${so ? 'off' : ''}" data-act="${tid ? 'adddrink' : 'drinkinfo'}" data-id="${d.id}" style="${so ? 'opacity:.45' : ''}">
    ${n ? `<span class="q">${n}</span>` : ''}<span class="grow"><b>${esc(d.name)}</b>${d.cellar ? ` <span class="small muted">${esc(d.cellar)}</span>` : ''}${so ? ' <span class="tag bad">Esaurito</span>' : ''}</span>
    <span class="pr" style="font-weight:800;color:var(--accent)">${euro(d.price)}</span>${tid ? '<span style="font-size:20px;color:var(--accent);font-weight:800;margin-left:6px">＋</span>' : ''}</button>`;
}

function renderCartBar() {
  const el = $('#cartbar'); if (!el) return;
  const r = route(); if (r.name !== 'add') { el.innerHTML = ''; return; }
  const d = draft(r.id); const n = d.reduce((a, x) => a + x.qty, 0);
  el.innerHTML = n ? `<div class="cartbar"><a class="btn accent block" style="min-height:54px;font-size:17px;box-shadow:0 6px 20px rgba(0,0,0,.2)" href="#/t/${encodeURIComponent(r.id)}">🧾 Rivedi e invia (${n}) · ${euro(d.reduce((a, x) => a + x.qty * x.price, 0))}</a></div>` : '';
}

/* ---------- Dish sheet ---------- */
let sheetState = null;
function dishSheet(id, tid) {
  const d = BY_ID[id]; if (!d) return;
  sheetState = {type: 'dish', id, tid, removed: [], qty: 1, note: ''};
  drawDishSheet();
}
function drawDishSheet() {
  const st = sheetState, d = BY_ID[st.id], tid = st.tid, ph = photoOf(d), so = soldOut(d.id);
  const local = S.dish[d.id] && S.dish[d.id].photo_url;
  const quickNotes = ['Senza glutine', 'Porzione bimbo', 'Ben cotta', 'Media', 'Al sangue', 'Da dividere', 'Prima uscita', 'Dopo'];
  openSheet(`
    <div class="hero" style="${ph ? `background-image:url('${esc(ph)}')` : ''}">${ph ? '' : CAT_LABEL[d.cat].icon}<button class="close" data-act="closesheet">✕</button></div>
    <div class="body">
      <div class="row" style="align-items:flex-start"><div class="grow"><h2>${esc(d.name)}</h2><div class="muted" style="font-style:italic">${esc(d.en)}</div></div><b style="font-size:20px;color:var(--accent)">${d.price ? euro(d.price) : ''}</b></div>
      <div style="margin-top:6px">${so ? '<span class="tag bad">Esaurito oggi</span> ' : ''}<span class="tag">${esc(CAT_LABEL[d.cat].label)}</span></div>
      ${d.desc ? `<div class="desc">💬 <b>Come spiegarlo:</b> ${esc(d.desc)}<div class="en">🇬🇧 ${esc(d.descEn)}</div></div>` : ''}
      <div class="sectiontitle" style="margin-top:14px">Ingredienti ${tid ? '<span style="text-transform:none;letter-spacing:0;font-weight:600;color:var(--muted)">— tocca per togliere</span>' : ''}</div>
      <div class="ingchips">${d.ing.map(i => tid ? `<button class="${st.removed.includes(i) ? 'no' : ''}" data-act="toggleing" data-i="${esc(i)}">${st.removed.includes(i) ? '✕ ' : ''}${esc(i)}</button>` : `<span>${esc(i)}</span>`).join('')}</div>
      ${d.all.length ? `<div class="sectiontitle">⚠️ Allergeni</div><div class="allerg">${d.all.map(a => `<span>${esc(ALLERGEN_LABEL[a] || a)}</span>`).join('')}</div>` : '<div class="small muted" style="margin-top:10px">Nessun allergene dichiarato.</div>'}
      ${tid ? `
        <div class="sectiontitle">Nota per la cucina</div>
        <textarea class="field" id="dnote" rows="2" placeholder="Es. condimento a parte, porzione piccola…">${esc(st.note)}</textarea>
        <div class="quick">${quickNotes.map(n => `<button data-act="qnote" data-n="${esc(n)}" class="${st.note.includes(n) ? 'on' : ''}">${esc(n)}</button>`).join('')}</div>
        <div class="row" style="margin-top:16px"><div class="stepper"><button data-act="qty" data-d="-1">−</button><span id="dq">${st.qty}</span><button data-act="qty" data-d="1">＋</button></div>
          <button class="btn primary grow" data-act="adddish" ${so ? 'disabled' : ''} style="min-height:50px">${so ? 'Esaurito' : 'Aggiungi · ' + euro(d.price * st.qty)}</button></div>` : ''}
      <div class="row" style="margin-top:18px;flex-wrap:wrap">
        <button class="btn sm ghost" data-act="soldout">${so ? '✅ Di nuovo disponibile' : '🚫 Segna esaurito'}</button>
        <label class="btn sm ghost" style="cursor:pointer">📷 ${local ? 'Cambia foto' : 'Foto reale del piatto'}<input type="file" accept="image/*" id="photoin" hidden></label>
      </div>
      ${d.credit && !local ? `<div class="credit">Foto indicativa: ${d.credit}. Sostituiscila con una foto vera del vostro piatto.</div>` : ''}
    </div>`);
  const n = $('#dnote'); if (n) n.addEventListener('input', () => { st.note = n.value; });
  const pi = $('#photoin'); if (pi) pi.addEventListener('change', () => uploadPhoto(d.id, pi.files[0]));
}

async function uploadPhoto(id, file) {
  if (!file) return;
  toast('Caricamento foto…', 8000);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file); });
    const max = 1100, sc = Math.min(1, max / Math.max(img.width, img.height));
    const cv = document.createElement('canvas'); cv.width = Math.round(img.width * sc); cv.height = Math.round(img.height * sc);
    cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
    const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.82));
    const path = `dish-${id}-${Date.now()}.jpg`;
    const up = await db.storage.from('alforte-photos').upload(path, blob, {contentType: 'image/jpeg', upsert: true});
    if (up.error) throw up.error;
    const url = db.storage.from('alforte-photos').getPublicUrl(path).data.publicUrl;
    const row = {dish_id: id, photo_url: url, sold_out: soldOut(id), updated_at: new Date().toISOString()};
    const r = await db.from('alforte_dish_state').upsert(row); if (r.error) throw r.error;
    S.dish[id] = row; toast('📷 Foto salvata per tutti'); drawDishSheet(); renderDishList();
  } catch (e) { toast('Errore foto: ' + (e.message || e), 4000); }
}

/* ---------- Kitchen ---------- */
function pageKitchen() {
  const f = S.kfilter;
  const act = S.items.filter(i => ['new', 'doing', 'ready'].includes(i.status) && (f === 'all' || i.kind === f));
  const batches = {};
  act.forEach(i => { (batches[i.batch] = batches[i.batch] || []).push(i); });
  const list = Object.values(batches).map(its => ({its: its.sort((a, b) => COURSE_ORDER.indexOf(a.category) - COURSE_ORDER.indexOf(b.category)), t: its[0].created_at, done: its.every(i => i.status === 'ready')})).sort((a, b) => new Date(a.t) - new Date(b.t));
  const todo = list.filter(b => !b.done), done = list.filter(b => b.done);
  const totals = {};
  act.filter(i => i.status !== 'ready').forEach(i => { totals[i.dish_name] = (totals[i.dish_name] || 0) + i.qty; });
  const ticket = b => {
    const m = sinceMin(b.t), cls = b.done ? 'done' : m >= 25 ? 'verylate' : m >= 15 ? 'late' : '';
    const i0 = b.its[0];
    return `<div class="card ticket ${cls} ${S.flash === i0.batch ? 'newflash' : ''}">
      <div class="th"><span class="tn">${esc(i0.table_name)}</span><div class="grow"><div class="tw">${esc(i0.waiter || '')} · ${hhmm(b.t)}</div></div><span class="tm">${m}′</span></div>
      ${b.its.map(i => `<button class="ki ${i.status}" data-act="kstep" data-id="${i.id}"><span class="q">${i.qty}×</span><span class="grow"><div class="nm">${esc(i.dish_name)}</div>
        ${i.removed.length ? `<div class="mods">✕ SENZA ${esc(i.removed.join(', ').toUpperCase())}</div>` : ''}${i.note ? `<div class="note">📝 ${esc(i.note)}</div>` : ''}</span>
        <span class="st ${i.status}">${i.status === 'new' ? 'Nuovo' : i.status === 'doing' ? 'In corso' : 'Pronto'}</span></button>`).join('')}
      <div class="tf">${b.done ? `<button class="btn sm ghost grow" data-act="kserved" data-b="${i0.batch}">Ritirato ✓</button>` : `<button class="btn sm ok grow" data-act="kready" data-b="${i0.batch}">Tutto pronto ✓</button>`}</div>
    </div>`;
  };
  const soldList = ALL_ITEMS.filter(d => soldOut(d.id));
  return top('Cucina', `${todo.length} comande da fare · ${done.length} pronte`) + `<div class="kitchen">
    <div class="ktop"><div class="seg" style="min-width:270px">${[['food', '🍳 Cucina'], ['drink', '🍷 Bar'], ['all', 'Tutto']].map(([k, l]) => `<button class="${f === k ? 'on' : ''}" data-act="kf" data-k="${k}">${l}</button>`).join('')}</div>
      <button class="btn sm ${S.sound ? 'ok' : 'accent'}" data-act="sound">${S.sound ? '🔔 Suono attivo' : '🔕 Attiva suono'}</button>
      <span class="small muted">Tocca un piatto: nuovo → in corso → pronto</span></div>
    <div class="kcols"><div>
      ${todo.length ? `<div class="tickets">${todo.map(ticket).join('')}</div>` : `<div class="empty card"><div class="big">🧑‍🍳</div>Nessuna comanda in attesa</div>`}
      ${done.length ? `<div class="sectiontitle">✅ Pronte · in attesa del cameriere</div><div class="tickets">${done.map(ticket).join('')}</div>` : ''}
    </div><div>
      ${Object.keys(totals).length ? `<div class="sectiontitle" style="margin-top:0">Da preparare in totale</div><div class="card items">${Object.entries(totals).sort((a, b) => b[1] - a[1]).map(([n, q]) => `<div class="it"><span class="q">${q}×</span><span class="grow nm">${esc(n)}</span></div>`).join('')}</div>` : ''}
      <div class="sectiontitle">🚫 Esauriti oggi</div>
      <div class="card soldout">${soldList.length ? soldList.map(d => `<div class="so"><span>${esc(d.name)}</span><button class="btn sm ghost" data-act="unsold" data-id="${d.id}">Disponibile</button></div>`).join('') : '<div class="so muted">Nessuno · si segnano dal menu</div>'}</div>
    </div></div>
  </div>` + nav('cucina');
}

let wakeLock;
async function keepAwake() { try { if ('wakeLock' in navigator && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } } catch {} }

/* ---------- Learn ---------- */
function newQuiz() {
  const pool = M.dishes.filter(d => d.price > 0 && d.cat !== 'pane' && !/^Maggiorazione/.test(d.name));
  const d = pool[Math.floor(Math.random() * pool.length)];
  const same = pool.filter(x => x.cat === d.cat && x.name !== d.name);
  const others = (same.length >= 3 ? same : pool.filter(x => x.name !== d.name)).sort(() => Math.random() - .5).slice(0, 3);
  S.quiz = {id: d.id, opts: [d, ...others].sort(() => Math.random() - .5).map(x => x.id), answered: null};
}
function pageLearn() {
  if (!S.quiz) newQuiz();
  const q = S.quiz, d = BY_ID[q.id], ph = photoOf(d);
  const sc = S.score;
  return top('Impara il menu', 'Indovina il piatto dagli ingredienti') + `<div class="page">
    <div class="score"><span>✅ ${sc.ok}</span><span>📝 ${sc.tot}</span><span>${sc.tot ? Math.round(sc.ok / sc.tot * 100) : 0}%</span><button class="small muted" data-act="resetscore" style="text-decoration:underline">azzera</button></div>
    <div class="card quiz">
      <div class="qph" style="${ph ? `background-image:url('${esc(ph)}')` : ''}">${ph ? '' : CAT_LABEL[d.cat].icon}</div>
      <span class="tag">${esc(CAT_LABEL[d.cat].label)}</span>
      <p style="font-size:17px;margin:10px 0 0"><b>Ingredienti:</b> ${esc(d.ing.slice(0, 7).join(', '))}</p>
      <div class="opts">${q.opts.map(id => { const o = BY_ID[id]; let cls = ''; if (q.answered) { if (id === q.id) cls = 'right'; else if (id === q.answered) cls = 'wrong'; } return `<button class="${cls}" data-act="answer" data-id="${id}" ${q.answered ? 'disabled' : ''}>${esc(o.name)} <span class="small" style="opacity:.7">${euro(o.price)}</span></button>`; }).join('')}</div>
      ${q.answered ? `<div class="desc" style="text-align:left">${q.answered === q.id ? '🎉 Giusto! ' : '❌ Era <b>' + esc(d.name) + '</b>. '}${esc(d.desc || '')}${d.all.length ? `<div class="small" style="margin-top:6px">⚠️ Allergeni: ${esc(d.all.map(a => ALLERGEN_LABEL[a] || a).join(', '))}</div>` : ''}</div>
        <button class="btn primary block" style="margin-top:12px" data-act="nextq">Prossimo →</button>` : ''}
    </div>
    <p class="small muted" style="text-align:center;margin-top:14px">Consiglio: nel Menu apri ogni piatto e leggi “Come spiegarlo”.</p>
  </div>` + nav('impara');
}

/* ---------- Sheet infra ---------- */
function openSheet(html) {
  const root = $('#sheet-root');
  const sh = root.querySelector('.sheet');
  if (sh) { const keep = sh.scrollTop; sh.innerHTML = html; sh.scrollTop = keep; }
  else root.innerHTML = `<div class="backdrop" data-act="closesheet"></div><div class="sheet">${html}</div>`;
  document.body.style.overflow = 'hidden';
}
function closeSheet() { $('#sheet-root').innerHTML = ''; sheetState = null; document.body.style.overflow = ''; }
function refreshSheet() { if (sheetState && sheetState.type === 'dish' && !(document.activeElement && document.activeElement.id === 'dnote')) drawDishSheet(); }

/* ---------- Events ---------- */
document.addEventListener('click', async e => {
  const el = e.target.closest('[data-act]'); if (!el) return;
  const a = el.dataset.act, r = route();
  switch (a) {
    case 'setme': { const v = $('#nm').value.trim(); if (!v) return toast('Scrivi il tuo nome'); S.me = v; ls.set('me', v); audio(); render(); break; }
    case 'setkitchen': S.me = 'Cucina'; ls.set('me', 'Cucina'); audio(); go('#/cucina'); render(); break;
    case 'me': { const v = prompt('Il tuo nome (vuoto = esci)', S.me); if (v === null) return; S.me = v.trim(); ls.set('me', S.me); render(); break; }
    case 'reload': S.loaded = false; render(); loadAll(); break;
    case 'zone': S.zone = el.dataset.z; ls.set('zone', S.zone); render(); break;
    case 'table': if (!S.editing) go('#/t/' + encodeURIComponent(el.dataset.id)); break;
    case 'addtable': editTableSheet(null); break;
    case 'cov': { const c = $('#cov'); c.textContent = Math.max(0, Math.min(40, (parseInt(c.textContent) || 0) + parseInt(el.dataset.d))); break; }
    case 'open': el.disabled = true; await openTable(el.dataset.id); break;
    case 'send': await sendDraft(el.dataset.id); break;
    case 'deldraft': { const d = draft(r.id); d.splice(+el.dataset.i, 1); setDraft(r.id, d); render(); break; }
    case 'served': setItemStatus(el.dataset.id, 'served'); break;
    case 'allserved': setItemStatus(orderItems(el.dataset.id).filter(i => i.status === 'ready').map(i => i.id), 'served'); break;
    case 'cancelitem': if (confirm('Annullare questo piatto? La cucina lo vedrà sparire.')) setItemStatus(el.dataset.id, 'cancelled'); break;
    case 'covers': coversSheet(el.dataset.id); break;
    case 'savecovers': { const n = parseInt($('#cov').textContent) || 0; const o = S.orders.find(x => x.id === el.dataset.id); o.covers = n; closeSheet(); render(); await db.from('alforte_orders').update({covers: n}).eq('id', o.id); break; }
    case 'bill': billSheet(el.dataset.id); break;
    case 'move': moveSheet(el.dataset.id); break;
    case 'moveto': {
      const o = S.orders.find(x => x.id === el.dataset.o), t = tableById(el.dataset.t);
      const dOld = draft(o.table_id); if (dOld.length) { setDraft(t.id, draft(t.id).concat(dOld)); setDraft(o.table_id, []); }
      const e1 = await db.from('alforte_orders').update({table_id: t.id, table_name: t.name}).eq('id', o.id);
      const e2 = await db.from('alforte_items').update({table_id: t.id, table_name: t.name}).eq('order_id', o.id);
      if (e1.error || e2.error) return toast('Errore spostamento');
      o.table_id = t.id; o.table_name = t.name; orderItems(o.id).forEach(i => { i.table_id = t.id; i.table_name = t.name; });
      closeSheet(); toast('Spostato su ' + t.name); go('#/t/' + encodeURIComponent(t.id)); break;
    }
    case 'close': {
      const o = S.orders.find(x => x.id === el.dataset.id);
      const pend = orderItems(o.id).filter(i => i.status === 'new' || i.status === 'doing').length;
      if (!confirm(`Chiudere il tavolo ${o.table_name}?${pend ? `\n\nAttenzione: ${pend} piatti ancora in cucina.` : ''}\nIl tavolo tornerà libero.`)) return;
      const ids = orderItems(o.id).filter(i => ['new', 'doing', 'ready'].includes(i.status)).map(i => i.id);
      if (ids.length) await db.from('alforte_items').update({status: 'served'}).in('id', ids);
      const {error} = await db.from('alforte_orders').update({status: 'closed', closed_at: new Date().toISOString()}).eq('id', o.id);
      if (error) return toast('Errore: ' + error.message);
      setDraft(o.table_id, []); removeRow(S.orders, o.id); S.items = S.items.filter(i => i.order_id !== o.id); toast('Tavolo ' + o.table_name + ' libero'); go('#/'); break;
    }
    case 'cat': S.cat = el.dataset.c; S.q = ''; const qi = $('#q'); if (qi) qi.value = ''; document.querySelectorAll('#catbar button').forEach(b => b.classList.toggle('on', b === el)); renderDishList(); window.scrollTo(0, 0); break;
    case 'avoid': { const v = el.dataset.a; S.avoid = S.avoid.includes(v) ? S.avoid.filter(x => x !== v) : [...S.avoid, v]; el.classList.toggle('on'); renderDishList(); break; }
    case 'dish': dishSheet(el.dataset.id, r.name === 'add' ? r.id : null); break;
    case 'drinkinfo': { const d = BY_ID[el.dataset.id]; sheetState = {type: 'drink'}; openSheet(`<div class="grab"></div><div class="body"><h2>${esc(d.name)}</h2><p class="muted">${esc(d.group)}${d.cellar ? ' · ' + esc(d.cellar) : ''}</p><p><b style="color:var(--accent);font-size:20px">${euro(d.price)}</b></p>${d.note ? `<p class="small muted">${esc(d.note)}</p>` : ''}<button class="btn sm ghost" data-act="soldoutdrink" data-id="${d.id}">${soldOut(d.id) ? '✅ Di nuovo disponibile' : '🚫 Segna esaurito'}</button></div>`); break; }
    case 'adddrink': {
      const d = BY_ID[el.dataset.id]; if (soldOut(d.id)) return toast('Esaurito');
      const dr = draft(r.id); const ex = dr.find(x => x.dish_id === d.id && !x.note && !(x.removed || []).length);
      if (ex) ex.qty++; else dr.push({dish_id: d.id, name: d.name, cat: 'bevande', kind: 'drink', qty: 1, price: d.price, removed: [], note: ''});
      setDraft(r.id, dr); toast('＋ ' + d.name, 1200); renderDishList(); renderCartBar(); break;
    }
    case 'toggleing': { const i = el.dataset.i; const st = sheetState; st.removed = st.removed.includes(i) ? st.removed.filter(x => x !== i) : [...st.removed, i]; drawDishSheet(); break; }
    case 'qnote': { const st = sheetState, n = el.dataset.n; st.note = st.note.includes(n) ? st.note.replace(n, '').replace(/^[,\s]+|[,\s]+$/g, '').replace(/,\s*,/g, ',') : (st.note ? st.note + ', ' : '') + n; drawDishSheet(); break; }
    case 'qty': { const st = sheetState; st.qty = Math.max(1, Math.min(30, st.qty + parseInt(el.dataset.d))); drawDishSheet(); break; }
    case 'adddish': {
      const st = sheetState, d = BY_ID[st.id];
      const dr = draft(st.tid); const note = st.note.trim();
      const ex = dr.find(x => x.dish_id === d.id && x.note === note && JSON.stringify(x.removed) === JSON.stringify(st.removed));
      if (ex) ex.qty += st.qty; else dr.push({dish_id: d.id, name: d.name, cat: d.cat, kind: 'food', qty: st.qty, price: d.price, removed: st.removed, note});
      setDraft(st.tid, dr); closeSheet(); toast(`＋ ${st.qty}× ${d.name}${st.removed.length ? ' (senza ' + st.removed.join(', ') + ')' : ''}`); renderDishList(); renderCartBar(); break;
    }
    case 'soldout': case 'soldoutdrink': case 'unsold': {
      const id = el.dataset.id || (sheetState && sheetState.id); const v = a === 'unsold' ? false : !soldOut(id);
      const row = {dish_id: id, sold_out: v, photo_url: (S.dish[id] && S.dish[id].photo_url) || null, updated_at: new Date().toISOString()};
      S.dish[id] = row; const {error} = await db.from('alforte_dish_state').upsert(row); if (error) toast('Errore');
      toast(v ? '🚫 Segnato esaurito per tutti' : '✅ Di nuovo disponibile');
      if (a === 'soldoutdrink') closeSheet(); else if (sheetState) drawDishSheet(); softRender(); break;
    }
    case 'closesheet': if (e.target === el || el.tagName === 'BUTTON') closeSheet(); break;
    case 'kf': S.kfilter = el.dataset.k; ls.set('kfilter', S.kfilter); render(); break;
    case 'sound': S.sound = !S.sound; audio(); if (S.sound) beep(); render(); break;
    case 'kstep': { const it = S.items.find(i => i.id === el.dataset.id); const nx = {new: 'doing', doing: 'ready', ready: 'doing'}[it.status]; setItemStatus(it.id, nx); break; }
    case 'kready': setItemStatus(S.items.filter(i => i.batch === el.dataset.b && i.status !== 'ready' && (S.kfilter === 'all' || i.kind === S.kfilter)).map(i => i.id), 'ready'); break;
    case 'kserved': setItemStatus(S.items.filter(i => i.batch === el.dataset.b && i.status === 'ready' && (S.kfilter === 'all' || i.kind === S.kfilter)).map(i => i.id), 'served'); break;
    case 'answer': { const q = S.quiz; q.answered = el.dataset.id; S.score.tot++; if (q.answered === q.id) S.score.ok++; ls.set('score', S.score); render(); break; }
    case 'nextq': newQuiz(); render(); break;
    case 'resetscore': S.score = {ok: 0, tot: 0}; ls.set('score', S.score); render(); break;
  }
});
document.addEventListener('input', e => { if (e.target.id === 'q') { S.q = e.target.value; renderDishList(); } });
document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id === 'nm') $('[data-act="setme"]').click(); });

window.addEventListener('online', () => { S.online = true; loadAll(); });
window.addEventListener('offline', () => { S.online = false; render(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { loadAll(); if (route().name === 'cucina') keepAwake(); } });
setInterval(() => { if (route().name === 'cucina') softRender(); }, 20000);
setInterval(() => { if (document.visibilityState === 'visible') loadAll(); }, 60000);

S.editing = !!route().edit;
render();
loadAll();
subscribe();
})();
