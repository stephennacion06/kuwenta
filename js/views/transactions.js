// Transactions: the whole ledger, filterable, with inline category changes and a form for
// lines no statement covers (cash spending, salary into a bank you don't import).
import { h, clear, money, fmtDate, toast, round2, debounce, momentOf, confirmDialog } from '../util.js';
import { labelFor } from '../budget.js';
import { sortPeriods } from '../periods.js';
import { HAND_SOURCE, MOVE_SOURCE, SIDE_SOURCE, isWallet, walletsOf, isMoveId, sidesOf, otherWallet, transferCategory } from '../wallets.js';
import { sortedCategories, categorySelect, handEntryForm, moveLine } from './parts.js';

const LIMIT = 400;
const NONE = '__none__';

export function renderTransactions(root, ctx) {
  const st = ctx.ui.tx || (ctx.ui.tx = { period: '', account: '', category: '', q: '' });
  const data = ctx.data;
  const settings = data.settings;
  const cats = sortedCategories(data);
  const periods = sortPeriods(data.transactions.map((t) => labelFor(t, settings))).reverse();
  if (st.period && !periods.includes(st.period)) st.period = '';

  const tableHost = h('div');
  const summary = h('p', { class: 'muted small', style: { margin: '0 0 .6rem' } });

  const select = (key, label, options) => h('label', { class: 'field' }, h('span', null, label),
    h('select', { class: 'input', onchange: (e) => { st[key] = e.target.value; drawTable(); } },
      options.map(([v, l]) => h('option', { value: v, selected: st[key] === v }, l))));

  const search = h('input', { class: 'input', type: 'search', value: st.q, placeholder: 'Search descriptions, notes, refs', 'aria-label': 'Search' });
  search.addEventListener('input', debounce(() => { st.q = search.value; drawTable(); }, 160));

  root.append(
    h('div', { class: 'page-head' }, h('div', null,
      h('h1', null, 'Transactions'),
      h('p', { class: 'muted' }, ctx.mode === 'google' ? 'Everything in the Transactions tab of your sheet. To delete an imported line, delete its row there.' : 'Everything imported so far.')),
      ctx.mode === 'google' && data.spreadsheetId ? h('a', { class: 'btn', href: `https://docs.google.com/spreadsheets/d/${encodeURIComponent(data.spreadsheetId)}/edit`, target: '_blank', rel: 'noopener noreferrer' }, 'Open the sheet ↗') : null),
    h('section', { class: 'card' },
      h('div', { class: 'row', style: { alignItems: 'flex-end', marginBottom: '.75rem' } },
        select('period', 'Pay period', [['', 'All periods'], ...periods.map((p) => [p, p])]),
        select('account', 'Account', [['', 'All accounts'], ...data.accounts.map((a) => [a.name, a.name])]),
        select('category', 'Category', [['', 'All categories'], [NONE, '— Not categorized —'], ...cats.map((c) => [c.name, c.name])]),
        h('label', { class: 'field', style: { flex: '1 1 220px' } }, h('span', null, 'Search'), search)),
      summary,
      tableHost));
  if (ctx.canWrite) {
    root.append(h('details', { class: 'card' },
      h('summary', null, 'Add a transaction by hand (cash spending, salary into a bank you don’t import)'),
      h('div', { style: { marginTop: '.75rem' } }, handEntryForm(ctx, { onAdded: drawTable }))));
  }

  function filtered() {
    const q = st.q.trim().toLowerCase();
    return data.transactions.filter((t) => {
      if (st.period && labelFor(t, settings) !== st.period) return false;
      if (st.account && t.account !== st.account) return false;
      if (st.category === NONE ? t.category : st.category && t.category !== st.category) return false;
      if (q && !`${t.description} ${t.note} ${t.ref} ${t.category}`.toLowerCase().includes(q)) return false;
      return true;
    }).sort((a, b) => momentOf(b) - momentOf(a) || (b.row || 0) - (a.row || 0));
  }

  function categoryCell(t) {
    if (!ctx.canWrite) return t.category || h('span', { class: 'tag warn' }, 'none');
    const other = otherWallet(t, data.transactions);
    if (t.source === SIDE_SOURCE || t.source === MOVE_SOURCE) return h('span', { class: 'muted small' }, `Moved ${t.flow === 'In' ? 'from' : 'to'} ${other || 'another wallet'}`);
    const select = categorySelect(ctx, { value: t.category, blank: '—', label: `Category for ${t.description}`, flow: t.flow, onChange: async (category) => {
      // A move has a row on the other wallet: a new category takes that row away again.
      if (sidesOf(t, data.transactions).length) {
        try { await ctx.unlinkMove(t); } catch (e) { ctx.onError(e, 'Could not change it'); drawTable(); return; }
      }
      t.category = category;
      t.by = category ? 'you' : '';
      ctx.queueUpdate({ id: t.id, category, by: t.by });
      drawTable();
    } });
    const account = data.accounts.find((a) => a.name === t.account);
    const others = walletsOf(data).filter((a) => a !== account);
    if (t.category !== transferCategory(data.categories) || !isWallet(account) || !others.length) return select;
    const word = t.flow === 'Out' ? 'to' : 'from';
    return h('div', { class: 'two-selects' }, select,
      h('select', { class: 'input', 'aria-label': `Wallet this moved ${word}`, onchange: async (e) => {
        const wallet = e.target.value;
        e.target.disabled = true;
        try {
          if (wallet) await moveLine(ctx, t, wallet);
          else await ctx.unlinkMove(t);
        } catch (err) { ctx.onError(err, 'Could not save the move'); }
        drawTable();
      } },
      h('option', { value: '' }, `${word} an account not tracked here`),
      others.map((a) => h('option', { value: a.name, selected: a.name === other }, `${word} ${a.name}`))));
  }

  async function remove(t) {
    const sides = sidesOf(t, data.transactions);
    const ok = await confirmDialog({ title: 'Delete this?', message: `${fmtDate(t.date)}, ${t.account}: ${t.description}, ${money(t.amount)}.${sides.length ? ' Both sides of the move are deleted.' : ''}`, okText: 'Delete', danger: true });
    if (!ok) return;
    try {
      await ctx.removeTransactions([t, ...sides].map((x) => x.id));
      toast('Deleted.');
    } catch (e) { ctx.onError(e, 'Could not delete it'); }
    drawTable();
  }

  function drawTable() {
    const list = filtered();
    let out = 0, inn = 0;
    for (const t of list) { if (t.flow === 'In') inn += t.amount; else out += t.amount; }
    summary.textContent = `${list.length} transaction${list.length === 1 ? '' : 's'} · ${money(round2(out))} out · ${money(round2(inn))} in${list.length > LIMIT ? ` · showing the latest ${LIMIT}` : ''}`;
    clear(tableHost);
    if (!list.length) { tableHost.append(h('p', { class: 'muted' }, 'No transactions match.')); return; }
    tableHost.append(h('div', { class: 'table-wrap' }, h('table', null,
      h('thead', null, h('tr', null, h('th', null, 'Date'), h('th', null, 'Account'), h('th', null, 'Description'), h('th', { class: 'num' }, 'Amount'), h('th', null, 'Category'), h('th', null, 'By'))),
      h('tbody', null, list.slice(0, LIMIT).map((t) => h('tr', null,
        h('td', { class: 'nowrap' }, fmtDate(t.date)),
        h('td', null, t.account),
        h('td', { class: 'desc' }, t.description,
          t.note || t.ref || t.matchId ? h('span', { class: 'sub' }, [t.note, t.ref && `Ref ${t.ref}`, t.matchId && (isMoveId(t.matchId) ? `↔ ${otherWallet(t, data.transactions)}` : '↔ matched payment')].filter(Boolean).join(' · ')) : null),
        h('td', { class: 'num' }, h('span', { class: t.flow === 'In' ? 'flow-in' : 'flow-out' }, money(t.amount))),
        h('td', null, categoryCell(t)),
        h('td', { class: 'muted small' }, t.by || '',
          ctx.canWrite && (t.source === HAND_SOURCE || t.source === MOVE_SOURCE)
            ? h('button', { class: 'btn small ghost danger', 'aria-label': `Delete ${t.description}`, onclick: () => remove(t) }, 'Delete') : null)))))));
  }

  drawTable();
}
