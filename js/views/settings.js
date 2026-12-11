// Settings: where the data lives (demo or your Google Sheet), sign-in, the one-time setup that
// adds Kuwenta's tabs to your sheet, and sharing with view-only people.
import { h, clear, toast, todayISO, confirmDialog } from '../util.js';
import { CONFIG } from '../config.js';
import { spreadsheetIdFrom } from '../google/sheets-api.js';
import { categoriesFromHeaders, KINDS, GROUP_ORDER, GROUP_LABEL } from '../categories.js';
import { ACCOUNT_TYPES, PARSERS, TABS } from '../google/schema.js';
import { seedRules } from '../rules.js';
import { periodLabel } from '../periods.js';

const DEFAULT_ACCOUNTS = [
  { name: 'GCash', type: 'E-wallet', parser: 'gcash', notes: '' },
  { name: 'UnionBank Card', type: 'Credit card', parser: 'unionbank', notes: '' },
  { name: 'BDO Card', type: 'Credit card', parser: 'bdo', notes: '' },
  { name: 'Metrobank Card', type: 'Credit card', parser: 'metrobank', notes: '' },
  { name: 'Cash', type: 'Cash', parser: 'manual', notes: '' },
];
const PARSER_LABEL = { gcash: 'GCash history', unionbank: 'UnionBank card', bdo: 'BDO card', metrobank: 'Metrobank card', card: 'Other card', csv: 'CSV', manual: 'Typed in by hand' };

export function renderSettings(root, ctx) {
  const st = ctx.ui.settings || (ctx.ui.settings = { wizard: null });
  const p = ctx.prefs;

  root.append(h('div', { class: 'page-head' }, h('div', null,
    h('h1', null, 'Settings'),
    h('p', { class: 'muted' }, 'Kuwenta is a page that runs in your browser. Your budget stays in your own Google Sheet.'))));

  if (ctx.status === 'needs-setup' && ctx.sheetInfo) root.append(wizard());
  root.append(sourceCard());
  if (ctx.mode === 'google' && ctx.status === 'ready' && ctx.data) root.append(connectedCard(), shareCard());
  if (ctx.mode === 'demo') root.append(demoCard());
  root.append(privacyCard());

  // ------------------------------------------------------------ data source + sign-in
  function sourceCard() {
    const mode = ctx.mode;
    const clientFixed = Boolean(CONFIG.googleClientId);
    const clientInput = h('input', { class: 'input', value: p.clientId, placeholder: '1234567890-abc….apps.googleusercontent.com', style: { width: '100%' }, disabled: clientFixed });
    const sheetInput = h('input', { class: 'input', value: p.sheetId ? `https://docs.google.com/spreadsheets/d/${p.sheetId}/edit` : '', placeholder: 'https://docs.google.com/spreadsheets/d/…', style: { width: '100%' } });

    const saveFields = () => {
      if (!clientFixed) p.clientId = clientInput.value.trim();
      const id = spreadsheetIdFrom(sheetInput.value);
      if (!id) { toast('Paste the full link of your Google Sheet.', 'error'); return false; }
      if (!p.clientId) { toast('Paste your Google OAuth client ID first (see the README).', 'error'); return false; }
      p.sheetId = id;
      p.mode = 'google';
      return true;
    };
    const connect = async (readonly) => {
      if (!saveFields()) return;
      if (ctx.signedIn && !(readonly === false && ctx.readOnlySession)) await ctx.connect();
      else await ctx.signIn({ readonly });
    };

    const signedLine = ctx.signedIn
      ? h('span', { class: 'tag good' }, `✓ Signed in${ctx.readOnlySession ? ' (view only)' : ''}`)
      : h('span', { class: 'tag' }, 'Not signed in');

    return h('section', { class: 'card' },
      h('h2', null, 'Your data'),
      h('div', { class: 'row', role: 'radiogroup', 'aria-label': 'Data source', style: { marginBottom: '.75rem' } },
        h('label', { class: 'check' }, h('input', { type: 'radio', name: 'mode', checked: mode === 'demo', onchange: () => { p.mode = 'demo'; ctx.connect(); } }), 'Demo (made-up data, kept in this browser)'),
        h('label', { class: 'check' }, h('input', { type: 'radio', name: 'mode', checked: mode === 'google', onchange: () => { p.mode = 'google'; ctx.connect(); } }), 'My Google Sheet')),
      mode === 'google' ? h('div', { class: 'stack' },
        h('label', { class: 'field' }, h('span', null, 'Google OAuth client ID', clientFixed ? ' (set by whoever published this page)' : ''), clientInput),
        h('label', { class: 'field' }, h('span', null, 'Link to your Google Sheet'), sheetInput),
        h('div', { class: 'row' },
          h('button', { class: 'btn primary', onclick: () => connect(false) }, ctx.signedIn && !ctx.readOnlySession ? 'Connect' : 'Sign in with Google'),
          h('button', { class: 'btn', onclick: () => connect(true) }, 'View-only sign in'),
          ctx.signedIn ? h('button', { class: 'btn ghost', onclick: () => ctx.signOut() }, 'Sign out') : null,
          h('span', { class: 'spacer' }), signedLine),
        h('p', { class: 'muted small', style: { margin: 0 } },
          'The client ID and sheet link are saved in this browser only. Sign-in gives this page access to Google Sheets for about an hour; the token stays in this tab.'),
        ctx.status === 'error' ? h('p', { class: 'small', style: { color: 'var(--critical-text)', margin: 0 } }, ctx.error) : null)
        : null);
  }

  // ------------------------------------------------------------ one-time setup
  function wizard() {
    const info = ctx.sheetInfo;
    if (!info.plans.length) {
      return h('section', { class: 'card' },
        h('h2', null, `Set up “${info.title}”`),
        h('p', null, 'No tab with pay-period rows (like “Nov 1st Half ’26” in column A under a header row) was found.'),
        h('p', { class: 'muted small' }, `Tabs found: ${info.tabs.join(', ')}`));
    }
    if (!st.wizard || st.wizard.sheet !== info.title || !info.plans.some((x) => x.tab === st.wizard.planTab)) {
      // Prefer the plan that covers today's pay period, then the longest one.
      const today = todayISO();
      const covers = (x) => x.periods.includes(periodLabel(today, 15, x.apos));
      const plan = [...info.plans].sort((a, b) => (covers(b) - covers(a)) || (b.periods.length - a.periods.length))[0];
      st.wizard = { sheet: info.title, planTab: plan.tab, categories: withUse(categoriesFromHeaders(plan.headers)), accounts: DEFAULT_ACCOUNTS.map((a) => ({ ...a })), cutoff: 15, seed: true };
    }
    const w = st.wizard;
    const plan = info.plans.find((x) => x.tab === w.planTab);
    const host = h('section', { class: 'card' });
    const redraw = () => { const fresh = wizard(); host.replaceWith(fresh); };

    const catRows = w.categories.map((c) => h('tr', { class: c.use ? '' : 'dim' },
      h('td', null, h('input', { type: 'checkbox', checked: c.use, 'aria-label': `Use ${c.name}`, onchange: (e) => { c.use = e.target.checked; e.target.closest('tr').classList.toggle('dim', !c.use); } })),
      h('td', null, h('input', { class: 'input', value: c.name, 'aria-label': 'Category name', oninput: (e) => { c.name = e.target.value; } })),
      h('td', null, h('select', { class: 'input', 'aria-label': `Kind of ${c.name}`, onchange: (e) => { c.kind = e.target.value; } }, KINDS.map((k) => h('option', { value: k, selected: k === c.kind }, k)))),
      h('td', null, h('select', { class: 'input', 'aria-label': `Group of ${c.name}`, onchange: (e) => { c.group = e.target.value; } }, GROUP_ORDER.map((g) => h('option', { value: g, selected: g === c.group }, GROUP_LABEL[g])))),
      h('td', { class: 'muted small' }, c.planHeader || 'added by Kuwenta')));

    const accRows = w.accounts.map((a, i) => h('tr', null,
      h('td', null, h('input', { class: 'input', value: a.name, 'aria-label': 'Account name', oninput: (e) => { a.name = e.target.value; } })),
      h('td', null, h('select', { class: 'input', 'aria-label': 'Account type', onchange: (e) => { a.type = e.target.value; } }, ACCOUNT_TYPES.map((t) => h('option', { value: t, selected: t === a.type }, t)))),
      h('td', null, h('select', { class: 'input', 'aria-label': 'Statement format', onchange: (e) => { a.parser = e.target.value; } }, PARSERS.map((x) => h('option', { value: x, selected: x === a.parser }, PARSER_LABEL[x] || x)))),
      h('td', null, h('input', { class: 'input', value: a.notes, placeholder: 'e.g. pay in full', 'aria-label': 'Notes', oninput: (e) => { a.notes = e.target.value; } })),
      h('td', null, h('button', { class: 'btn small ghost danger', 'aria-label': `Remove ${a.name}`, onclick: () => { w.accounts.splice(i, 1); redraw(); } }, '✕'))));

    const go = h('button', { class: 'btn primary', onclick: async () => {
      const categories = w.categories.filter((c) => c.use && c.name.trim()).map(({ use, ...c }) => ({ ...c, name: c.name.trim() }));
      const accounts = w.accounts.filter((a) => a.name.trim()).map((a) => ({ ...a, name: a.name.trim() }));
      const names = new Set();
      for (const c of categories) {
        if (names.has(c.name.toLowerCase())) { toast(`Two categories are named “${c.name}”.`, 'error'); return; }
        names.add(c.name.toLowerCase());
      }
      if (!accounts.length) { toast('Add at least one account.', 'error'); return; }
      const cutoff = Math.min(27, Math.max(1, Math.round(Number(w.cutoff) || 15)));
      const ok = await confirmDialog({
        title: `Add Kuwenta’s tabs to “${info.title}”?`,
        message: `This adds ${[TABS.tx, TABS.cats, TABS.rules, `${plan.tab} Actuals`, TABS.pva, TABS.settings].join(', ')}. Your existing tabs, including “${plan.tab}”, are not changed. Tip: try it on a copy of your sheet first (File → Make a copy).`,
        okText: 'Add tabs',
      });
      if (!ok) return;
      go.disabled = true;
      go.textContent = 'Setting up…';
      try {
        const today = todayISO();
        const current = periodLabel(today, cutoff, plan.apos);
        const rules = w.seed ? seedRules(categories, today) : [];
        await ctx.store.setup({ plan, categories, accounts, rules, cutoff, current: plan.periods.includes(current) ? current : plan.periods[0] });
        st.wizard = null;
        toast('Done. Your sheet now has Kuwenta’s tabs.', 'good', 6000);
        await ctx.reload();
        ctx.navigate('import');
      } catch (e) {
        go.disabled = false;
        go.textContent = 'Try again';
        ctx.onError(e, 'Setup failed');
      }
    } }, 'Add Kuwenta tabs to my sheet');

    const starter = seedRules(w.categories.filter((c) => c.use), todayISO());
    host.append(
      h('h2', null, `Set up “${info.title}”`),
      h('p', { class: 'muted' }, 'One time only. Kuwenta adds its own tabs and never edits your existing ones. Check the guesses below; you can change all of this later in the Categories and App Settings tabs.'),
      h('ol', { class: 'steps' },
        h('li', null, h('div', { class: 'stack' },
          h('b', null, 'Which tab is your plan?'),
          h('select', { class: 'input', onchange: (e) => {
            w.planTab = e.target.value;
            w.categories = withUse(categoriesFromHeaders(info.plans.find((x) => x.tab === w.planTab).headers));
            redraw();
          } }, info.plans.map((x) => h('option', { value: x.tab, selected: x.tab === w.planTab }, `${x.tab} · ${x.periods.length} pay periods, ${x.periods[0]} to ${x.periods[x.periods.length - 1]}`))),
          h('span', { class: 'muted small' }, `Headers in row ${plan.headerRow}; columns marked 🔒 or “(auto)” are formulas and are skipped.`))),
        h('li', null, h('div', { class: 'stack' },
          h('b', null, 'Categories'),
          h('span', { class: 'muted small' }, 'Kind decides how money counts: Expense (refunds reduce it), Debt Payment (a card or loan payment, counted once), Income, or Transfer (moving your own money, not counted).'),
          h('div', { class: 'table-wrap' }, h('table', null,
            h('thead', null, h('tr', null, h('th', null, 'Use'), h('th', null, 'Category'), h('th', null, 'Kind'), h('th', null, 'Group'), h('th', null, 'Plan column'))),
            h('tbody', null, catRows))))),
        h('li', null, h('div', { class: 'stack' },
          h('b', null, 'Accounts you will import'),
          h('div', { class: 'table-wrap' }, h('table', null,
            h('thead', null, h('tr', null, h('th', null, 'Account'), h('th', null, 'Type'), h('th', null, 'Statement'), h('th', null, 'Notes'), h('th', null, ''))),
            h('tbody', null, accRows))),
          h('div', null, h('button', { class: 'btn small', onclick: () => { w.accounts.push({ name: '', type: 'Credit card', parser: 'card', notes: '' }); redraw(); } }, '+ Add account')))),
        h('li', null, h('div', { class: 'stack' },
          h('b', null, 'Pay periods and starter rules'),
          h('label', { class: 'row' }, h('span', null, '1st half runs from day 1 to day'),
            h('input', { class: 'input', type: 'number', min: 1, max: 27, value: w.cutoff, style: { width: '5rem' }, oninput: (e) => { w.cutoff = e.target.value; } }),
            h('span', { class: 'muted small' }, 'of each month')),
          h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: w.seed, onchange: (e) => { w.seed = e.target.checked; } }),
            `Add ${starter.length} starter rule${starter.length === 1 ? '' : 's'}`, starter.length ? h('span', { class: 'muted small' }, ` (${starter.map((r) => `${r.text.replace(/\\b/g, '')} → ${r.category}`).slice(0, 6).join(', ')}${starter.length > 6 ? ', …' : ''})`) : null))),
        h('li', null, h('div', { class: 'row' }, go))));
    return host;
  }

  // ------------------------------------------------------------ connected
  function connectedCard() {
    const d = ctx.data;
    const repair = h('button', { class: 'btn', onclick: async () => {
      const ok = await confirmDialog({ title: 'Rebuild the formula tabs?', message: `Rewrites the formulas in “${d.settings.actualsTab}”, “${TABS.pva}” and the derived columns of “${TABS.tx}”. Your transactions, rules and categories are kept.`, okText: 'Rebuild' });
      if (!ok) return;
      repair.disabled = true;
      try {
        const info = await ctx.store.inspect();
        const plan = info.plans.find((x) => x.tab === d.settings.planTab);
        if (!plan) throw new Error(`The plan tab “${d.settings.planTab}” was not found or has no pay-period rows.`);
        const current = periodLabel(todayISO(), d.settings.cutoff, plan.apos);
        await ctx.store.setup({ plan, categories: d.categories, accounts: d.accounts, rules: d.rules, cutoff: d.settings.cutoff, current: plan.periods.includes(current) ? current : plan.periods[0] });
        toast('Formulas rebuilt.', 'good');
        await ctx.reload();
      } catch (e) { ctx.onError(e, 'Rebuild failed'); }
      repair.disabled = false;
    } }, 'Rebuild formulas');
    return h('section', { class: 'card' },
      h('h2', null, 'Connected sheet'),
      h('dl', { class: 'kv' },
        h('dt', null, 'Sheet'), h('dd', null, h('a', { href: `https://docs.google.com/spreadsheets/d/${encodeURIComponent(d.spreadsheetId)}/edit`, target: '_blank', rel: 'noopener noreferrer' }, d.title, ' ↗')),
        h('dt', null, 'Plan tab'), h('dd', null, d.settings.planTab),
        h('dt', null, 'Actuals'), h('dd', null, `${d.settings.actualsTab} · ${TABS.pva}`),
        h('dt', null, 'Pay periods'), h('dd', null, `1st half = day 1–${d.settings.cutoff}, 2nd half = day ${d.settings.cutoff + 1}–end`),
        h('dt', null, 'Your access'), h('dd', null, ctx.canWrite ? 'Can edit' : 'View only'),
        h('dt', null, 'Ledger'), h('dd', null, `${d.transactions.length} transactions, ${d.rules.length} rules, ${d.categories.length} categories, ${d.accounts.length} accounts`)),
      h('p', { class: 'muted small', style: { marginTop: '.75rem' } }, `To rename categories, change a Kind or add an account, edit the “${TABS.cats}” or “${TABS.settings}” tab, then reload here.`),
      h('div', { class: 'row' },
        h('button', { class: 'btn', onclick: () => ctx.reload() }, 'Reload from sheet'),
        ctx.canWrite ? repair : null));
  }

  function shareCard() {
    const link = `${location.origin}${location.pathname}#sheet=${ctx.data.spreadsheetId}${CONFIG.googleClientId ? '' : `&client=${encodeURIComponent(p.clientId)}`}`;
    const field = h('input', { class: 'input', value: link, readonly: true, style: { flex: '1 1 320px' }, onfocus: (e) => e.target.select() });
    return h('section', { class: 'card' },
      h('h2', null, 'Share with someone (view only)'),
      h('ol', { class: 'howto' },
        h('li', null, 'Share the Google Sheet with their Google account as ', h('b', null, 'Viewer'), '.'),
        h('li', null, 'While your Google sign-in app is in “Testing”, add their email as a test user (Google Cloud → Google Auth Platform → Audience).'),
        h('li', null, 'Send them this link. They choose “View-only sign in” and see the dashboard; they cannot import or change anything.')),
      h('div', { class: 'row' }, field,
        h('button', { class: 'btn', onclick: async () => {
          try { await navigator.clipboard.writeText(link); toast('Link copied.'); } catch { field.select(); toast('Press Ctrl+C to copy.'); }
        } }, 'Copy link')),
      h('p', { class: 'muted small', style: { marginTop: '.5rem' } }, 'The link only carries the sheet’s ID (and the public sign-in client ID). Without access to the sheet itself, it shows nothing.'));
  }

  function demoCard() {
    return h('section', { class: 'card' },
      h('h2', null, 'Demo data'),
      h('p', { class: 'muted' }, 'Fictional transactions and plan, stored in this browser only. Import, categorize and rules all work here, so you can try everything safely.'),
      h('button', { class: 'btn danger', onclick: async () => {
        if (!(await confirmDialog({ title: 'Reset the demo?', message: 'Restores the original demo data in this browser.', okText: 'Reset', danger: true }))) return;
        ctx.store.reset?.();
        Object.keys(ctx.ui).forEach((k) => delete ctx.ui[k]);
        await ctx.connect();
        toast('Demo reset.');
      } }, 'Reset demo data'));
  }

  function privacyCard() {
    return h('section', { class: 'card' },
      h('h2', null, 'Privacy'),
      h('ul', { class: 'howto', style: { paddingLeft: '1.1rem', margin: 0 } },
        h('li', null, 'Statements are read inside this page. They are never uploaded; only the transactions you approve are written to your sheet.'),
        h('li', null, 'PDF passwords are used once to open the file and kept only in this tab’s memory.'),
        h('li', null, 'The page talks only to Google (sign-in and the Sheets API) and loads its PDF reader from jsDelivr. There is no server, analytics or tracking.'),
        h('li', null, 'Anyone you share the sheet with can see the transactions in it. Share as Viewer.')));
  }
}

function withUse(categories) {
  return categories.map((c) => ({ ...c, use: true }));
}
