// Kuwenta app shell: picks the data store (demo or your Google Sheet), routes between
// views, and batches writes back to the sheet.
import { CONFIG } from './config.js';
import { h, $, $$, clear, toast, debounce, momentOf } from './util.js';
import * as auth from './google/auth.js';
import { GoogleStore, parsePlanValues } from './google/store.js';
import { DemoStore } from './demo/store.js';
import { compileRules } from './rules.js';
import { otherSideRows, sidesOf } from './wallets.js';
import { renderDashboard } from './views/dashboard.js';
import { renderImport } from './views/import.js';
import { renderCategorize } from './views/categorize.js';
import { renderWallets } from './views/wallets.js';
import { renderTransactions } from './views/transactions.js';
import { renderRules } from './views/rules.js';
import { renderSettings } from './views/settings.js';

const LS = { sheet: 'kuwenta.sheetId', client: 'kuwenta.clientId', mode: 'kuwenta.mode' };

export const prefs = {
  get sheetId() { return localStorage.getItem(LS.sheet) || ''; },
  set sheetId(v) { if (v) localStorage.setItem(LS.sheet, v); else localStorage.removeItem(LS.sheet); },
  get clientId() { return localStorage.getItem(LS.client) || CONFIG.googleClientId || ''; },
  set clientId(v) { if (v) localStorage.setItem(LS.client, v.trim()); else localStorage.removeItem(LS.client); },
  get mode() { return localStorage.getItem(LS.mode) || (this.sheetId ? 'google' : 'demo'); },
  set mode(v) { localStorage.setItem(LS.mode, v); },
};

const app = {
  mode: 'demo',
  store: null,
  data: null,
  status: 'idle', // loading | ready | signed-out | no-sheet | needs-setup | error
  error: '',
  canWrite: true,
  compiled: [],
  sheetInfo: null,
  ui: {},
  cleanup: null,
};

// ---------------------------------------------------------------- writes
const saveStatus = (text) => { const el = $('#save-status'); if (el) el.textContent = text; };
const writer = (() => {
  let queue = new Map();
  let inflight = null;
  async function flush() {
    while (inflight) await inflight;
    if (!queue.size) return;
    const batch = [...queue.values()];
    queue = new Map();
    saveStatus('Saving…');
    inflight = app.store.updateTransactions(batch)
      .then(() => saveStatus('Saved'))
      .catch((e) => {
        for (const u of batch) if (!queue.has(u.id)) queue.set(u.id, u);
        saveStatus('Not saved');
        onError(e, 'Could not save to the sheet');
      })
      .finally(() => { inflight = null; });
    return inflight;
  }
  const later = debounce(flush, 900);
  return {
    add(update) {
      const cur = queue.get(update.id) || { id: update.id };
      queue.set(update.id, Object.assign(cur, update));
      saveStatus('Saving…');
      later();
    },
    flush: () => later.flush(),
    forget: (ids) => ids.forEach((id) => queue.delete(id)),
    pending: () => queue.size > 0 || Boolean(inflight),
  };
})();

// A new category needs its own column in the formula tabs. That is done a moment later, so
// adding several in a row rebuilds once and you can carry on meanwhile.
const rebuild = (() => {
  let waiting = false;
  const later = debounce(async () => {
    saveStatus('Updating the sheet…');
    try {
      await app.store.rebuild({ keepPeriod: true });
      saveStatus('Saved');
    } catch (e) {
      saveStatus('');
      onError(e, 'The category is saved, but its column could not be added (Settings → Rebuild formulas tries again)');
    }
    waiting = false;
  }, 1500);
  return { soon() { waiting = true; later(); }, pending: () => waiting };
})();

function onError(e, prefix = '') {
  console.error(e);
  if (e?.code === 'signed-out' || e?.status === 401) {
    app.status = app.data ? app.status : 'signed-out';
    showBanner('warn', 'Your Google session ended. Sign in again to keep saving.', [
      h('button', { class: 'btn small primary', onclick: () => signIn() }, 'Sign in again'),
    ]);
    if (!app.data) render();
    return;
  }
  if (e?.status === 403) {
    app.canWrite = false;
    document.body.classList.add('readonly');
    showBanner('warn', 'You have view-only access to this sheet, so nothing can be saved.');
    return;
  }
  toast(`${prefix ? `${prefix}: ` : ''}${e?.message || e}`, 'error', 7000);
}

function showBanner(kind, message, actions = []) {
  const el = $('#banner');
  clear(el).append(h('div', { class: `banner ${kind}`, role: 'status' }, h('span', null, message), h('span', { class: 'spacer' }), ...actions,
    h('button', { class: 'btn small ghost', 'aria-label': 'Dismiss', onclick: () => clear(el) }, '✕')));
}

// ---------------------------------------------------------------- connection
async function connect() {
  clear($('#banner'));
  app.mode = prefs.mode;
  app.data = null;
  app.error = '';
  if (app.mode === 'demo') {
    app.store = new DemoStore();
    return reload();
  }
  if (!prefs.sheetId || !prefs.clientId) { app.status = 'no-sheet'; return render(); }
  app.store = new GoogleStore(prefs.sheetId);
  if (!auth.isSignedIn()) { app.status = 'signed-out'; return render(); }
  return reload();
}

async function reload({ quiet = false } = {}) {
  if (!quiet) { app.status = 'loading'; render(); }
  try {
    if (app.mode === 'google' && !(await app.store.isSetUp())) {
      app.sheetInfo = await app.store.inspect();
      app.status = 'needs-setup';
      return render();
    }
    app.data = await app.store.load();
    app.compiled = compileRules(app.data.rules);
    app.canWrite = app.mode === 'demo' || (!auth.isReadOnlySession() && await app.store.canEdit());
    app.status = 'ready';
    if (app.mode === 'google' && !app.canWrite) showBanner('', 'View-only: you can see the dashboard; importing and categorizing need edit access to the sheet.');
  } catch (e) {
    if (e?.code === 'signed-out') { app.status = 'signed-out'; }
    else { app.status = 'error'; app.error = e?.message || String(e); console.error(e); }
  }
  render();
}

async function signIn({ readonly = false } = {}) {
  try {
    await auth.signIn(prefs.clientId, { readonly });
    prefs.mode = 'google';
    const hadPending = writer.pending();
    if (app.data && app.mode === 'google') {
      clear($('#banner'));
      app.canWrite = !readonly && await app.store.canEdit();
      if (hadPending) await writer.flush();
      render();
    } else {
      await connect();
    }
  } catch (e) {
    toast(e.message || String(e), 'error', 7000);
  }
}

function signOut() {
  auth.signOut();
  app.data = null;
  connect();
}

function takeShareLink() {
  const m = /^#sheet=([A-Za-z0-9_-]{20,})(?:&client=([A-Za-z0-9._-]+))?/.exec(location.hash);
  if (!m) return;
  prefs.sheetId = m[1];
  if (m[2] && !CONFIG.googleClientId) prefs.clientId = m[2];
  prefs.mode = 'google';
  history.replaceState(null, '', `${location.pathname}#/dashboard`);
}

// ---------------------------------------------------------------- context for views
const ctx = {
  get data() { return app.data; },
  get store() { return app.store; },
  get canWrite() { return app.canWrite; },
  get mode() { return app.mode; },
  get status() { return app.status; },
  get error() { return app.error; },
  get sheetInfo() { return app.sheetInfo; },
  get compiled() { return app.compiled; },
  get signedIn() { return auth.isSignedIn(); },
  get readOnlySession() { return auth.isReadOnlySession(); },
  ui: app.ui,
  prefs,
  rerender: () => render(),
  reload,
  connect,
  signIn,
  signOut,
  navigate: (route) => { location.hash = `#/${route}`; },
  queueUpdate: (u) => { writer.add(u); updateBadge(); },
  flush: () => writer.flush(),
  onError,
  async addRules(rules) {
    await app.store.appendRules(rules);
    app.data.rules.push(...rules);
    app.compiled = compileRules(app.data.rules);
  },
  async replaceRules(rules) {
    await app.store.replaceRules(rules);
    app.data.rules = rules;
    app.compiled = compileRules(rules);
  },
  async importTransactions(newTxns, existingUpdates = []) {
    saveStatus('Saving…');
    try { await app.store.appendTransactions(newTxns); } catch (e) { saveStatus('Not saved'); throw e; }
    app.data.transactions.push(...newTxns);
    if (existingUpdates.length) {
      await app.store.updateTransactions(existingUpdates);
      const byId = new Map(app.data.transactions.map((t) => [t.id, t]));
      for (const u of existingUpdates) Object.assign(byId.get(u.id) || {}, u);
    }
    if (!writer.pending()) saveStatus('Saved');
    updateBadge();
  },
  async removeTransactions(ids) {
    if (!ids.length) return;
    writer.forget(ids);
    await app.store.removeTransactions(ids);
    app.data.transactions = app.data.transactions.filter((t) => !ids.includes(t.id));
    updateBadge();
  },
  // A statement line that moved money to (or from) another of your wallets: adds the other side
  // there. `other` is the amount on that wallet when a fee was taken.
  async linkMove(t, wallet, other) {
    const rows = otherSideRows(t, wallet, { other, categories: app.data.categories });
    const known = new Set(app.data.transactions.map((x) => x.id));
    await ctx.importTransactions(rows.filter((r) => !known.has(r.id)));
    const change = { category: rows[0].category, matchId: rows[0].matchId, by: 'you' };
    Object.assign(t, change);
    ctx.queueUpdate({ id: t.id, ...change });
  },
  async unlinkMove(t) {
    await ctx.removeTransactions(sidesOf(t, app.data.transactions).map((r) => r.id));
    t.matchId = '';
    ctx.queueUpdate({ id: t.id, matchId: '' });
  },
  async addChecks(checks) {
    // Counting again within the same minute corrects the first count.
    const redone = app.data.checks.filter((c) => !/^K\d+$/.test(c.id) && checks.some((n) => n.account === c.account && momentOf(n) === momentOf(c)));
    await app.store.addChecks(checks);
    app.data.checks.push(...checks);
    if (redone.length) await ctx.removeChecks(redone.map((c) => c.id));
  },
  async removeChecks(ids) {
    await app.store.removeChecks(ids);
    app.data.checks = app.data.checks.filter((c) => !ids.includes(c.id));
  },
  async addAccount(account) {
    await app.store.addAccount(account);
    app.data.accounts.push(account);
  },
  async addCategory(category) {
    await app.store.addCategory(category);
    app.data.categories.push(category);
    const { plan, settings, categories } = app.data;
    if (category.planHeader && plan.values) app.data.plan = parsePlanValues(plan.values, settings.headerRow, categories);
    if (category.kind !== 'Transfer') rebuild.soon(); // transfers have no column
  },
  async rebuildSheet() {
    await writer.flush();
    await app.store.rebuild();
    await reload();
  },
};

// ---------------------------------------------------------------- render
function updateBadge() {
  const badge = $('#todo-badge');
  if (!badge) return;
  const n = app.data ? app.data.transactions.filter((t) => !t.category).length : 0;
  badge.textContent = n > 99 ? '99+' : String(n);
  badge.hidden = !n;
}

function route() {
  const r = (location.hash.replace(/^#\/?/, '') || 'dashboard').split(/[?&]/)[0];
  return ['dashboard', 'import', 'categorize', 'wallets', 'transactions', 'rules', 'settings'].includes(r) ? r : 'dashboard';
}

let lastRoute = null;
function render() {
  if (typeof app.cleanup === 'function') { try { app.cleanup(); } catch { /* ignore */ } }
  app.cleanup = null;
  const r = route();
  if (r !== lastRoute) { window.scrollTo(0, 0); lastRoute = r; }
  $$('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.route === r));
  const nav = $('#nav'), here = $('#nav a.active'); // on a phone the menu scrolls sideways
  nav.scrollLeft += here.getBoundingClientRect().left - nav.getBoundingClientRect().left - (nav.clientWidth - here.offsetWidth) / 2;
  document.body.classList.toggle('readonly', app.status === 'ready' && !app.canWrite);
  const pill = $('#mode-pill');
  pill.textContent = app.mode === 'demo' ? 'Demo data' : app.data ? (app.canWrite ? 'Your sheet' : 'View only') : 'Not connected';
  pill.className = `pill ${app.mode === 'google' && app.data ? 'live' : ''}`;
  updateBadge();

  const root = $('#view');
  clear(root);
  if (app.status === 'loading') {
    root.append(h('div', { class: 'loading' }, h('span', { class: 'spinner' }), app.mode === 'demo' ? 'Loading demo…' : 'Reading your sheet…'));
    return;
  }
  if (r === 'settings' || ['no-sheet', 'needs-setup'].includes(app.status)) {
    app.cleanup = renderSettings(root, ctx);
    return;
  }
  if (app.status === 'signed-out' && !app.data) { root.append(signInCard()); return; }
  if (app.status === 'error') {
    root.append(h('div', { class: 'card' },
      h('h2', null, 'Something went wrong'),
      h('p', { class: 'muted' }, app.error),
      h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: () => reload() }, 'Try again'), h('a', { class: 'btn', href: '#/settings' }, 'Settings'))));
    return;
  }
  if (!app.data) return;
  const views = { dashboard: renderDashboard, import: renderImport, categorize: renderCategorize, wallets: renderWallets, transactions: renderTransactions, rules: renderRules };
  if (!app.canWrite && (r === 'import' || r === 'categorize')) {
    root.append(h('div', { class: 'card' }, h('h2', null, 'View only'), h('p', { class: 'muted' }, 'Importing and categorizing need edit access to the sheet.')));
    return;
  }
  app.cleanup = views[r](root, ctx);
  root.focus({ preventScroll: true });
}

function signInCard() {
  return h('div', { class: 'card', style: { maxWidth: '560px', margin: '2rem auto' } },
    h('h2', null, 'Sign in to open your budget'),
    h('p', { class: 'muted' }, 'Kuwenta reads and writes your Google Sheet directly from this page, using your own Google account. Your data never goes anywhere else.'),
    h('div', { class: 'row' },
      h('button', { class: 'btn primary', onclick: () => signIn() }, 'Sign in with Google'),
      h('button', { class: 'btn', onclick: () => signIn({ readonly: true }) }, 'View-only sign in')),
    h('p', { class: 'muted small', style: { marginTop: '1rem' } }, 'Viewers: use “View-only sign in”. You will only see what the sheet owner shared with you.'),
    h('hr', { class: 'divider' }),
    h('div', { class: 'row' }, h('a', { href: '#/settings' }, 'Settings'), h('span', { class: 'muted' }, '·'),
      h('button', { class: 'btn small ghost', onclick: () => { prefs.mode = 'demo'; connect(); } }, 'Try the demo instead')));
}

window.addEventListener('hashchange', render);
window.addEventListener('beforeunload', (e) => {
  if (writer.pending() || rebuild.pending()) { writer.flush(); e.preventDefault(); e.returnValue = ''; }
});
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') writer.flush(); });

takeShareLink();
auth.restoreSession();
connect();
