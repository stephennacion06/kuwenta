// Transactions: the whole ledger, filterable, with inline category changes and a form for
// lines no statement covers (cash spending, salary into a bank you don't import).
import { h, clear, money, fmtDate, toast, todayISO, round2, shortHash, debounce } from '../util.js';
import { labelFor } from '../budget.js';
import { sortPeriods } from '../periods.js';
import { GROUP_ORDER } from '../categories.js';

const LIMIT = 400;
const NONE = '__none__';

export function renderTransactions(root, ctx) {
  const st = ctx.ui.tx || (ctx.ui.tx = { period: '', account: '', category: '', q: '' });
  const data = ctx.data;
  const settings = data.settings;
  const cats = [...data.categories].sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group));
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
      h('p', { class: 'muted' }, ctx.mode === 'google' ? 'Everything in the Transactions tab of your sheet. To delete a line, delete its row there.' : 'Everything imported so far.')),
      ctx.mode === 'google' && data.spreadsheetId ? h('a', { class: 'btn', href: `https://docs.google.com/spreadsheets/d/${encodeURIComponent(data.spreadsheetId)}/edit`, target: '_blank', rel: 'noopener noreferrer' }, 'Open the sheet ↗') : null),
    h('section', { class: 'card' },
      h('div', { class: 'row', style: { alignItems: 'flex-end', marginBottom: '.75rem' } },
        select('period', 'Pay period', [['', 'All periods'], ...periods.map((p) => [p, p])]),
        select('account', 'Account', [['', 'All accounts'], ...data.accounts.map((a) => [a.name, a.name])]),
        select('category', 'Category', [['', 'All categories'], [NONE, '— Not categorized —'], ...cats.map((c) => [c.name, c.name])]),
        h('label', { class: 'field', style: { flex: '1 1 220px' } }, h('span', null, 'Search'), search)),
      summary,
      tableHost),
    ctx.canWrite ? addForm() : null);

  function filtered() {
    const q = st.q.trim().toLowerCase();
    return data.transactions.filter((t) => {
      if (st.period && labelFor(t, settings) !== st.period) return false;
      if (st.account && t.account !== st.account) return false;
      if (st.category === NONE ? t.category : st.category && t.category !== st.category) return false;
      if (q && !`${t.description} ${t.note} ${t.ref} ${t.category}`.toLowerCase().includes(q)) return false;
      return true;
    }).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : (b.row || 0) - (a.row || 0)));
  }

  function categoryCell(t) {
    if (!ctx.canWrite) return t.category || h('span', { class: 'tag warn' }, 'none');
    return h('select', { class: 'input', 'aria-label': `Category for ${t.description}`, onchange: (e) => {
      t.category = e.target.value;
      t.by = t.category ? 'you' : '';
      ctx.queueUpdate({ id: t.id, category: t.category, by: t.by });
    } },
    h('option', { value: '' }, '—'),
    cats.map((c) => h('option', { value: c.name, selected: c.name === t.category }, c.name)));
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
          t.note || t.ref || t.matchId ? h('span', { class: 'sub' }, [t.note, t.ref && `Ref ${t.ref}`, t.matchId && '↔ matched payment'].filter(Boolean).join(' · ')) : null),
        h('td', { class: 'num' }, h('span', { class: t.flow === 'In' ? 'flow-in' : 'flow-out' }, money(t.amount))),
        h('td', null, categoryCell(t)),
        h('td', { class: 'muted small' }, t.by || '')))))));
  }

  function addForm() {
    const date = h('input', { class: 'input', type: 'date', value: todayISO(), required: true });
    const account = h('select', { class: 'input' }, data.accounts.map((a) => h('option', { value: a.name, selected: /cash/i.test(a.type) }, a.name)));
    const desc = h('input', { class: 'input', placeholder: 'e.g. Salary, Market, Taxi', style: { minWidth: '220px' } });
    const amount = h('input', { class: 'input', type: 'number', min: '0.01', step: '0.01', placeholder: '0.00', style: { width: '9rem' } });
    const flow = h('select', { class: 'input' }, h('option', { value: 'Out' }, 'Money out'), h('option', { value: 'In' }, 'Money in'));
    const category = h('select', { class: 'input' }, h('option', { value: '' }, 'Categorize later'), cats.map((c) => h('option', { value: c.name }, c.name)));
    const add = h('button', { class: 'btn primary', onclick: async () => {
      const amt = round2(Number(amount.value));
      if (!date.value || !desc.value.trim() || !(amt > 0) || !account.value) { toast('Fill in the date, account, description and an amount above zero.', 'error'); return; }
      const t = {
        date: date.value, account: account.value, description: desc.value.trim(), amount: amt, flow: flow.value,
        category: category.value, note: '', ref: '', matchId: '', by: category.value ? 'you' : '', source: 'Added by hand',
      };
      t.id = `T${shortHash(`manual|${Date.now()}|${Math.random()}`)}`;
      add.disabled = true;
      try {
        await ctx.importTransactions([t]);
        toast(`Added ${t.description}.`, 'good');
        desc.value = ''; amount.value = '';
        drawTable();
      } catch (e) { ctx.onError(e, 'Could not add it'); }
      add.disabled = false;
    } }, 'Add');
    return h('details', { class: 'card' },
      h('summary', null, 'Add a transaction by hand (cash spending, salary into a bank you don’t import)'),
      h('div', { class: 'row', style: { marginTop: '.75rem', alignItems: 'flex-end' } },
        h('label', { class: 'field' }, h('span', null, 'Date'), date),
        h('label', { class: 'field' }, h('span', null, 'Account'), account),
        h('label', { class: 'field' }, h('span', null, 'Description'), desc),
        h('label', { class: 'field' }, h('span', null, 'Amount'), amount),
        h('label', { class: 'field' }, h('span', null, 'Flow'), flow),
        h('label', { class: 'field' }, h('span', null, 'Category'), category),
        add));
  }

  drawTable();
}
