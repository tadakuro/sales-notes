/* My Sales Notes — POS revamp (dark, mobile-first, offline-first).
 * Static site, localStorage first, optional Cloudflare Worker + D1 sync.
 * Data model (synced): entries + notes + note_state (legacy compat) + products.
 * UI: single direct-save form; day sales grouped per note with lock buttons.
 */
const SITE_KEY_HASH = "__SITE_KEY_HASH__";
const SITE_ENFORCED = typeof SITE_KEY_HASH === 'string' && !SITE_KEY_HASH.startsWith('__');
const SYNC_URL = "__SYNC_URL__";
const SYNC_ON = typeof SYNC_URL === 'string' && SYNC_URL.startsWith('http');

let settings = { shop_name: 'My Sales Notes', currency: 'Rp' };
let sessionKey = sessionStorage.getItem('sn_key') || null;
let viewDate = null;
let viewShift = 'pagi';
let authShift = 'pagi';
let payMethod = 'cash';
let editPid = null;

const $ = id => document.getElementById(id);
const localDay = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const todayStr = () => localDay(new Date());
const isIDR = () => ['rp', 'rp.', 'idr', 'rupiah'].includes(String(settings.currency || 'Rp').trim().toLowerCase());
const money = n => isIDR() ? 'Rp ' + Number(n || 0).toLocaleString('id-ID', { maximumFractionDigits: 0 })
  : (settings.currency || 'Rp') + ' ' + Number(n || 0).toFixed(2);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const nowIso = () => new Date().toISOString();

/* ---------- storage ---------- */
const LS_E = 'sn_entries', LS_N = 'sn_notes', LS_S = 'sn_settings', LS_P = 'sn_pin';
const LS_D = 'sn_dirty', LS_DN = 'sn_dirty_notes', LS_DS = 'sn_dirty_states';
const LS_ST = 'sn_states', LS_LP = 'sn_last_pull', LS_MG = 'sn_migrated';
const LS_PD = 'sn_products', LS_DP = 'sn_dirty_products';
const LS_DPX = 'sn_deleted_products';
const LS_SU = 'sn_settings_updated', LS_DSET = 'sn_dirty_settings';
const LS_CART = 'sn_cart';
const QRIS_FEE_RATE = 0.007; // 0.70% fee on QRIS charges
const LS_SH = 'sn_last_shift', SS_SH = 'sn_shift';
const loadEntries = () => { try { return JSON.parse(localStorage.getItem(LS_E)) || []; } catch (e) { return []; } };
const saveEntries = l => localStorage.setItem(LS_E, JSON.stringify(l));
const loadNotes = () => { try { return JSON.parse(localStorage.getItem(LS_N)) || []; } catch (e) { return []; } };
const saveNotes = l => localStorage.setItem(LS_N, JSON.stringify(l));
const loadProducts = () => { try { return JSON.parse(localStorage.getItem(LS_PD)) || []; } catch (e) { return []; } };
const saveProducts = l => localStorage.setItem(LS_PD, JSON.stringify(l));
const loadStates = () => { try { return JSON.parse(localStorage.getItem(LS_ST)) || {}; } catch (e) { return {}; } };

/* draft purchase (the clerk's cart), kept in localStorage so a reload
 * or a phone call doesn't lose a half-rung sale */
function loadCart() {
  try {
    const c = JSON.parse(localStorage.getItem(LS_CART));
    if (!Array.isArray(c)) return [];
    return c
      .map(l => ({ item: String((l && l.item) || ''), price: Number(l && l.price) || 0, qty: Math.floor(Number(l && l.qty) || 0) }))
      .filter(l => l.item && l.qty > 0 && l.price >= 0);
  } catch (e) { return []; }
}
function saveCart() { try { localStorage.setItem(LS_CART, JSON.stringify(cart)); } catch (e) {} }
let cart = loadCart();

function markDirty(id) { try { const d = JSON.parse(localStorage.getItem(LS_D) || '[]'); if (!d.includes(id)) { d.push(id); localStorage.setItem(LS_D, JSON.stringify(d)); } } catch (e) {} }
function markDirtyNote(id) { try { const d = JSON.parse(localStorage.getItem(LS_DN) || '[]'); if (!d.includes(id)) { d.push(id); localStorage.setItem(LS_DN, JSON.stringify(d)); } } catch (e) {} }
function markDirtyState(id) { try { const d = JSON.parse(localStorage.getItem(LS_DS) || '[]'); if (!d.includes(id)) { d.push(id); localStorage.setItem(LS_DS, JSON.stringify(d)); } } catch (e) {} }
function markDirtyProduct(id) { try { const d = JSON.parse(localStorage.getItem(LS_DP) || '[]'); if (!d.includes(id)) { d.push(id); localStorage.setItem(LS_DP, JSON.stringify(d)); } } catch (e) {} }
function queuePermanentProductDeletes(ids, products = loadProducts()) {
  const deleted = new Set(JSON.parse(localStorage.getItem(LS_DPX) || '[]'));
  const productById = new Map(products.map(p => [p.id, p]));
  const blockedNames = new Set(JSON.parse(localStorage.getItem('sn_deleted_product_names') || '[]'));
  ids.forEach(id => {
    const product = productById.get(id);
    const name = String(product && product.name || '').trim().toLowerCase();
    if (name) blockedNames.add(name);
    deleted.add(id);
  });
  localStorage.setItem(LS_DPX, JSON.stringify([...deleted]));
  localStorage.setItem('sn_deleted_product_names', JSON.stringify([...blockedNames]));
}
function removeProductsLocally(ids) {
  const removed = new Set(ids);
  saveProducts(loadProducts().filter(p => !removed.has(p.id)));
  const dirty = new Set(JSON.parse(localStorage.getItem(LS_DP) || '[]'));
  removed.forEach(id => dirty.delete(id));
  localStorage.setItem(LS_DP, JSON.stringify([...dirty]));
}


function migrate() {
  const entries = loadEntries();
  let notes = loadNotes();
  let touchedE = false;
  entries.forEach(e => {
    if (!e.updated_at) { e.updated_at = e.created_at || nowIso(); touchedE = true; }
    if (e.deleted === undefined) { e.deleted = 0; touchedE = true; }
    if (e.purchase_id === undefined) { e.purchase_id = ''; touchedE = true; }
    if (e.pay === undefined) { e.pay = 0; touchedE = true; }
    if (e.change === undefined) { e.change = 0; touchedE = true; }
    if (!e.note_id) touchedE = true;
  });
  let touchedN = false;
  notes.forEach(n => {
    if (!n.updated_at) { n.updated_at = n.created_at || nowIso(); touchedN = true; }
    if (n.deleted === undefined) { n.deleted = 0; touchedN = true; }
    if (!n.shift) {
      // Backfill: infer shift from title, else default to pagi.
      // Old single-note days become Pagi so they keep syncing untouched.
      // Also maps the short-lived '1'/'2' values from the 2-shift build.
      const t = String(n.title || '').toLowerCase();
      if (t.includes('lembur') || t.includes('malam') || t.includes('shift 3') || t.includes('shift3')) n.shift = 'lembur';
      else if (t.includes('siang') || t.includes('shift 2') || t.includes('shift2') || t.includes('kasir 2')) n.shift = 'siang';
      else n.shift = 'pagi';
      touchedN = true;
    } else {
      const before = n.shift;
      n.shift = normShift(n.shift);
      if (n.shift !== before) touchedN = true;
    }
  });
  const orphans = entries.filter(e => !e.note_id);
  if (orphans.length) {
    const byDate = {};
    orphans.forEach(e => { (byDate[e.date] = byDate[e.date] || []).push(e); });
    Object.keys(byDate).forEach(date => {
      let note = notes.find(n => !n.deleted && n.date === date);
      if (!note) { note = { id: uid(), date, title: 'Pagi', shift: 'pagi', created_at: nowIso(), updated_at: nowIso(), deleted: 0 }; notes.push(note); touchedN = true; }
      else if (!note.shift) { note.shift = 'pagi'; touchedN = true; }
      byDate[date].forEach(e => { e.note_id = note.id; });
    });
    touchedE = true;
  }
  if (touchedE) saveEntries(entries);
  if (touchedN) saveNotes(notes);
  if (!localStorage.getItem(LS_PD)) saveProducts([]);
  if (!localStorage.getItem(LS_DP)) localStorage.setItem(LS_DP, '[]');
  if (!localStorage.getItem(LS_DPX)) localStorage.setItem(LS_DPX, '[]');
  if (!localStorage.getItem(LS_ST)) localStorage.setItem(LS_ST, '{}');
  // One-time: push existing local shop settings so other devices adopt them.
  if (localStorage.getItem(LS_S) && !localStorage.getItem(LS_SU)) {
    localStorage.setItem(LS_SU, nowIso());
    try { localStorage.setItem(LS_DSET, '1'); } catch (e) {}
  }
  seedProductsFromEntries();
  if (!localStorage.getItem(LS_MG)) {
    localStorage.setItem(LS_D, JSON.stringify(entries.map(e => e.id)));
    localStorage.setItem(LS_DN, JSON.stringify(notes.map(n => n.id)));
    localStorage.setItem(LS_DP, JSON.stringify(loadProducts().map(p => p.id)));
    localStorage.setItem(LS_DS, JSON.stringify(Object.keys(loadStates())));
    localStorage.setItem(LS_MG, '1');
  }
}

/* auto-fill quick products from item names already in sales entries
 * (so old notes' items appear as tappable products; runs on load + after sync) */
function seedProductsFromEntries() {
  try {
    const entries = loadEntries().filter(e => !e.deleted && e.item && String(e.item).trim());
    if (!entries.length) return;
    const prods = loadProducts();
    const permanentNames = new Set(JSON.parse(localStorage.getItem('sn_deleted_product_names') || '[]'));
    // Keep soft-delete tombstones and permanent deletes from reappearing from sales history.
    const known = new Set([
      ...prods.map(p => String(p.name).toLowerCase()),
      ...permanentNames,
    ]);
    const lastPrice = {};
    entries.forEach(e => { lastPrice[String(e.item).trim()] = Number(e.price) || 0; });
    let added = 0;
    Object.keys(lastPrice).sort((a, b) => a.localeCompare(b)).forEach(name => {
      if (known.has(name.toLowerCase())) return;
      const now = nowIso(), id = uid();
      prods.push({ id, name, price: lastPrice[name], created_at: now, updated_at: now, deleted: 0 });
      markDirtyProduct(id);
      added++;
    });
    if (added) { saveProducts(prods); syncSoon(); }
  } catch (e) {}
}

/* writable note for new sales: one open note per date+shift,
 * so a day holds three notes (Pagi / Siang / Lembur). Old notes keep syncing. */
const SHIFT_ORDER = { pagi: 0, siang: 1, lembur: 2 };
function normShift(s) {
  const t = String(s ?? 'pagi').trim().toLowerCase();
  if (t === 'siang' || t === '2' || t === 'shift 2' || t === 'shift2') return 'siang';
  if (t === 'lembur' || t === '3' || t === 'shift 3' || t === 'shift3' || t === 'malam') return 'lembur';
  return 'pagi';
}
function shiftLabel(s) { const sh = normShift(s); return sh === 'siang' ? 'Siang' : sh === 'lembur' ? 'Lembur' : 'Pagi'; }
function shiftBadge(s) { const sh = normShift(s); return sh === 'siang' ? '🌤️ Siang' : sh === 'lembur' ? '🌙 Lembur' : '☀️ Pagi'; }
function writableNote(date, shift) {
  const sh = normShift(shift ?? viewShift);
  const day = loadNotes().filter(x => !x.deleted && x.date === date && normShift(x.shift) === sh)
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  const open = day.find(x => !isClosed(x.id));
  if (open) {
    // Heal old title ("Kasir") to shift title without breaking sync (bump updated_at).
    if (open.title !== shiftLabel(sh)) {
      const all = loadNotes();
      const i = all.findIndex(x => x.id === open.id);
      if (i >= 0) { all[i] = { ...all[i], title: shiftLabel(sh), shift: sh, updated_at: nowIso() }; saveNotes(all); markDirtyNote(open.id); open.title = shiftLabel(sh); }
    }
    return open;
  }
  const now = nowIso();
  const n = { id: uid(), date, title: shiftLabel(sh), shift: sh, created_at: now, updated_at: now, deleted: 0 };
  const all = loadNotes(); all.push(n); saveNotes(all); markDirtyNote(n.id);
  return n;
}
function isClosed(id) { const st = loadStates()[id]; return !!(st && st.closed === 1); }
function closeNote(id) {
  const n = loadNotes().find(x => x.id === id && !x.deleted);
  if (!n) return;
  if (isClosed(id)) { toast('Sudah dikunci', 'info'); return; }
  const list = loadEntries().filter(e => !e.deleted && e.note_id === id);
  if (!list.length) { toast('Belum ada penjualan di catatan ini', 'err'); return; }
  const s = summarize(list);
  if (!confirm(`Kunci "${n.title}" (${n.date})?\nTotal ${money(s.total)} · ${s.count} penjualan.\nLaporan otomatis dikirim ke Telegram.`)) return;
  const now = nowIso();
  const states = loadStates();
  states[id] = { date: n.date, closed: 1, total: s.total, cash_total: s.cash_total,
    qris_total: s.qris_total, count: s.count, closed_at: now, updated_at: now };
  localStorage.setItem(LS_ST, JSON.stringify(states));
  markDirtyState(id);
  renderSell(); renderStats(); syncSoon();
  toast('Catatan dikunci 🔒 ' + money(s.total), 'ok');
  // Auto-send the locked shift's report to Telegram (best-effort, lock already saved).
  try {
    const sh = normShift(n.shift);
    postShiftReport(n.date, sh).then(ok => {
      toast(ok ? 'Laporan ' + shiftLabel(sh) + ' terkirim otomatis ✈️' : 'Kunci tersimpan, laporan gagal terkirim', ok ? 'ok' : 'err');
    });
  } catch (e) {}
}
function reopenNote(id) {
  const states = loadStates();
  if (!states[id]) return;
  if (!confirm('Buka lagi catatan ini?')) return;
  states[id] = { ...states[id], closed: 0, updated_at: nowIso() };
  localStorage.setItem(LS_ST, JSON.stringify(states));
  markDirtyState(id);
  renderSell(); renderStats(); syncSoon();
  toast('Catatan dibuka lagi', 'ok');
}

function toast(msg, type = 'info', ms = 2400) {
  const el = document.createElement('div');
  el.className = 'toast ' + type; el.textContent = msg;
  $('toasts').appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = '.3s'; setTimeout(() => el.remove(), 320); }, ms);
}
function tickClock() {
  const d = new Date();
  $('clock').textContent = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  $('todayLabel').textContent = d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
}
setInterval(tickClock, 10000); tickClock();

/* ---------- tabs ---------- */
document.querySelectorAll('.bottomnav .tab[data-tab]').forEach(b => b.addEventListener('click', () => {
  document.querySelectorAll('.bottomnav .tab').forEach(x => x.classList.remove('active'));
  b.classList.add('active');
  document.querySelectorAll('.tabpage').forEach(s => s.classList.add('hidden'));
  $('tab-' + b.dataset.tab).classList.remove('hidden');
  if (b.dataset.tab === 'sell') renderSell();
  if (b.dataset.tab === 'stats') renderStats();
  if (b.dataset.tab === 'history') loadHistory();
  if (b.dataset.tab === 'products') renderProducts();
  window.scrollTo({ top: 0 });
}));

/* ---------- auth gate ---------- */
async function hashPin(pin) {
  try {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('sn::' + pin));
    return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
  } catch (e) {
    let h = 5381; const s = 'sn::' + pin;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return 'dj:' + h.toString(16);
  }
}
function authErr(m) { const e = $('authErr'); if (!m) { e.classList.add('hidden'); e.textContent = ''; return; } e.textContent = m; e.classList.remove('hidden'); }
function showAuth() { $('authScreen').classList.remove('hidden'); }
function hideAuth() { $('authScreen').classList.add('hidden'); authErr(null); }
function checkGate() {
  const saved = loadSettings();
  $('shopTitle').textContent = saved.shop_name;
  $('authShopName').textContent = saved.shop_name;
  setAuthShift(loadStoredShift());
  if (SITE_ENFORCED) {
    $('authSetupPane').classList.add('hidden'); $('authLoginPane').classList.remove('hidden');
    $('authHint').textContent = 'Toko ini dikunci — masukkan kunci situs.';
    if (sessionStorage.getItem('sn_unlocked') === '1') { hideAuth(); afterLogin(); return; }
    showAuth(); return;
  }
  if (!localStorage.getItem(LS_P)) {
    $('authSetupPane').classList.remove('hidden'); $('authLoginPane').classList.add('hidden');
    $('authHint').textContent = 'Baru pertama kali? Buat satu kunci privat.';
  } else if (sessionStorage.getItem('sn_unlocked') === '1') { hideAuth(); afterLogin(); return; }
  else { $('authSetupPane').classList.add('hidden'); $('authLoginPane').classList.remove('hidden'); }
  showAuth();
}
async function doSetup() {
  if (SITE_ENFORCED) { authErr('Kunci diatur di repo secret.'); return; }
  const a = $('setupKey').value.trim(), b = $('setupKey2').value.trim();
  if (a.length < 4) { authErr('Min. 4 karakter.'); return; }
  if (a !== b) { authErr('Tidak sama.'); return; }
  localStorage.setItem(LS_P, await hashPin(a));
  sessionKey = a; sessionStorage.setItem('sn_key', a); sessionStorage.setItem('sn_unlocked', '1');
  $('setupKey').value = ''; $('setupKey2').value = '';
  setShift(authShift);
  hideAuth(); afterLogin(); toast('Kunci dibuat ✓', 'ok');
}
async function doLogin() {
  const k = $('loginKey').value.trim();
  if (!k) { authErr('Isi kunci.'); return; }
  const want = SITE_ENFORCED ? SITE_KEY_HASH : localStorage.getItem(LS_P);
  if ((await hashPin(k)) !== want) { authErr('Kunci salah.'); return; }
  $('loginKey').value = '';
  sessionKey = k; sessionStorage.setItem('sn_key', k); sessionStorage.setItem('sn_unlocked', '1');
  setShift(authShift);
  hideAuth(); afterLogin(); toast('Terbuka ✓ ' + shiftBadge(viewShift), 'ok');
}
function doLogout() {
  sessionStorage.removeItem('sn_unlocked'); sessionStorage.removeItem('sn_key');
  sessionKey = null;
  showAuth(); checkGate();
}
/* show/hide the key while typing (phones mistype long keys) */
function bindShowPassword(btnId, inputIds) {
  const btn = $(btnId);
  if (!btn) return;
  btn.addEventListener('click', () => {
    const show = btn.dataset.on !== '1';
    btn.dataset.on = show ? '1' : '0';
    btn.textContent = show ? '🙈 Sembunyikan kunci' : '👁 Tampilkan kunci';
    inputIds.forEach(id => { const el = $(id); if (el) el.type = show ? 'text' : 'password'; });
  });
}
/* live validation for "Buat kunci": min 4, both fields equal */
function refreshSetupState() {
  const a = $('setupKey'), b = $('setupKey2'), btn = $('btnSetup'), hint = $('setupHint');
  if (!a || !b || !btn) return;
  const v = a.value.trim(), v2 = b.value.trim();
  btn.disabled = !(v.length >= 4 && v === v2);
  if (hint) {
    hint.textContent = !v ? 'Kunci ini mengunci catatan di perangkat ini.'
      : v.length < 4 ? 'Minimal 4 karakter (' + v.length + '/4).'
      : !v2 ? 'Ulangi kunci yang sama di bawah.'
      : v !== v2 ? 'Ulangan kunci belum sama.'
      : 'Siap dibuat ✓';
  }
}
function afterLogin() {
  loadSettings(); refreshTitles(); migrate();
  viewDate = todayStr();
  viewShift = loadStoredShift();
  $('viewDate').value = viewDate;
  $('histMonth').value = todayStr().slice(0, 7);
  $('statMonth').value = todayStr().slice(0, 7);
  setShift(viewShift);
  renderAll(); syncNow();
}

/* ---------- settings ---------- */
function loadSettings() { try { Object.assign(settings, JSON.parse(localStorage.getItem(LS_S)) || {}); } catch (e) {} return settings; }
function refreshTitles() {
  $('shopTitle').textContent = settings.shop_name || 'My Sales Notes';
  $('authShopName').textContent = settings.shop_name || 'My Sales Notes';
  document.title = (settings.shop_name || 'My Sales Notes') + ' — Kasir';
  $('sShop').value = settings.shop_name || ''; $('sCur').value = settings.currency || 'Rp';
}
function saveSettings() {
  settings.shop_name = $('sShop').value.trim() || 'My Sales Notes';
  settings.currency = $('sCur').value.trim() || 'Rp';
  localStorage.setItem(LS_S, JSON.stringify(settings));
  localStorage.setItem(LS_SU, nowIso());
  try { localStorage.setItem(LS_DSET, '1'); } catch (e) {}
  refreshTitles(); renderAll(); syncSoon(); toast('Tersimpan ✓ — dikirim ke semua perangkat', 'ok');
}
async function changeKey() {
  if (SITE_ENFORCED) { toast('Kunci situs diatur di GitHub secret.', 'err'); return; }
  const o = $('kOld').value, n = $('kNew').value.trim();
  if (!o || n.length < 4) { toast('Kunci lama + baru (min 4) wajib', 'err'); return; }
  if ((await hashPin(o)) !== localStorage.getItem(LS_P)) { toast('Kunci lama salah', 'err'); return; }
  localStorage.setItem(LS_P, await hashPin(n));
  $('kOld').value = ''; $('kNew').value = ''; toast('Kunci diganti ✓', 'ok');
}

/* ---------- shared ---------- */
function summarize(list) {
  const s = { total: 0, count: list.length, cash_total: 0, cash_count: 0, qris_total: 0, qris_count: 0 };
  list.forEach(e => {
    s.total += Number(e.subtotal) || 0;
    // Normalise payment so "QRIS"/"QRIS " count as QRIS, not cash. Otherwise
    // cash + qris can lose or double-count money.
    const pay = String(e.payment == null ? 'cash' : e.payment).trim().toLowerCase();
    if (pay === 'qris') { s.qris_total += Number(e.subtotal) || 0; s.qris_count++; }
    else { s.cash_total += Number(e.subtotal) || 0; s.cash_count++; }
  });
  s.total = Math.round(s.total * 100) / 100;
  s.cash_total = Math.round(s.cash_total * 100) / 100;
  s.qris_total = Math.round(s.qris_total * 100) / 100;
  return s;
}
const dayEntries = date => loadEntries().filter(e => !e.deleted && e.date === date);
function setPay(p) {
  payMethod = p === 'qris' ? 'qris' : 'cash';
  $('payCash').className = p === 'cash' ? 'active-cash' : '';
  $('payQris').className = p === 'qris' ? 'active-qris' : '';
  updateChange();
}
function setAuthShift(s) {
  authShift = normShift(s);
  try { localStorage.setItem(LS_SH, authShift); } catch (e) {}
  if ($('authShiftPagi')) $('authShiftPagi').className = authShift === 'pagi' ? 'active-shift' : '';
  if ($('authShiftSiang')) $('authShiftSiang').className = authShift === 'siang' ? 'active-shift' : '';
  if ($('authShiftLembur')) $('authShiftLembur').className = authShift === 'lembur' ? 'active-shift' : '';
}
function loadStoredShift() {
  try {
    const ss = sessionStorage.getItem(SS_SH);
    if (ss) return normShift(ss);
    const ls = localStorage.getItem(LS_SH);
    if (ls) return normShift(ls);
  } catch (e) {}
  return 'pagi';
}
function setShift(s) {
  viewShift = normShift(s);
  authShift = viewShift;
  try {
    sessionStorage.setItem(SS_SH, viewShift);
    localStorage.setItem(LS_SH, viewShift);
  } catch (e) {}
  setAuthShift(viewShift);
  if ($('activeShiftLabel')) $('activeShiftLabel').textContent = shiftBadge(viewShift);
  try { if (viewDate) renderSell(); } catch (e) {}
}

/* ---------- SELL ---------- */
function safe(fn) { try { fn(); } catch (e) { try { console.warn(e); } catch (_) {} } }
function renderAll() { safe(renderSell); safe(renderProducts); safe(renderStats); safe(loadHistory); safe(loadHeader); }
function loadHeader() {
  const t = summarize(dayEntries(todayStr()));
  $('stToday').textContent = money(t.total);
}
let quickSellQuery = '';
const QUICK_LIMIT = 8;
/* how often each item was sold (by qty), used to pick the quickest products */
function productUsage() {
  const freq = {};
  try {
    loadEntries().filter(e => !e.deleted && e.item).forEach(e => {
      const k = String(e.item).trim().toLowerCase();
      if (!k) return;
      freq[k] = (freq[k] || 0) + (Number(e.qty) || 1);
    });
  } catch (e) {}
  return freq;
}
function renderQuickSell() {
  if (!$('quickSellList') || !$('quickSellEmpty')) return;
  const all = loadProducts().filter(p => !p.deleted);
  const q = (quickSellQuery || '').toLowerCase().trim();
  const freq = productUsage();
  const byUse = (a, b) => {
    const fa = freq[String(a.name).toLowerCase()] || 0;
    const fb = freq[String(b.name).toLowerCase()] || 0;
    return fb - fa || a.name.localeCompare(b.name);
  };
  const listEl = $('quickSellList');
  const emptyEl = $('quickSellEmpty');
  listEl.innerHTML = '';
  const hasAny = all.length > 0;
  emptyEl.classList.toggle('hidden', hasAny);
  if (!hasAny) return;
  /* efficient: no search -> only the most-used products (not the whole catalog);
   * typing a query searches the full catalog. */
  const prods = q
    ? all.filter(p => String(p.name).toLowerCase().includes(q)).sort(byUse)
    : all.slice().sort(byUse).slice(0, QUICK_LIMIT);
  if (prods.length === 0) {
    const note = document.createElement('div');
    note.className = 'muted small';
    note.style.padding = '8px 4px';
    note.textContent = 'Tidak ada produk cocok dengan pencarian';
    listEl.appendChild(note);
    return;
  }
  prods.forEach(p => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'qchip';
    b.textContent = p.name;
    b.title = money(p.price);
    b.addEventListener('click', () => addProductToCart(p.name, p.price));
    listEl.appendChild(b);
  });
  if (!q && all.length > prods.length) {
    const hint = document.createElement('div');
    hint.className = 'muted small';
    hint.style.flexBasis = '100%';
    hint.style.padding = '6px 4px';
    hint.textContent = '+' + (all.length - prods.length) + ' produk lain — ketik untuk cari';
    listEl.appendChild(hint);
  }
}

function renderSell() {
  renderQuickSell();
  const list = dayEntries(viewDate || todayStr());
  const s = summarize(list);
  $('totalLabel').textContent = 'Total · ' + (viewDate || todayStr());
  $('salesDate').textContent = '· ' + (viewDate || todayStr());
  $('dayTotal').textContent = money(s.total);
  $('cashTotal').textContent = money(s.cash_total); $('cashCount').textContent = s.cash_count;
  $('qrisTotal').textContent = money(s.qris_total); $('qrisCount').textContent = s.qris_count;
  $('dayCount').textContent = s.count;
  // Per-shift breakdown (Pagi / Siang / Lembur) for the viewed day.
  try {
    const byId = {};
    loadNotes().forEach(n => { byId[n.id] = n; });
    const sums = { pagi: { t: 0, c: 0 }, siang: { t: 0, c: 0 }, lembur: { t: 0, c: 0 } };
    list.forEach(e => {
      const n = byId[e.note_id];
      const sh = normShift(n ? n.shift : 'pagi');
      sums[sh].t += e.subtotal; sums[sh].c++;
    });
    const el = $('shiftTotals');
    if (el) el.textContent = `☀️ Pagi: ${money(sums.pagi.t)} (${sums.pagi.c}) · 🌤️ Siang: ${money(sums.siang.t)} (${sums.siang.c}) · 🌙 Lembur: ${money(sums.lembur.t)} (${sums.lembur.c})`;
  } catch (e) {}
  try {
    const hint = $('shareHint');
    if (hint) {
      const se = shiftEntries(viewDate || todayStr(), viewShift);
      const ss = summarize(se);
      hint.textContent = shiftBadge(viewShift) + ' · ' + (viewDate || todayStr()) + ' · ' + money(ss.total) + ' (' + ss.count + ' sales) — yang dibagikan hanya shift ini.';
    }
  } catch (e) {}
  try {
    const al = $('activeShiftLabel');
    if (al) al.textContent = shiftBadge(viewShift);
  } catch (e) {}
  renderReceipts(); renderCart(); renderPurchases(); loadHeader();
}
/* tapping a product drops it straight into the cart (qty 1, merges repeats) */
function addProductToCart(name, price, qty = 1) {
  const item = String(name || '').trim();
  const p = Math.round((Number(price) || 0) * 100) / 100;
  if (!item || !isFinite(p) || p < 0) { toast('Produk tidak valid', 'err'); return; }
  const n = Math.max(1, Math.floor(Number(qty) || 1));
  const existing = cart.find(l => normItem(l.item) === normItem(item) && l.price === p);
  if (existing) existing.qty += n; else cart.push({ item, price: p, qty: n });
  saveCart(); renderCart();
  toast(item + ' → keranjang', 'ok', 1200);
}
function updSub() {
  const q = Number($('fQty').value || 0), pr = Number($('fPrice').value || 0);
  $('fSub').textContent = money(q * pr);
}
function normItem(name) { return String(name ?? '').trim().toLowerCase(); }
/* ---------- one purchase = one cart = one receipt ---------- */
const lineSub = l => Math.round(Number(l.qty) * Number(l.price) * 100) / 100;
const cartTotal = () => Math.round(cart.reduce((s, l) => s + lineSub(l), 0) * 100) / 100;
const cartQty = () => cart.reduce((n, l) => n + Number(l.qty), 0);

function renderCart() {
  const listEl = $('cartList');
  if (!listEl) return;
  listEl.innerHTML = '';
  const empty = $('cartEmpty');
  if (empty) empty.classList.toggle('hidden', cart.length > 0);
  const shiftEl = $('cartShiftLabel');
  if (shiftEl) shiftEl.textContent = shiftBadge(viewShift);
  cart.forEach((l, i) => {
    const row = document.createElement('div');
    row.className = 'cart-row';
    row.innerHTML = `<div class="cart-info"><b>${esc(l.item)}</b><small>${esc(money(l.price))}</small></div>
      <div class="cart-qty"><button type="button" class="btn small ghost" data-act="dec" aria-label="kurangi">−</button><span>${esc(l.qty)}</span><button type="button" class="btn small ghost" data-act="inc" aria-label="tambah">＋</button></div>
      <div class="cart-sub">${esc(money(lineSub(l)))}</div>
      <button type="button" class="btn small ghost cart-del" data-act="del" aria-label="hapus">✕</button>`;
    row.querySelector('[data-act="dec"]').addEventListener('click', () => changeQty(i, -1));
    row.querySelector('[data-act="inc"]').addEventListener('click', () => changeQty(i, 1));
    row.querySelector('[data-act="del"]').addEventListener('click', () => removeLine(i));
    listEl.appendChild(row);
  });
  const sub = $('cartSub'); if (sub) sub.textContent = money(cartTotal());
  const cnt = $('cartCount'); if (cnt) cnt.textContent = String(cartQty());
  updateChange();
}
function changeQty(i, delta) {
  const l = cart[i];
  if (!l) return;
  l.qty = Math.max(1, Number(l.qty) + delta);
  saveCart(); renderCart();
}
function removeLine(i) { cart.splice(i, 1); saveCart(); renderCart(); }
function clearCart(ask = true) {
  if (!cart.length) return;
  if (ask && !confirm('Kosongkan keranjang?')) return;
  cart = []; saveCart();
  const fp = $('fPay'); if (fp) fp.value = '';
  renderCart();
}
/* cash tendered + change for the whole purchase */
function updateChange() {
  const total = cartTotal();
  const cash = payMethod === 'cash';
  const row = $('cashRow');
  if (row) row.classList.toggle('hidden', !cash);
  const field = $('fPay');
  const received = cash ? (Number(field && field.value) || 0) : total;
  const change = Math.round((received - total) * 100) / 100;
  const el = $('cartChange');
  if (el) {
    el.textContent = money(cash ? change : 0);
    el.style.color = cash && change < 0 ? '#f87171' : '';
  }
  const btn = $('btnCheckout');
  if (btn) btn.disabled = !cart.length || (cash && received < total);
}
function addFromForm() {
  const item = $('fItem').value.trim();
  const qty = Math.floor(Number($('fQty').value || 0));
  const raw = String($('fPrice').value).trim();
  const price = Number(raw);
  if (!item) { toast('Nama barang wajib', 'err'); $('fItem').focus(); return; }
  if (!(qty > 0)) { toast('Qty harus > 0', 'err'); $('fQty').focus(); return; }
  if (raw === '' || !isFinite(price) || price < 0) { toast('Harga wajib (0 boleh)', 'err'); $('fPrice').focus(); return; }
  addProductToCart(item, price, qty);
  $('fItem').value = ''; $('fQty').value = 1; $('fPrice').value = '';
  updSub();
  setTimeout(() => $('fItem').focus(), 50);
}
function checkout() {
  if (!cart.length) { toast('Keranjang kosong', 'err'); return; }
  if (!viewDate) viewDate = todayStr();
  const total = cartTotal();
  const cash = payMethod === 'cash';
  const received = cash ? Math.round((Number($('fPay').value) || 0) * 100) / 100 : total;
  if (cash && received < total) { toast('Uang diterima kurang', 'err'); $('fPay').focus(); return; }
  const changeAmt = cash ? Math.round((received - total) * 100) / 100 : 0;
  const note = writableNote(viewDate, viewShift);
  const now = nowIso();
  const pid = 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const all = loadEntries();
  cart.forEach(l => {
    const id = uid();
    all.push({
      id, note_id: note.id, purchase_id: pid, date: viewDate,
      item: l.item, qty: l.qty, price: l.price, subtotal: lineSub(l),
      payment: payMethod, note: '', pay: received, change: changeAmt, fee: cash ? 0 : Math.round(total * QRIS_FEE_RATE * 100) / 100,
      created_at: now, updated_at: now, deleted: 0,
    });
    markDirty(id);
  });
  saveEntries(all);
  const count = cart.length;
  cart = []; saveCart();
  const fp = $('fPay'); if (fp) fp.value = '';
  renderSell(); renderStats(); syncSoon();
  openReceipt(pid);
  toast(count + ' item dibayar ✓ ' + money(total), 'ok', 2600);
}
function findPurchase(pid) {
  const lines = loadEntries()
    .filter(e => e.purchase_id === pid && !e.deleted)
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  if (!lines.length) return null;
  const first = lines[0];
  const s = summarize(lines);
  const note = loadNotes().find(n => n.id === first.note_id);
  const cashLines = lines.filter(l => l.payment === 'cash');
  const qrisLines = lines.filter(l => l.payment === 'qris');
  const cashTotal = Math.round(cashLines.reduce((s, l) => s + (Number(l.subtotal) || 0), 0) * 100) / 100;
  const qrisTotal = Math.round(qrisLines.reduce((s, l) => s + (Number(l.subtotal) || 0), 0) * 100) / 100;
  const qrisFeeTotal = Math.round(qrisLines.reduce((s, l) => s + (Number(l.fee) || 0), 0) * 100) / 100;
  return {
    id: pid, lines, date: first.date, at: first.created_at,
    shift: normShift(note ? note.shift : 'pagi'),
    payment: first.payment === 'qris' ? 'qris' : 'cash',
    pay: Number(first.pay) || 0, change: Number(first.change) || 0,
    total: s.total, count: lines.length,
    cashTotal, qrisTotal, qrisFeeTotal,
  };
}
function purchasesForDay(date) {
  const ids = new Set();
  loadEntries().forEach(e => { if (!e.deleted && e.date === date && e.purchase_id) ids.add(e.purchase_id); });
  return [...ids].map(findPurchase).filter(Boolean)
    .sort((a, b) => String(b.at).localeCompare(String(a.at)));
}
function receiptNo(pid) { return String(pid).replace(/^p/, '').slice(-6).toUpperCase(); }
function timeOf(iso) {
  try { return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }
  catch (e) { return ''; }
}
function renderPurchases() {
  const box = $('purchaseList');
  if (!box) return;
  const rows = purchasesForDay(viewDate || todayStr());
  box.innerHTML = '';
  const empty = $('purchasesEmpty');
  if (empty) empty.classList.toggle('hidden', rows.length > 0);
  const lab = $('purchasesLabel');
  if (lab) lab.textContent = rows.length ? rows.length + ' pembelian' : '';
  rows.forEach(p => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'purchase-row';
    b.innerHTML = `<span class="p-no">#${esc(receiptNo(p.id))}</span>
      <span class="p-meta">${esc(timeOf(p.at))} · ${esc(shiftLabel(p.shift))} · ${p.count} item · <span class="paybadge ${p.payment}">${p.payment === 'qris' ? 'QRIS' : 'Cash'}</span></span>
      <b>${esc(money(p.total))}</b>`;
    b.addEventListener('click', () => openReceipt(p.id));
    box.appendChild(b);
  });
}
function openReceipt(pid) {
  const p = findPurchase(pid);
  if (!p) { toast('Pembelian tidak ditemukan', 'err'); return; }
  openModal('🧾 Struk #' + receiptNo(p.id));
  const shop = settings.shop_name || 'My Sales Notes';
  const body = $('modalBody');
  body.innerHTML = `<div class="receipt">
      <div class="r-shop">${esc(shop)}</div>
      <div class="r-sub">${esc(p.date)} · ${esc(timeOf(p.at))} · ${esc(shiftLabel(p.shift))}</div>
      <table class="r-tbl"><thead><tr><th>Barang</th><th>Qty</th><th>Harga</th><th>Subtotal</th></tr></thead>
        <tbody>${p.lines.map(l => `<tr><td>${esc(l.item)}</td><td>${esc(l.qty)}</td><td>${esc(money(l.price))}</td><td>${esc(money(l.subtotal))}</td></tr>`).join('')}</tbody></table>
      <div class="trow grand"><span>Total</span><b>${esc(money(p.total))}</b></div>
      <div class="trow"><span>💵 Cash</span><b>${esc(money(p.cashTotal || 0))}</b></div>
      <div class="trow"><span>📱 QRIS</span><b>${esc(money(p.qrisTotal || 0))}</b></div>
      ${p.qrisFeeTotal > 0 ? `<div class="trow"><span>Fee 0.70%</span><b>${esc(money(p.qrisFeeTotal))}</b></div>
      <div class="trow grand"><span>Total + fee</span><b>${esc(money(p.total + p.qrisFeeTotal))}</b></div>` : ``}
      ${p.payment === 'qris' ? '' : `<div class="trow"><span>Kembalian</span><b>${esc(money(p.change))}</b></div>`}
      <div class="muted small">${p.count} item · tersimpan otomatis</div>
    </div>`;
  const foot = $('modalFoot');
  foot.classList.remove('hidden');
  foot.innerHTML = `<button id="btnCopyReceipt" class="btn primary">📋 Salin struk</button><button id="btnCloseReceipt" class="btn ghost">Tutup</button>`;
  $('btnCopyReceipt').addEventListener('click', () => copyReceipt(p));
  $('btnCloseReceipt').addEventListener('click', closeModal);
}
function receiptText(p) {
  const shop = settings.shop_name || 'My Sales Notes';
  const lines = [
    '*' + shop.toUpperCase() + '*',
    'Struk #' + receiptNo(p.id),
    p.date + ' ' + timeOf(p.at) + ' · ' + shiftLabel(p.shift),
    '---------------------------',
  ];
  p.lines.forEach(l => lines.push(l.item + ' — ' + l.qty + ' x ' + money(l.price) + ' = ' + money(l.subtotal)));
  lines.push('---------------------------');
  lines.push('Total     : ' + money(p.total));
  lines.push('Cash      : ' + money(p.cashTotal || 0));
  lines.push('QRIS      : ' + money(p.qrisTotal || 0));
  if (p.qrisFeeTotal > 0) {
    lines.push('Fee 0.70% : ' + money(p.qrisFeeTotal));
    lines.push('Total + fee: ' + money(p.total + p.qrisFeeTotal));
  }
  if (p.payment !== 'qris') lines.push('Kembalian : ' + money(p.change));
  return lines.join('\n');
}
async function copyReceipt(p) {
  try { await navigator.clipboard.writeText(receiptText(p)); toast('Struk disalin ✓', 'ok'); }
  catch (e) { toast('Gagal menyalin', 'err'); }
}
function renderDayList(list) {
  const box = $('entries'); box.innerHTML = '';
  $('entriesEmpty').classList.toggle('hidden', list.length > 0);
  const byId = {};
  loadNotes().forEach(n => { byId[n.id] = n; });
  const groups = {};
  list.forEach(e => { const k = e.note_id || ''; (groups[k] = groups[k] || []).push(e); });
  Object.keys(groups)
    .sort((a, b) => {
      const na = byId[a], nb = byId[b];
      const sa = na ? normShift(na.shift) : 'pagi', sb = nb ? normShift(nb.shift) : 'pagi';
      if (sa !== sb) return (SHIFT_ORDER[sa] ?? 0) - (SHIFT_ORDER[sb] ?? 0);
      return String(na ? na.created_at : '').localeCompare(String(nb ? nb.created_at : ''));
    })
    .forEach(nid => {
      const n = byId[nid];
      const items = groups[nid].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
      const s = summarize(items);
      const sec = document.createElement('div');
      sec.className = 'note-sec';
      const locked = nid && isClosed(nid);
      const badge = n ? shiftBadge(n.shift) : '☀️ Pagi';
      const head = document.createElement('div');
      head.className = 'note-sec-head';
      head.innerHTML = `<b>${locked ? '🔒' : '📝'} ${esc(n ? n.title : 'Catatan')} · ${badge}</b><span>${items.length} item · ${esc(money(s.total))}</span>`;
      if (nid && n) {
        const lb = document.createElement('button');
        lb.className = 'btn small ghost';
        lb.textContent = locked ? 'Buka' : '🔒 Kunci';
        lb.addEventListener('click', () => { locked ? reopenNote(nid) : closeNote(nid); });
        head.appendChild(lb);
      }
      sec.appendChild(head);
      items.forEach(e => {
        const d = document.createElement('div');
        d.className = 'entry';
        d.innerHTML = `<div><div class="ename">${esc(e.item)}</div>
          <div class="emeta">${e.qty} × ${esc(money(e.price))} · <span class="paybadge ${e.payment}">${e.payment === 'qris' ? 'QRIS' : 'Cash'}</span></div></div>
          <div class="esub">${esc(money(e.subtotal))}</div>
          ${locked ? '' : '<div class="eactions"><button class="btn small ghost">Hapus</button></div>'}`;
        if (!locked) d.querySelector('button').addEventListener('click', () => delEntry(e.id));
        sec.appendChild(d);
      });
      box.appendChild(sec);
    });
}
/* Penjualan: tampilkan struk di daftar penjualan.
   - Data lama (tanpa purchase_id) digabung menjadi SATU struk per hari.
   - Data baru (dengan purchase_id) setiap struk punya data sendiri:
     id struk, item, qty, harga, subtotal, total. Disimpan ke DB sebagai struk. */
function receiptsForDay(date) {
  const all = loadEntries().filter(e => !e.deleted && e.date === date);
  const notes = {}; loadNotes().forEach(n => { notes[n.id] = n; });
  const groups = [];

  // Struk baru: grouped per purchase_id
  const byPid = {};
  const withPid = all.filter(e => e.purchase_id);
  withPid.forEach(e => { (byPid[e.purchase_id] = byPid[e.purchase_id] || []).push(e); });
  Object.values(byPid).forEach(lines => {
    const first = lines[0];
    const n = notes[first.note_id] || {};
    groups.push({
      id: first.purchase_id,
      type: 'receipt',
      lines: lines,
      date: first.date,
      at: String(first.created_at || first.updated_at || ''),
      shift: normShift(n.shift || 'pagi'),
      payment: first.payment === 'qris' ? 'qris' : 'cash',
      total: Math.round(lines.reduce((s, l) => s + (Number(l.subtotal) || 0), 0) * 100) / 100,
      count: lines.length,
      feeTotal: Math.round(lines.reduce((s, l) => s + (Number(l.fee) || 0), 0) * 100) / 100,
    });
  });

  // Data lama (tanpa purchase_id): SATU struk untuk semua entri legacy hari itu
  const withoutPid = all.filter(e => !e.purchase_id);
  if (withoutPid.length) {
    const first = withoutPid[0];
    const n = notes[first.note_id] || {};
    groups.push({
      id: 'legacy_' + date,
      type: 'legacy',
      lines: withoutPid,
      date: first.date,
      at: String(first.created_at || first.updated_at || ''),
      shift: normShift(n.shift || 'pagi'),
      payment: withoutPid.some(l => l.payment === 'qris') ? 'qris' : 'cash',
      total: Math.round(withoutPid.reduce((s, l) => s + (Number(l.subtotal) || 0), 0) * 100) / 100,
      count: withoutPid.length,
      feeTotal: Math.round(withoutPid.reduce((s, l) => s + (Number(l.fee) || 0), 0) * 100) / 100,
    });
  }

  return groups.sort((a, b) => String(b.at).localeCompare(String(a.at)));
}
function renderReceipts() {
  const box = $('entries'); if (!box) return;
  const rows = receiptsForDay(viewDate || todayStr());
  box.innerHTML = '';
  const empty = $('entriesEmpty');
  if (empty) empty.classList.toggle('hidden', rows.length > 0);
  rows.forEach(p => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'purchase-row';
    const meta = `${esc(timeOf(p.at))} · ${esc(shiftLabel(p.shift))} · ${p.count} item · <span class="paybadge ${p.payment}">${p.payment === 'qris' ? 'QRIS' : 'Cash'}</span>`;
    if (p.type === 'legacy') {
      b.innerHTML = `<span class="p-no">#${esc(String(p.id).replace('legacy_', ''))}</span>
        <span class="p-meta">${meta}</span>
        <b>${esc(money(p.total))}</b>
        <button type="button" class="btn-delete-struk" title="Hapus struk data lama">🗑</button>`;
      b.addEventListener('click', () => openLegacyReceipt(p));
      b.querySelector('.btn-delete-struk').addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (!confirm(`Hapus struk data lama #${esc(String(p.id).replace('legacy_', ''))}?\nSemua ${p.count} item akan dihapus.`)) return;
        const all = loadEntries();
        const kept = all.filter(x => !(x.date === p.date && !x.purchase_id && !x.deleted));
        kept.forEach(x => markDirty(x.id));
        saveEntries(kept);
        renderSell(); renderStats(); syncSoon();
        toast('Struk data lama dihapus · ' + (all.length - kept.length) + ' item', 'ok');
      });
    } else {
      b.innerHTML = `<span class="p-no">#${esc(receiptNo(p.id))}</span>
        <span class="p-meta">${meta}</span>
        <b>${esc(money(p.total))}</b>
        <button type="button" class="btn-delete-struk" title="Hapus struk dan semua itemnya">🗑</button>`;
      b.addEventListener('click', () => openReceipt(p.id));
      b.querySelector('.btn-delete-struk').addEventListener('click', (ev) => {
        ev.stopPropagation();
        deletePurchase(p.id);
      });
    }
    box.appendChild(b);
  });
}
/* Buka detail struk data lama (tanpa purchase_id) dalam modal. */
function openLegacyReceipt(p) {
  openModal('🧾 Struk Data Lama #' + esc(String(p.id).replace('legacy_', '')));
  const shop = settings.shop_name || 'My Sales Notes';
  const body = $('modalBody');
  body.innerHTML = `<div class="receipt">
      <div class="r-shop">${esc(shop)}</div>
      <div class="r-sub">${esc(p.date)} · ${esc(timeOf(p.at))} · ${esc(shiftLabel(p.shift))}</div>
      <table class="r-tbl"><thead><tr><th>Barang</th><th>Qty</th><th>Harga</th><th>Subtotal</th></tr></thead>
        <tbody>${p.lines.map(l => `<tr><td>${esc(l.item)}</td><td>${esc(l.qty)}</td><td>${esc(money(l.price))}</td><td>${esc(money(l.subtotal))}</td></tr>`).join('')}</tbody></table>
      <div class="trow grand"><span>Total</span><b>${esc(money(p.total))}</b></div>
      ${p.payment === 'qris' ? `<div class="trow"><span>Fee 0.70%</span><b>${esc(money(p.feeTotal || 0))}</b></div>
      <div class="trow grand"><span>Total + fee</span><b>${esc(money(p.total + (p.feeTotal || 0)))}</b></div>` : `<div class="trow"><span>Tunai</span><b>${esc(money(p.pay))}</b></div>`}
      ${p.payment === 'qris' ? '' : `<div class="trow"><span>Kembalian</span><b>${esc(money(p.change))}</b></div>`}
      <div class="muted small">${p.count} item · data lama (gabung dalam satu struk)</div>
    </div>`;
  const foot = $('modalFoot');
  foot.classList.remove('hidden');
  foot.innerHTML = `<button id="btnCloseReceipt" class="btn ghost">Tutup</button>`;
  $('btnCloseReceipt').addEventListener('click', closeModal);
}
function delEntry(id) {
  if (!confirm('Hapus penjualan ini?')) return;
  const all = loadEntries();
  const i = all.findIndex(e => e.id === id);
  if (i < 0) return;
  if (all[i].note_id && isClosed(all[i].note_id)) { toast('Catatan dikunci 🔒 — buka dulu untuk menghapus', 'err'); return; }
  all[i] = { ...all[i], deleted: 1, updated_at: nowIso() };
  saveEntries(all); markDirty(id);
  renderSell(); renderStats(); syncSoon(); toast('Dihapus', 'ok');
}

/* ---------- PRODUCTS ---------- */
let bulkMode = false;
const selectedPids = new Set();
function renderProducts() {
  if (!$('productList')) return;
  const list = loadProducts().filter(p => !p.deleted).sort((a, b) => a.name.localeCompare(b.name));
  const box = $('productList'); box.innerHTML = '';
  $('productEmpty').classList.toggle('hidden', list.length > 0);
  [...selectedPids].forEach(id => { if (!list.some(p => p.id === id)) selectedPids.delete(id); });
  list.forEach(p => {
    const d = document.createElement('div');
    const selected = selectedPids.has(p.id);
    d.className = 'pcard' + (bulkMode ? ' selecting' : '') + (selected ? ' selected' : '');
    if (bulkMode) {
      const cb = document.createElement('input');
      cb.type = 'checkbox'; cb.className = 'pcheck'; cb.checked = selected;
      d.appendChild(cb);
    }
    const info = document.createElement('div');
    info.className = 'pinfo';
    info.innerHTML = `<b>${esc(p.name)}</b><small>${esc(money(p.price))}</small>`;
    d.appendChild(info);
    if (bulkMode) {
      d.addEventListener('click', () => toggleSelectProduct(p.id));
    } else {
      const act = document.createElement('div');
      act.className = 'pact';
      act.innerHTML = `<button class="btn small">＋</button><button class="btn small ghost">✏️</button><button class="btn small ghost">🗑</button>`;
      const [bAdd, bEdit, bDel] = act.querySelectorAll('button');
      bAdd.addEventListener('click', () => {
        addProductToCart(p.name, p.price);
        document.querySelector('.bottomnav .tab[data-tab=sell]').click();
      });
      bEdit.addEventListener('click', () => {
        editPid = p.id; $('editPid').value = p.id;
        $('pName').value = p.name; $('pPrice').value = p.price;
        $('btnSaveProduct').textContent = '💾 Update';
        $('btnCancelProduct').classList.remove('hidden');
        $('pName').focus();
      });
      bDel.addEventListener('click', () => delProduct(p.id));
      d.appendChild(act);
    }
    box.appendChild(d);
  });
  updateBulkBar();
}
function setBulkMode(on) {
  bulkMode = on === undefined ? !bulkMode : !!on;
  if (!bulkMode) selectedPids.clear();
  const bar = $('bulkBar'); if (bar) bar.classList.toggle('hidden', !bulkMode);
  const btn = $('btnBulkMode');
  if (btn) btn.textContent = bulkMode ? '✅ Selesai' : '✅ Pilih banyak';
  renderProducts();
}
function toggleSelectProduct(id) {
  if (selectedPids.has(id)) selectedPids.delete(id); else selectedPids.add(id);
  renderProducts();
}
function updateBulkBar() {
  const n = selectedPids.size;
  const total = loadProducts().filter(p => !p.deleted).length;
  const all = $('bulkAll');
  if (all) { all.checked = n > 0 && n === total; all.indeterminate = n > 0 && n < total; }
  const del = $('btnBulkDelete');
  if (del) { del.disabled = n === 0; del.textContent = '🗑 Hapus (' + n + ')'; }
}
function bulkToggleAll(checked) {
  const list = loadProducts().filter(p => !p.deleted);
  selectedPids.clear();
  if (checked) list.forEach(p => selectedPids.add(p.id));
  renderProducts();
}
function bulkDelete() {
  if (!selectedPids.size) return;
  const n = selectedPids.size;
  if (!confirm(`Permanently delete ${n} product(s) from the database? This cannot be undone.`)) return;
  const ids = [...selectedPids];
  const productsBeforeDelete = loadProducts();
  queuePermanentProductDeletes(ids, productsBeforeDelete);
  removeProductsLocally(ids);
  selectedPids.clear();
  renderProducts(); renderQuickSell(); syncSoon();
  toast(n + ' product(s) deleted from this device; waiting for database sync.', 'ok');
}

/* ---------- duplicate-name cleanup ---------- */
let dupSelected = new Set();
function productDuplicateGroups() {
  const map = {};
  loadProducts().filter(p => !p.deleted).forEach(p => {
    const k = String(p.name || '').trim().toLowerCase();
    (map[k] = map[k] || []).push(p);
  });
  return Object.keys(map).map(k => map[k]).filter(g => g.length > 1)
    .sort((a, b) => b.length - a.length || String(a[0].name).localeCompare(String(b[0].name)));
}
function openModal(title) {
  const m = $('modal'); if (!m) return;
  $('modalTitle').textContent = title;
  $('modalBody').innerHTML = '';
  $('modalFoot').innerHTML = '';
  $('modalFoot').classList.add('hidden');
  m.classList.remove('hidden');
}
function closeModal() { const m = $('modal'); if (m) m.classList.add('hidden'); }
function openDuplicates() {
  dupSelected = new Set();
  openModal('🧬 Produk nama ganda');
  const body = $('modalBody');
  const groups = productDuplicateGroups();
  if (!groups.length) {
    body.innerHTML = '<p class="muted small" style="padding:6px 2px">Tidak ada produk dengan nama kembar 👍</p>';
    return;
  }
  const note = document.createElement('p');
  note.className = 'muted small';
  note.textContent = 'Nama yang sama digabung. Centang produk yang mau dihapus, lalu tekan Hapus terpilih.';
  body.appendChild(note);
  groups.forEach(g => {
    const sec = document.createElement('div');
    sec.className = 'dup-group';
    const head = document.createElement('div');
    head.className = 'dup-head';
    head.innerHTML = `<b>${esc(g[0].name)}</b> <span class="muted small">×${g.length}</span>`;
    sec.appendChild(head);
    g.forEach(p => {
      const row = document.createElement('label');
      row.className = 'dup-row';
      row.innerHTML = `<input type="checkbox" data-pid="${esc(p.id)}">
        <span class="dup-name">${esc(p.name)}</span>
        <span class="dup-price">${esc(money(p.price))}</span>
        <span class="muted small">${esc(String(p.created_at || '').slice(0, 10))}</span>`;
      const cb = row.querySelector('input');
      cb.checked = dupSelected.has(p.id);
      cb.addEventListener('change', () => { cb.checked ? dupSelected.add(p.id) : dupSelected.delete(p.id); updateDupFoot(); });
      sec.appendChild(row);
    });
    body.appendChild(sec);
  });
  const foot = $('modalFoot');
  foot.classList.remove('hidden');
  foot.innerHTML = `<button id="btnDupDelete" class="btn small primary" disabled>🗑 Hapus terpilih (0)</button>`;
  $('btnDupDelete').addEventListener('click', deleteDupSelected);
}
function updateDupFoot() {
  const b = $('btnDupDelete');
  if (b) { b.disabled = dupSelected.size === 0; b.textContent = '🗑 Hapus terpilih (' + dupSelected.size + ')'; }
}
function deleteDupSelected() {
  if (!dupSelected.size) return;
  const n = dupSelected.size;
  if (!confirm(`Permanently delete ${n} product(s) from the database? This cannot be undone.`)) return;
  const ids = [...dupSelected];
  const productsBeforeDelete = loadProducts();
  queuePermanentProductDeletes(ids, productsBeforeDelete);
  removeProductsLocally(ids);
  dupSelected.clear();
  closeModal();
  renderProducts(); renderQuickSell(); syncSoon();
  toast(n + ' product(s) deleted from this device; waiting for database sync.', 'ok');
}
function saveProduct() {
  const name = $('pName').value.trim().slice(0, 100);
  const price = Number($('pPrice').value);
  if (!name) { toast('Nama produk wajib', 'err'); return; }
  if (!isFinite(price) || price < 0) { toast('Harga wajib', 'err'); return; }
  const list = loadProducts();
  const now = nowIso();
  if (editPid) {
    const i = list.findIndex(p => p.id === editPid);
    if (i >= 0) { list[i] = { ...list[i], name, price, updated_at: now, deleted: 0 }; markDirtyProduct(editPid); }
    toast('Produk diupdate ✓', 'ok');
  } else {
    const id = uid();
    list.push({ id, name, price, created_at: now, updated_at: now, deleted: 0 });
    markDirtyProduct(id);
    toast(name + ' ditambah ✓', 'ok');
  }
  saveProducts(list); cancelProductForm(); renderProducts(); syncSoon();
}
function cancelProductForm() {
  editPid = null; $('editPid').value = '';
  $('pName').value = ''; $('pPrice').value = '';
  $('btnSaveProduct').textContent = '💾 Simpan';
  $('btnCancelProduct').classList.add('hidden');
}
function delProduct(id) {
  const p = loadProducts().find(x => x.id === id && !x.deleted);
  if (!p) return;
  if (!confirm(`Permanently delete "${p.name}" from the database? This cannot be undone.`)) return;
  const productsBeforeDelete = loadProducts();
  queuePermanentProductDeletes([id], productsBeforeDelete);
  removeProductsLocally([id]);
  renderProducts(); renderQuickSell(); syncSoon();
  toast('Product deleted from this device; waiting for database sync.', 'ok');
}

/* ---------- STATS ---------- */
function renderStats() {
  if (!$('statMonth')) return;
  const m = $('statMonth').value || todayStr().slice(0, 7);
  $('statsLabel').textContent = 'Periode ' + m;
  const all = loadEntries().filter(e => !e.deleted);
  const t = summarize(all.filter(e => e.date === todayStr()));
  const mo = all.filter(e => e.date.slice(0, 7) === m);
  const ms = summarize(mo);
  const days = new Set(mo.map(e => e.date)).size;
  // Average per day. Default = days with sales. Set statAvgMode.checked (or
  // window.__STAT_AVG_CALENDAR__) to divide by every calendar day in the month.
  const divisor = ($('statAvgMode') && $('statAvgMode').checked) || window.__STAT_AVG_CALENDAR__
    ? new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0).getDate()
    : days;
  $('statToday').textContent = money(t.total);
  $('statMonthTotal').textContent = money(ms.total);
  $('statAvg').textContent = money(divisor ? ms.total / divisor : 0);
  $('statCash').textContent = money(ms.cash_total);
  $('statQris').textContent = money(ms.qris_total);
  $('statCount').textContent = ms.count + ' trx';
  const tot = ms.cash_total + ms.qris_total;
  const cp = tot ? Math.round(ms.cash_total / tot * 100) : 0;
  $('splitCashBar').style.width = cp + '%'; $('splitQrisBar').style.width = (100 - cp) + '%';
  $('splitLabel').textContent = tot
    ? `Cash ${cp}% · QRIS ${100 - cp}%`
    : 'Belum ada penjualan di periode ini';
  // last 7 days: bars = earnings (Rp), line = sales count (trx)
  const labels = [], vals = [], counts = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(); d.setDate(d.getDate() - i);
    const ds = localDay(d);
    const dayList = all.filter(e => e.date === ds);
    labels.push(`${ds.slice(5)}`); // MM-DD so month rollover is unambiguous
    vals.push(dayList.reduce((a, e) => a + (Number(e.subtotal) || 0), 0));
    counts.push(dayList.length);
  }
  drawBars($('chartWeek'), vals, labels, counts, () => msTotal());
  // best sellers
  const byItem = {};
  mo.forEach(e => {
    const key = String(e.item == null ? '' : e.item).trim().toLowerCase();
    if (!key) return;
    if (!byItem[key]) byItem[key] = { qty: 0, total: 0, label: String(e.item) };
    byItem[key].qty += Number(e.qty) || 0;
    byItem[key].total += Number(e.subtotal) || 0;
  });
  const top = Object.entries(byItem).sort((a, b) => b[1].total - a[1].total).slice(0, 5);
  const bl = $('bestList'); bl.innerHTML = top.length ? '' : '<p class="muted small">Belum ada data bulan ini.</p>';
  top.forEach(([k, v]) => {
    const r = document.createElement('div');
    r.className = 'best-row';
    r.innerHTML = `<span>${esc(v.label)} <small class="muted">×${v.qty}</small></span><b>${esc(money(Math.round(v.total * 100) / 100))}</b>`;
    bl.appendChild(r);
  });
}
function msTotal() {
  const m = ($('statMonth') && $('statMonth').value) || todayStr().slice(0, 7);
  return summarize(loadEntries().filter(e => !e.deleted && e.date.slice(0, 7) === m)).total;
}

function drawBars(cv, vals, labels, counts, monthTotal) {
  if (!cv) return;
  const dpr = window.devicePixelRatio || 1;
  const W = cv.clientWidth || 320, H = 150;
  cv.width = W * dpr; cv.height = H * dpr;
  const ctx = cv.getContext('2d'); ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, W, H);
  const nums = vals.map(v => Number(v) || 0);
  const max = Math.max(...nums, 0);
  const maxC = Math.max(...(counts || []), 0);
  const n = nums.length, bw = (W - 16) / n;
  const plotH = H - 46;
  const pts = [];
  nums.forEach((v, i) => {
    // Zero sales draws no bar (just a baseline tick) instead of a 4px fake bar.
    const h = v > 0 ? Math.max(4, (v / max) * plotH) : 0;
    const x = 8 + i * bw + bw * 0.2, w = bw * 0.6, y = H - 22 - h;
    const g = ctx.createLinearGradient(0, y, 0, y + h);
    g.addColorStop(0, '#34d399'); g.addColorStop(1, '#0ea5e9');
    ctx.fillStyle = i === n - 1 ? g : '#24314f';
    if (h > 0) {
      if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(x, y, w, h, 5); ctx.fill(); }
      else ctx.fillRect(x, y, w, h);
    } else {
      ctx.strokeStyle = '#3b4460'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, H - 22); ctx.lineTo(x + w, H - 22); ctx.stroke();
    }
    ctx.fillStyle = '#8b96b3'; ctx.font = '10px Inter,system-ui'; ctx.textAlign = 'center';
    ctx.fillText(labels[i], x + w / 2, H - 8);
    // sales count dot position (scaled to same plot height)
    const c = (counts && counts[i]) || 0;
    const cy = H - 22 - (c > 0 && maxC > 0 ? (c / maxC) * plotH : 0);
    pts.push([x + w / 2, cy, c, v]);
  });
  if (counts) {
    ctx.strokeStyle = '#fbbf24'; ctx.lineWidth = 2;
    ctx.beginPath();
    pts.forEach(([x, y], i) => { i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    ctx.stroke();
    pts.forEach(([x, y, c]) => {
      ctx.fillStyle = '#fbbf24';
      ctx.beginPath(); ctx.arc(x, y, 3.5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#fde68a'; ctx.font = 'bold 9px Inter,system-ui'; ctx.textAlign = 'center';
      ctx.fillText(String(c), x, y - 7);
    });
  }
  if (typeof monthTotal === 'function') {
    ctx.fillStyle = '#64708c'; ctx.font = '10px Inter,system-ui'; ctx.textAlign = 'right';
    ctx.fillText('bulan: ' + money(monthTotal()), W - 6, 12);
  }
}

/* ---------- history ---------- */
function openDay(date) {
  viewDate = date;
  $('viewDate').value = date;
  safe(renderSell);
  const t = document.querySelector('.bottomnav .tab[data-tab="sell"]');
  if (t) t.click();
  else { document.querySelectorAll('.tabpage').forEach(s => s.classList.add('hidden')); $('tab-sell').classList.remove('hidden'); }
  window.scrollTo({ top: 0 });
}
function loadHistory() {
  if (!$('histMonth')) return;
  const m = $('histMonth').value || todayStr().slice(0, 7);
  const inMonth = loadEntries().filter(e => !e.deleted && e.date.slice(0, 7) === m);
  const byDay = {};
  inMonth.forEach(e => { (byDay[e.date] = byDay[e.date] || []).push(e); });
  const days = Object.keys(byDay).sort().reverse().map(d => ({ date: d, ...summarize(byDay[d]) }));
  const mt = summarize(inMonth);
  $('histTotal').textContent = money(mt.total);
  $('histCount').textContent = days.length + ' hari · ' + mt.count + ' trx';
  $('histAvg').textContent = money(days.length ? mt.total / days.length : 0);
  const tb = $('histTable').querySelector('tbody'); tb.innerHTML = '';
  if (!days.length) { tb.innerHTML = '<tr><td colspan="3" class="muted center">Belum ada penjualan.</td></tr>'; return; }
  days.forEach(d => {
    const tr = document.createElement('tr');
    tr.className = 'day-row';
    tr.innerHTML = `<td><b>${esc(d.date)}</b></td><td>${d.count}</td><td><b>${esc(money(d.total))}</b> <span class="link">›</span></td>`;
    tr.addEventListener('click', () => openDay(d.date));
    tb.appendChild(tr);
  });
}

/* ---------- backup ---------- */
/* ---------- share per-shift report (WA text + Excel CSV) ---------- */
function shiftEntries(date, shift) {
  const sh = normShift(shift ?? viewShift);
  const byId = {};
  loadNotes().forEach(n => { byId[n.id] = n; });
  return loadEntries()
    .filter(e => !e.deleted && e.date === date)
    .filter(e => normShift(byId[e.note_id] ? byId[e.note_id].shift : 'pagi') === sh)
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
}
function buildShiftReport(date, shift) {
  const sh = normShift(shift ?? viewShift);
  const list = shiftEntries(date, sh);
  const s = summarize(list);
  const shop = settings.shop_name || 'My Sales Notes';
  let dateId = date;
  try {
    const [y, m, d] = date.split('-').map(Number);
    dateId = new Date(y, m - 1, d).toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  } catch (e) {}
  const bar = '━━━━━━━━━━━━━━━';
  const avg = s.count ? Math.round(s.total / s.count) : 0;
  const lines = [];
  lines.push('*LAPORAN PENJUALAN — ' + shop.toUpperCase() + '*');
  lines.push(bar);
  lines.push('Tanggal : ' + dateId);
  lines.push('Shift   : ' + shiftLabel(sh));
  lines.push(bar);
  lines.push('*Total Pendapatan : ' + money(s.total) + '*');
  lines.push('Total Transaksi  : ' + s.count + ' transaksi');
  lines.push('Rata-rata/transaksi : ' + money(avg));
  lines.push('');
  lines.push('Tunai : ' + money(s.cash_total) + ' (' + s.cash_count + ' trx)');
  lines.push('QRIS  : ' + money(s.qris_total) + ' (' + s.qris_count + ' trx)');
  lines.push(bar);
  if (!list.length) lines.push('Belum ada transaksi pada shift ini.');
  else {
    lines.push('*Rincian Transaksi*');
    list.forEach((e, i) => {
      const pay = e.payment === 'qris' ? 'QRIS' : 'Tunai';
      lines.push((i + 1) + '. ' + e.item + ' — ' + e.qty + ' x ' + money(e.price) + ' = *' + money(e.subtotal) + '* (' + pay + ')');
    });
  }
  lines.push(bar);
  lines.push('Disusun otomatis oleh ' + shop);
  return { list, summary: s, text: lines.join('\n') };
}
function shiftExcelContent(date, shift) {
  // HTML-table .xls: Excel opens it with title, colored header, borders,
  // and real numbers (Qty/Harga/Subtotal) so SUM() works.
  const sh = normShift(shift ?? viewShift);
  const { list, summary } = buildShiftReport(date, sh);
  const shop = settings.shop_name || 'My Sales Notes';
  let dateId = date;
  try {
    const [y, m, d] = date.split('-').map(Number);
    dateId = new Date(y, m - 1, d).toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  } catch (e) {}
  const avg = summary.count ? Math.round(summary.total / summary.count) : 0;
  const num = 'mso-number-format:"#,##0";';
  const th = 'background:#1F4E5F;color:#FFFFFF;font-weight:bold;text-align:center;';
  const td = 'border:.5pt solid #B0B0B0;';
  const right = td + 'text-align:right;' + num;
  const center = td + 'text-align:center;';
  let h = '<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel">';
  h += '<head><meta charset="UTF-8"></head><body><table border="1" cellpadding="4" cellspacing="0">';
  h += '<tr><td colspan="6" style="font-size:16pt;font-weight:bold;">LAPORAN PENJUALAN — ' + esc(shop.toUpperCase()) + '</td></tr>';
  h += '<tr><td colspan="6">Tanggal: ' + esc(dateId) + ' &nbsp;|&nbsp; Shift: ' + esc(shiftLabel(sh)) + '</td></tr>';
  h += '<tr><td colspan="6"></td></tr>';
  h += '<tr><td style="' + th + '">No</td><td style="' + th + '">Item</td><td style="' + th + '">Qty</td>'
    + '<td style="' + th + '">Harga (Rp)</td><td style="' + th + '">Subtotal (Rp)</td><td style="' + th + '">Pembayaran</td></tr>';
  list.forEach((e, i) => {
    const pay = e.payment === 'qris' ? 'QRIS' : 'Tunai';
    h += '<tr><td style="' + center + '">' + (i + 1) + '</td>'
      + '<td style="' + td + '">' + esc(e.item) + '</td>'
      + '<td style="' + center + '">' + e.qty + '</td>'
      + '<td style="' + right + '">' + e.price + '</td>'
      + '<td style="' + right + '">' + e.subtotal + '</td>'
      + '<td style="' + center + '">' + pay + '</td></tr>';
  });
  h += '<tr><td colspan="6"></td></tr>';
  const sumRow = (label, val, extra) =>
    '<tr><td colspan="4" style="' + td + 'font-weight:bold;">' + label + '</td>'
    + '<td style="' + right + 'font-weight:bold;">' + val + '</td>'
    + '<td style="' + td + '">' + extra + '</td></tr>';
  h += sumRow('Total Pendapatan', summary.total, summary.count + ' transaksi');
  h += sumRow('Tunai', summary.cash_total, summary.cash_count + ' trx');
  h += sumRow('QRIS', summary.qris_total, summary.qris_count + ' trx');
  h += sumRow('Rata-rata / transaksi', avg, '');
  h += '<tr><td colspan="6">Disusun otomatis oleh ' + esc(shop) + '</td></tr>';
  h += '</table></body></html>';
  return h;
}
function shiftFileName(date, shift, ext) {
  return 'sales-' + date + '-' + normShift(shift ?? viewShift) + '.' + ext;
}
function downloadShiftExcel() {
  const date = viewDate || todayStr();
  const { list } = buildShiftReport(date, viewShift);
  if (!list.length) { toast('Shift ini masih kosong', 'err'); return; }
  const blob = new Blob([shiftExcelContent(date, viewShift)], { type: 'application/vnd.ms-excel;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = shiftFileName(date, viewShift, 'xls');
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast('Excel shift ' + shiftLabel(viewShift) + ' diunduh ✓', 'ok');
}
async function copyShiftReport() {
  const date = viewDate || todayStr();
  const { list, text } = buildShiftReport(date, viewShift);
  if (!list.length) { toast('Shift ini masih kosong', 'err'); return; }
  try { await navigator.clipboard.writeText(text); toast('Teks laporan disalin ✓', 'ok'); }
  catch (e) { toast('Gagal menyalin', 'err'); }
}
async function postShiftReport(date, shift) {
  // Sends via Worker proxy (bot token stays server-side). Returns true on success.
  if (!SYNC_ON) return false;
  if (!sessionKey || sessionStorage.getItem('sn_unlocked') !== '1') return false;
  if (!navigator.onLine) return false;
  const { text } = buildShiftReport(date, shift);
  try {
    const r = await fetch(SYNC_URL + '/api/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + sessionKey },
      body: JSON.stringify({ date, shift: normShift(shift), text }),
    });
    return r.ok;
  } catch (e) { return false; }
}
async function sendShiftTelegram() {
  const date = viewDate || todayStr();
  const { list } = buildShiftReport(date, viewShift);
  if (!list.length) { toast('Shift ini masih kosong', 'err'); return; }
  if (!SYNC_ON) { toast('Sync mati — Telegram butuh Worker', 'err'); return; }
  if (!sessionKey || sessionStorage.getItem('sn_unlocked') !== '1') { toast('Buka kunci dulu', 'err'); return; }
  toast('Mengirim ke Telegram…', 'info', 1500);
  const ok = await postShiftReport(date, viewShift);
  toast(ok ? 'Terkirim ke Telegram ✓ ' + shiftLabel(viewShift) : 'Gagal kirim — cek koneksi / bot', ok ? 'ok' : 'err');
}
async function shareShiftFile() {
  const date = viewDate || todayStr();
  const { list } = buildShiftReport(date, viewShift);
  if (!list.length) { toast('Shift ini masih kosong', 'err'); return; }
  const file = new File([shiftExcelContent(date, viewShift)], shiftFileName(date, viewShift, 'xls'), { type: 'application/vnd.ms-excel' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: 'Laporan ' + shiftLabel(viewShift) + ' ' + date }); return; }
    catch (e) { if (String(e && e.name) === 'AbortError') return; }
  }
  // Fallback: download the Excel file.
  downloadShiftExcel();
}
function exportDB() {
  const blob = new Blob([JSON.stringify({ entries: loadEntries(), notes: loadNotes(), states: loadStates(), products: loadProducts(), settings, exported_at: nowIso() }, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'sales-notes-' + todayStr() + '.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast('Backup diunduh', 'ok');
}
async function importDB() {
  const f = $('importFile').files[0];
  if (!f) { toast('Pilih file JSON dulu', 'err'); return; }
  let j;
  try { j = JSON.parse(await f.text()); } catch (e) { toast('JSON tidak valid', 'err'); return; }
  const incoming = j.entries || j.sales;
  if (!incoming) { toast('File backup salah', 'err'); return; }
  if (!confirm('OK = TIMPA semua data\nCancel = TAMBAH di atas')) return;
  const stamp = nowIso();
  const list = [];
  (Array.isArray(incoming) ? incoming : []).forEach(e => {
    const date = String(e.date || '').trim();
    const item = String(e.item || e.name || '').trim();
    const qty = Number(e.qty ?? 1), price = Number(e.price ?? 0);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !item || !(qty > 0) || !(price >= 0)) return;
    const payment = String(e.payment || 'cash').toLowerCase() === 'qris' ? 'qris' : 'cash';
    list.push({
      id: String(e.id || uid()), note_id: String(e.note_id || e.noteId || ''),
      purchase_id: String(e.purchase_id || ''), date, item, qty, price,
      subtotal: Math.round(qty * price * 100) / 100, payment, note: '',
      pay: Number.isFinite(Number(e.pay)) ? Number(e.pay) : 0,
      change: Number.isFinite(Number(e.change)) ? Number(e.change) : 0,
      created_at: e.created_at || stamp, updated_at: stamp, deleted: 0,
    });
  });
  saveEntries(list);
  if (j.settings && (j.settings.shop_name || j.settings.currency)) {
    if (j.settings.shop_name) settings.shop_name = String(j.settings.shop_name).slice(0, 60);
    if (j.settings.currency) settings.currency = String(j.settings.currency).slice(0, 10);
    localStorage.setItem(LS_S, JSON.stringify(settings));
    localStorage.setItem(LS_SU, nowIso());
    try { localStorage.setItem(LS_DSET, '1'); } catch (e) {}
  }
  if (Array.isArray(j.notes)) {
    const nn = j.notes.map(n => ({ ...n, shift: normShift(n.shift || 'pagi') }));
    saveNotes(nn);
  }
  if (j.states) localStorage.setItem(LS_ST, JSON.stringify(j.states));
  if (Array.isArray(j.products)) { saveProducts(j.products); localStorage.setItem(LS_DP, JSON.stringify(j.products.map(p => p.id))); }
  localStorage.removeItem(LS_MG); migrate();
  $('importFile').value = '';
  renderAll(); syncSoon(); toast('Import ' + list.length + ' sales ✓', 'ok');
}

/* ---------- cloud sync (offline-first, +products) ---------- */
let syncing = false, syncTimer = null;
const LS_OK = 'sn_last_ok';
function pendingCount() {
  try {
    return (JSON.parse(localStorage.getItem(LS_D) || '[]').length)
      + (JSON.parse(localStorage.getItem(LS_DN) || '[]').length)
      + (JSON.parse(localStorage.getItem(LS_DS) || '[]').length)
      + (JSON.parse(localStorage.getItem(LS_DP) || '[]').length)
      + (JSON.parse(localStorage.getItem(LS_DPX) || '[]').length)
      + (localStorage.getItem(LS_DSET) === '1' ? 1 : 0);
  } catch (e) { return 0; }
}
function lastOkLabel() {
  const t = localStorage.getItem(LS_OK);
  if (!t) return 'belum pernah';
  try {
    const d = new Date(t);
    return d.toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  } catch (e) { return t; }
}
function setSyncState(s) {
  const el = $('syncDot');
  if (!el) return;
  const map = { ok: ['✓ synced', '#34d399'], sync: ['… syncing', '#fbbf24'], offline: ['✕ offline', '#f87171'], off: ['– sync off', '#8b96b3'], key: ['! kunci salah', '#f87171'] };
  const [t, c] = map[s] || map.off;
  el.textContent = t; el.style.color = c;
  el.title = s === 'ok' ? ('terakhir sinkron ' + lastOkLabel())
    : s === 'offline' ? ('offline — tersimpan di HP ini, terkirim nanti · ' + pendingCount() + ' menunggu · terakhir ok ' + lastOkLabel())
    : t;
}
async function syncNow() {
  if (!SYNC_ON) { setSyncState('off'); return; }
  if (!sessionKey || sessionStorage.getItem('sn_unlocked') !== '1') return;
  if (syncing || !navigator.onLine) { if (!navigator.onLine) setSyncState('offline'); return; }
  syncing = true; setSyncState('sync');
  try {
    const dirtyIds = JSON.parse(localStorage.getItem(LS_D) || '[]');
    const dirtyNotes = JSON.parse(localStorage.getItem(LS_DN) || '[]');
    const dirtyStates = JSON.parse(localStorage.getItem(LS_DS) || '[]');
    const dirtyProds = JSON.parse(localStorage.getItem(LS_DP) || '[]');
    const dirtySettings = localStorage.getItem(LS_DSET) === '1';
    const pushedDeleteIds = JSON.parse(localStorage.getItem(LS_DPX) || '[]').slice(0, 200);
    if (dirtyIds.length || dirtyNotes.length || dirtyStates.length || dirtyProds.length || dirtySettings || pushedDeleteIds.length) {
      const changes = loadEntries().filter(e => dirtyIds.includes(e.id)).slice(0, 500);
      const noteChanges = loadNotes().filter(x => dirtyNotes.includes(x.id)).slice(0, 200);
      const states = loadStates();
      const stateChanges = dirtyStates.filter(d => states[d]).map(d => ({ id: d, ...states[d] })).slice(0, 200);
      const prodChanges = loadProducts().filter(p => dirtyProds.includes(p.id)).slice(0, 200);
      const settingsPayload = dirtySettings
        ? { value: JSON.stringify({ shop_name: settings.shop_name, currency: settings.currency }), updated_at: localStorage.getItem(LS_SU) || nowIso() }
        : undefined;
      const r = await fetch(SYNC_URL + '/api/push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + sessionKey },
        body: JSON.stringify({ changes, notes: noteChanges, states: stateChanges, products: prodChanges, delete_products: pushedDeleteIds, settings: settingsPayload }),
      });
      if (r.status === 401) { setSyncState('key'); syncing = false; return; }
      if (!r.ok) throw new Error('push ' + r.status);
      const pushResult = await r.json();
      localStorage.setItem(LS_D, JSON.stringify(dirtyIds.filter(id => !changes.some(e => e.id === id))));
      localStorage.setItem(LS_DN, JSON.stringify(dirtyNotes.filter(id => !noteChanges.some(x => x.id === id))));
      localStorage.setItem(LS_DS, JSON.stringify(dirtyStates.filter(d => !stateChanges.some(s => s.id === d))));
      localStorage.setItem(LS_DP, JSON.stringify(dirtyProds.filter(id => !prodChanges.some(p => p.id === id))));
      const deleteBatch = pushedDeleteIds;
      if (Number(pushResult.productsDeleted) < deleteBatch.length) throw new Error('Permanent product deletion not acknowledged');
      // Keep tombstone ids permanently so deleted products never reappear on future pulls.
      // Keep blocked names permanently so seedProductsFromEntries won't re-seed them from sales history.
      if (dirtySettings) localStorage.setItem(LS_DSET, '0');
    }
    const since = localStorage.getItem(LS_LP) || '1970-01-01T00:00:00';
    const deletedProducts = JSON.parse(localStorage.getItem(LS_DPX) || '[]');
    if (deletedProducts.length) setSyncState('sync');
    const r2 = await fetch(SYNC_URL + '/api/pull?since=' + encodeURIComponent(since), { headers: { 'Authorization': 'Bearer ' + sessionKey } });
    if (r2.status === 401) { setSyncState('key'); syncing = false; return; }
    if (!r2.ok) throw new Error('pull ' + r2.status);
    const { entries: remote, notes: remoteNotes, states: remoteStates, products: remoteProds, settings: remoteSettings } = await r2.json();
    let newest = since;
    const bump = u => { if (u > newest) newest = u; };
    if (remote && remote.length) {
      const map = {};
      loadEntries().forEach(e => { map[e.id] = e; });
      remote.forEach(re => {
        const cur = map[re.id];
        if (!cur) map[re.id] = re;
        else if ((re.updated_at || '') > (cur.updated_at || '')) map[re.id] = (cur.note_id && !re.note_id) ? cur : re;
        bump(re.updated_at);
      });
      saveEntries(Object.values(map));
    }
    if (remoteNotes && remoteNotes.length) {
      const map = {};
      loadNotes().forEach(x => { map[x.id] = x; });
      remoteNotes.forEach(rn => {
        if (!rn.shift) rn.shift = 'pagi';
        rn.shift = normShift(rn.shift);
        const cur = map[rn.id]; if (!cur || (rn.updated_at || '') > (cur.updated_at || '')) map[rn.id] = rn; bump(rn.updated_at); });
      saveNotes(Object.values(map));
    }
    if (remoteStates && remoteStates.length) {
      const states = loadStates();
      remoteStates.forEach(rs => { const cur = states[rs.id]; if (!cur || (rs.updated_at || '') > (cur.updated_at || '')) states[rs.id] = rs; bump(rs.updated_at); });
      localStorage.setItem(LS_ST, JSON.stringify(states));
    }
    if (remoteProds && remoteProds.length) {
      const deletedProductIds = new Set(JSON.parse(localStorage.getItem(LS_DPX) || '[]'));
      const map = {};
      loadProducts().forEach(p => { map[p.id] = p; });
      const blockedNames = new Set(JSON.parse(localStorage.getItem('sn_deleted_product_names') || '[]'));
      remoteProds.forEach(rp => {
        if (deletedProductIds.has(rp.id)) { delete map[rp.id]; bump(rp.updated_at); return; }
        // Block by name too: a product re-created elsewhere with the same name must not reappear.
        if (blockedNames.has(String(rp.name || '').trim().toLowerCase())) { delete map[rp.id]; bump(rp.updated_at); return; }
        const cur = map[rp.id];
        if (!cur || (rp.updated_at || '') > (cur.updated_at || '')) map[rp.id] = rp;
        bump(rp.updated_at);
      });
      saveProducts(Object.values(map));
    }
    if (remoteSettings && remoteSettings.length) {
      // Shop settings: newest updated_at wins (last writer wins across devices).
      const localTs = localStorage.getItem(LS_SU) || '';
      remoteSettings.forEach(rs => {
        bump(rs.updated_at);
        if ((rs.updated_at || '') > localTs) {
          try {
            const v = JSON.parse(rs.value || '{}');
            if (v.shop_name) settings.shop_name = String(v.shop_name).slice(0, 60);
            if (v.currency) settings.currency = String(v.currency).slice(0, 10);
            localStorage.setItem(LS_S, JSON.stringify(settings));
            localStorage.setItem(LS_SU, rs.updated_at);
            localStorage.setItem(LS_DSET, '0');
            refreshTitles();
          } catch (e) {}
        }
      });
    }
    localStorage.setItem(LS_LP, ((remote && remote.length) || (remoteNotes && remoteNotes.length) || (remoteStates && remoteStates.length) || (remoteProds && remoteProds.length) || (remoteSettings && remoteSettings.length)) ? newest : nowIso());
    try { seedProductsFromEntries(); } catch (e) {}
    renderAll();
    localStorage.setItem(LS_OK, nowIso());
    setSyncState('ok');
  } catch (e) {
    setSyncState('offline');
    // transient mobile drop? retry once in 10s instead of waiting for the 30s timer
    clearTimeout(syncTimer); syncTimer = setTimeout(syncNow, 10000);
  }
  syncing = false;
}
function syncSoon() { clearTimeout(syncTimer); syncTimer = setTimeout(syncNow, 1500); }

/* ---------- bind ---------- */
$('btnSetup').addEventListener('click', doSetup);
$('loginKey').addEventListener('keydown', e => { if (e.key === 'Enter') doLogin(); });
$('setupKey').addEventListener('keydown', e => { if (e.key === 'Enter') doSetup(); });
$('setupKey2').addEventListener('keydown', e => { if (e.key === 'Enter') doSetup(); });
['setupKey', 'setupKey2'].forEach(id => { const el = $(id); if (el) el.addEventListener('input', refreshSetupState); });
bindShowPassword('btnShowLogin', ['loginKey']);
bindShowPassword('btnShowSetup', ['setupKey', 'setupKey2']);
refreshSetupState();
$('btnLogin').addEventListener('click', doLogin);
$('btnLogout').addEventListener('click', doLogout);
$('btnPrevDay').addEventListener('click', () => { const [y, m, d] = viewDate.split('-').map(Number); viewDate = localDay(new Date(y, m - 1, d - 1)); $('viewDate').value = viewDate; renderSell(); });
$('btnNextDay').addEventListener('click', () => { const [y, m, d] = viewDate.split('-').map(Number); viewDate = localDay(new Date(y, m - 1, d + 1)); $('viewDate').value = viewDate; renderSell(); });
$('btnToday').addEventListener('click', () => { viewDate = todayStr(); $('viewDate').value = viewDate; renderSell(); });
$('viewDate').addEventListener('change', e => { if (e.target.value) { viewDate = e.target.value; renderSell(); } });
$('payCash').addEventListener('click', () => setPay('cash'));
$('payQris').addEventListener('click', () => setPay('qris'));
if ($('authShiftPagi')) $('authShiftPagi').addEventListener('click', () => setAuthShift('pagi'));
if ($('authShiftSiang')) $('authShiftSiang').addEventListener('click', () => setAuthShift('siang'));
if ($('authShiftLembur')) $('authShiftLembur').addEventListener('click', () => setAuthShift('lembur'));
$('btnSave').addEventListener('click', addFromForm);
$('fQty').addEventListener('input', updSub);
$('fPrice').addEventListener('input', updSub);
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && ['fItem', 'fQty', 'fPrice'].includes(document.activeElement.id)) { e.preventDefault(); addFromForm(); }
});
if ($('btnCheckout')) $('btnCheckout').addEventListener('click', checkout);
if ($('btnClearCart')) $('btnClearCart').addEventListener('click', () => clearCart());
if ($('fPay')) $('fPay').addEventListener('input', updateChange);
if ($('btnPayExact')) $('btnPayExact').addEventListener('click', () => { $('fPay').value = String(cartTotal()); updateChange(); });
if ($('btnPayRound')) $('btnPayRound').addEventListener('click', () => {
  const t = cartTotal();
  $('fPay').value = String(Math.ceil(t / 5000) * 5000);
  updateChange();
});
$('btnSaveProduct').addEventListener('click', saveProduct);
$('btnCancelProduct').addEventListener('click', cancelProductForm);
$('statMonth').addEventListener('change', renderStats);
$('btnLoadHist').addEventListener('click', loadHistory);
$('btnSaveSettings').addEventListener('click', saveSettings);
$('btnChangeKey').addEventListener('click', changeKey);
$('btnExport').addEventListener('click', exportDB);
$('btnImport').addEventListener('click', importDB);
if ($('btnManageQuick')) $('btnManageQuick').addEventListener('click', () => {
  const tabs = document.querySelectorAll('.bottomnav .tab');
  tabs.forEach(t => { if (t.dataset.tab === 'products') t.click(); });
});
if ($('quickSellSearch')) {
  $('quickSellSearch').addEventListener('input', e => {
    quickSellQuery = e.target.value || '';
    renderQuickSell();
  });
}
if ($('btnBulkMode')) $('btnBulkMode').addEventListener('click', () => setBulkMode());
if ($('btnBulkCancel')) $('btnBulkCancel').addEventListener('click', () => setBulkMode(false));
if ($('btnBulkDelete')) $('btnBulkDelete').addEventListener('click', bulkDelete);
if ($('bulkAll')) $('bulkAll').addEventListener('change', e => bulkToggleAll(e.target.checked));
if ($('btnDuplicates')) $('btnDuplicates').addEventListener('click', openDuplicates);
if ($('modalClose')) $('modalClose').addEventListener('click', closeModal);
if ($('modal')) $('modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(); });
if ($('btnToggleAdd')) {
  $('btnToggleAdd').addEventListener('click', () => {
    const wrap = $('addFormWrap');
    if (wrap) wrap.classList.toggle('collapsed');
    const icon = $('toggleAddIcon');
    if (icon) icon.textContent = wrap && wrap.classList.contains('collapsed') ? '▸' : '▾';
    try { localStorage.setItem('sn_add_collapsed', wrap && wrap.classList.contains('collapsed') ? '1' : '0'); } catch (e) {}
  });
}
if ($('btnShareTelegram')) $('btnShareTelegram').addEventListener('click', sendShiftTelegram);
if ($('btnShareExcel')) $('btnShareExcel').addEventListener('click', downloadShiftExcel);
if ($('btnShareFile')) $('btnShareFile').addEventListener('click', shareShiftFile);
if ($('btnCopyReport')) $('btnCopyReport').addEventListener('click', copyShiftReport);

/* ---------- init ---------- */
(function init() {
  loadSettings(); migrate();
  viewDate = todayStr();
  viewShift = loadStoredShift();
  authShift = viewShift;
  $('viewDate').value = viewDate;
  $('histMonth').value = todayStr().slice(0, 7);
  $('statMonth').value = todayStr().slice(0, 7);
  setPay('cash'); setAuthShift(authShift);
  if ($('activeShiftLabel')) $('activeShiftLabel').textContent = shiftBadge(viewShift);
  try {
    const collapsed = localStorage.getItem('sn_add_collapsed') === '1';
    const wrap = $('addFormWrap');
    const icon = $('toggleAddIcon');
    if (wrap) wrap.classList.toggle('collapsed', collapsed);
    if (icon) icon.textContent = collapsed ? '▸' : '▾';
  } catch (e) {}
  updSub();
  setSyncState(SYNC_ON ? 'offline' : 'off');
  if (SITE_ENFORCED) { $('keyModeHint').textContent = 'Satu kunci situs (GitHub secret SITE_KEY) untuk semua perangkat.'; $('kOld').closest('.lbl').classList.add('hidden'); $('kNew').closest('.lbl').classList.add('hidden'); $('btnChangeKey').classList.add('hidden'); }
  refreshTitles();
  checkGate();
  if (sessionStorage.getItem('sn_unlocked') === '1') { renderAll(); syncNow(); }
  setInterval(() => { if (sessionStorage.getItem('sn_unlocked') === '1') syncNow(); }, 30000);
  window.addEventListener('online', syncNow);
})();
