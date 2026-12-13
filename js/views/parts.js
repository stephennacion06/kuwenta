// Pieces several screens share: the category picker with "+ New category", adding a transaction
// by hand, and moving a statement line to another wallet.
import { h, clear, money, toast, todayISO, round2, shortHash, momentOf, fmtTime } from '../util.js';
import { GROUP_ORDER, KINDS, KIND_LABEL, makeCategory, unusedPlanColumns, stripIcon } from '../categories.js';
import { HAND_SOURCE, guessArrived, timeByHand, feeCategory, isCash, isMoveId } from '../wallets.js';

// A dialog with your own fields. `submit` returns the result, or null to keep it open.
export function formDialog({ title, okText, body, submit }) {
  return new Promise((resolve) => {
    let result = null;
    const ok = h('button', { type: 'submit', class: 'btn primary' }, okText);
    const dlg = h('dialog', { class: 'dialog' }, h('form', { class: 'dialog-body', onsubmit: async (e) => {
      e.preventDefault();
      if (ok.disabled) return;
      ok.disabled = true;
      try { result = await submit(); } finally { ok.disabled = false; }
      if (result != null) dlg.close();
    } },
    h('h3', null, title),
    body,
    h('div', { class: 'row end' },
      h('button', { type: 'button', class: 'btn ghost', onclick: () => dlg.close() }, 'Cancel'),
      ok)));
    dlg.addEventListener('close', () => { dlg.remove(); resolve(result); });
    document.body.append(dlg);
    dlg.showModal();
  });
}

// ---------------------------------------------------------------- categories
const NEW = '__new__';

export const sortedCategories = (data) => [...data.categories].sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group));

// Asks for a name and what kind of money it is, saves it, and resolves with its name (or null).
export function newCategoryDialog(ctx, { flow = 'Out' } = {}) {
  const data = ctx.data;
  const name = h('input', { class: 'input', autocomplete: 'off', placeholder: 'e.g. Gifts, Medicine', required: true });
  const kind = h('select', { class: 'input' }, KINDS.map((k) => h('option', { value: k, selected: k === (flow === 'In' ? 'Income' : 'Expense') }, KIND_LABEL[k])));
  const hint = h('p', { class: 'muted small', style: { margin: 0 } });
  const free = unusedPlanColumns(data);
  const taken = () => data.categories.find((c) => c.name.toLowerCase() === stripIcon(name.value).toLowerCase());
  const refresh = () => {
    const c = makeCategory(name.value, kind.value, data);
    hint.textContent = !c.name ? ''
      : taken() ? `You already have “${taken().name}”.`
        : c.planHeader ? `Linked to the “${c.planHeader}” column of your plan.`
          : kind.value === 'Transfer' ? 'Moves between your own accounts are left out of the budget.'
            : `Not in your plan yet, so it shows as “Not in plan”. To budget for it, add a column with this name to “${data.settings.planTab}”, then use Settings → Rebuild formulas.`;
  };
  name.addEventListener('input', refresh);
  kind.addEventListener('change', refresh);
  return formDialog({
    title: 'New category',
    okText: 'Add category',
    body: [
      h('label', { class: 'field' }, h('span', null, 'Name'), name),
      free.length ? h('div', { class: 'row', style: { gap: '.4rem' } }, h('span', { class: 'muted small' }, 'In your plan, not used yet:'),
        free.slice(0, 8).map((c) => h('button', { type: 'button', class: 'chip', onclick: () => { name.value = c.name; kind.value = c.kind; refresh(); } }, c.name))) : null,
      h('label', { class: 'field' }, h('span', null, 'What is it?'), kind),
      hint,
    ],
    submit: async () => {
      const c = makeCategory(name.value, kind.value, data);
      if (!c.name || taken()) { refresh(); name.focus(); return null; }
      try { await ctx.addCategory(c); } catch (e) { ctx.onError(e, 'Could not add the category'); return null; }
      for (const list of document.querySelectorAll('select[data-cats]')) list.insertBefore(h('option', { value: c.name }, c.name), list.lastChild);
      toast(`Added “${c.name}”.`, 'good');
      return c.name;
    },
  });
}

export function categorySelect(ctx, { value = '', blank, label, flow, onChange }) {
  const select = h('select', { class: 'input', 'aria-label': label, dataset: { cats: '' }, onchange: async () => {
    if (select.value === NEW) {
      select.value = value;
      const name = await newCategoryDialog(ctx, { flow });
      if (!name) return;
      select.value = name;
    }
    value = select.value;
    onChange(value);
  } },
  h('option', { value: '' }, blank),
  sortedCategories(ctx.data).map((c) => h('option', { value: c.name, selected: c.name === value }, c.name)),
  h('option', { value: NEW }, '+ New category…'));
  return select;
}

// ---------------------------------------------------------------- wallets

// On a day you also counted, the balance depends on which came first, so ask.
export function whenPicker(ctx, { date, wallets }) {
  const el = h('label', { class: 'field' });
  let before = false;
  const counts = () => (ctx.data.checks || []).filter((c) => c.date === date() && wallets().includes(c.account)).sort((a, b) => momentOf(a) - momentOf(b));
  const refresh = () => {
    const last = counts().pop();
    el.hidden = !last;
    if (!last) return;
    before = date() !== todayISO(); // today: you are probably adding something new
    const option = (v, text) => h('option', { value: v, selected: before === (v === 'before') }, text);
    clear(el).append(h('span', null, `You counted ${last.time ? `at ${fmtTime(last.time)}` : 'that day'}. This was…`),
      h('select', { class: 'input', onchange: (e) => { before = e.target.value === 'before'; } }, option('after', 'after that count'), option('before', 'before that count')));
  };
  refresh();
  return { el, refresh, time: () => timeByHand(date(), counts(), before) };
}

// Records that a statement line went to (or came from) another wallet. Amounts that may include
// a fee (anything but round hundreds) ask how much arrived. Resolves false if cancelled.
export async function moveLine(ctx, t, wallet) {
  let other;
  const guess = guessArrived(t.amount);
  if (t.flow === 'Out' && t.amount % 100) {
    const input = h('input', { class: 'input', type: 'number', min: '0.01', max: String(t.amount), step: '0.01', value: String(guess), required: true });
    const fee = h('p', { class: 'muted small', style: { margin: 0 } });
    const cash = isCash(ctx.data.accounts.find((a) => a.name === wallet));
    const feeName = feeCategory(ctx.data.categories);
    const refresh = () => {
      const rest = round2(t.amount - Number(input.value));
      fee.textContent = rest > 0 ? `The other ${money(rest)} is saved as a fee${feeName ? ` (${feeName})` : ''}.` : 'No fee.';
    };
    input.addEventListener('input', refresh);
    refresh();
    other = await formDialog({
      title: cash ? 'How much cash did you get?' : `How much reached ${wallet}?`,
      okText: 'Save',
      body: [h('p', { class: 'muted small', style: { margin: 0 } }, `${money(t.amount)} left ${t.account}: ${t.description}`), h('label', { class: 'field' }, h('span', null, cash ? 'Cash in hand' : 'Amount that arrived'), input), fee],
      submit: async () => { const v = round2(Number(input.value)); return v > 0 && v <= t.amount ? v : null; },
    });
    if (other == null) return false;
  }
  if (isMoveId(t.matchId)) await ctx.unlinkMove(t); // it was set to another wallet before
  await ctx.linkMove(t, wallet, other);
  return true;
}

// Adds one transaction no statement covers: cash spending, salary into a bank you don't import.
export function handEntryForm(ctx, { account: preset = '', onAdded }) {
  const data = ctx.data;
  let category = '';
  const date = h('input', { class: 'input', type: 'date', value: todayISO(), max: todayISO() });
  const account = h('select', { class: 'input' }, data.accounts.map((a) => h('option', { value: a.name, selected: preset ? a.name === preset : /cash/i.test(a.type) }, a.name)));
  const desc = h('input', { class: 'input', placeholder: 'e.g. Market, Taxi, Salary', dataset: { first: '' } });
  const amount = h('input', { class: 'input', type: 'number', min: '0.01', step: '0.01', inputmode: 'decimal', placeholder: '0.00', style: { width: '8.5rem' } });
  const flow = h('select', { class: 'input' }, h('option', { value: 'Out' }, 'Money out'), h('option', { value: 'In' }, 'Money in'));
  const when = whenPicker(ctx, { date: () => date.value, wallets: () => [account.value] });
  date.addEventListener('change', when.refresh);
  account.addEventListener('change', when.refresh);
  const add = h('button', { class: 'btn primary', onclick: async () => {
    const amt = round2(Number(amount.value));
    if (!date.value || !desc.value.trim() || !(amt > 0) || !account.value) { toast('Fill in the date, description and an amount above zero.', 'error'); return; }
    const t = {
      id: `T${shortHash(`manual|${Date.now()}|${Math.random()}`)}`, date: date.value, time: when.time(), account: account.value, description: desc.value.trim(), amount: amt, flow: flow.value,
      category, note: '', ref: '', matchId: '', by: category ? 'you' : '', source: HAND_SOURCE,
    };
    add.disabled = true;
    try {
      await ctx.importTransactions([t]);
      toast(`Added ${t.description}, ${money(t.amount)}.`, 'good');
      desc.value = ''; amount.value = '';
      onAdded(t);
      when.refresh();
      desc.focus();
    } catch (e) { ctx.onError(e, 'Could not add it'); }
    add.disabled = false;
  } }, 'Add');
  return h('div', { class: 'row', style: { alignItems: 'flex-end' } },
    h('label', { class: 'field' }, h('span', null, 'Date'), date),
    h('label', { class: 'field' }, h('span', null, 'Account'), account),
    h('label', { class: 'field', style: { flex: '1 1 180px' } }, h('span', null, 'What for'), desc),
    h('label', { class: 'field' }, h('span', null, 'Amount'), amount),
    h('label', { class: 'field' }, h('span', null, 'In or out'), flow),
    h('label', { class: 'field' }, h('span', null, 'Category'), categorySelect(ctx, { blank: 'Categorize later', label: 'Category', flow: 'Out', onChange: (v) => { category = v; } })),
    when.el,
    add);
}
