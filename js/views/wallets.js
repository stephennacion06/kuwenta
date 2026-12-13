// Wallets: what you have right now in GCash, cash and bank. Count your money, see what went
// unrecorded since the last count, and move money between your own wallets.
import { h, clear, money, fmtDate, fmtWhen, toast, todayISO, nowTime, round2, shortHash, momentOf, daysBetween, confirmDialog } from '../util.js';
import { TABS } from '../google/schema.js';
import { HAND_SOURCE, walletsOf, isCash, isByHand, isUsualFee, moneyOnHand, expectedAt, moveRows, otherWallet, timeBetween } from '../wallets.js';
import { formDialog, categorySelect, handEntryForm, whenPicker } from './parts.js';

const WHERE = { 'E-wallet': 'the balance in the app', 'Bank': 'the balance in the bank’s app', 'Cash': 'everything in your pocket and at home' };
const WALLET_TYPES = ['Bank', 'E-wallet', 'Cash', 'Other'];
const newId = (letter, what) => `${letter}${shortHash(`${what}|${Date.now()}|${Math.random()}`)}`;

export function renderWallets(root, ctx) {
  const area = { balances: null, count: null, move: null, spend: null, history: null };
  const typedIn = new Map(); // amounts counted but not saved yet, kept while other figures change
  let countedAt = ''; // '' = now
  let showCounts = false;

  function draw() {
    clear(root);
    const started = moneyOnHand(ctx.data).counted.length > 0;
    const jump = (name, text) => h('button', { class: 'btn', onclick: () => {
      area[name].scrollIntoView({ block: 'start' });
      area[name].querySelector('[data-first], input')?.focus({ preventScroll: true });
    } }, text);
    root.append(h('div', { class: 'page-head' },
      h('div', null,
        h('h1', null, 'Wallets'),
        h('p', { class: 'muted' }, 'What you have right now: your last count, plus everything recorded since.')),
      started && ctx.canWrite ? h('div', { class: 'row' }, jump('spend', 'Add spending'), jump('move', 'Move money'), jump('count', 'Count again')) : null));

    if (!ctx.data.hasWallets) { root.append(addTabCard()); return; }
    for (const name of Object.keys(area)) root.append(area[name] = h('div', { class: 'area' }));
    update();
    if (!ctx.canWrite) return;
    area.move.append(moveCard());
    area.spend.append(spendCard());
  }

  // Everything that depends on the figures. The other forms stay as they are, so you can add
  // several things in a row.
  function update() {
    const hand = moneyOnHand(ctx.data);
    const started = hand.counted.length > 0;
    clear(area.balances);
    if (started) {
      area.balances.append(totalCard(hand), h('div', { class: 'wallets' }, hand.states.map(walletCard)));
      if (hand.differences.length) area.balances.append(differencesCard(hand.differences));
    }
    clear(area.count);
    if (ctx.canWrite) area.count.append(countCard(started));
    clear(area.history);
    if (started) area.history.append(historyCard(hand.states));
  }

  // A sheet connected before wallets existed: one click adds the tab.
  function addTabCard() {
    const add = h('button', { class: 'btn primary', onclick: async () => {
      add.disabled = true;
      add.textContent = 'Adding…';
      try {
        await ctx.rebuildSheet();
        toast(`Your sheet now has a “${TABS.wallets}” tab.`, 'good', 6000);
      } catch (e) {
        add.disabled = false;
        add.textContent = 'Try again';
        ctx.onError(e, 'Could not add the tab');
      }
    } }, `Add the ${TABS.wallets} tab to my sheet`);
    return h('section', { class: 'card' },
      h('h2', null, 'Keep track of your money on hand'),
      h('p', null, `This adds one tab, “${TABS.wallets}”, to your sheet: the balance of GCash, cash and any bank account, and every time you counted them. It also refreshes Kuwenta’s own formulas. Your plan and your transactions stay as they are.`),
      ctx.canWrite ? add : h('p', { class: 'muted' }, 'The owner of this sheet has not added it yet.'));
  }

  // ---------------------------------------------------------------- balances
  function totalCard(hand) {
    const missing = hand.states.filter((s) => s.balance == null);
    return h('section', { class: 'card' },
      h('div', { class: 'label muted small' }, 'Money on hand'),
      h('div', { class: 'wallet-total' }, money(hand.total)),
      h('p', { class: 'muted small', style: { margin: 0 } },
        hand.counted.map((s) => `${s.account.name} ${money(s.balance)}`).join(' · '),
        missing.length ? ` · not counted yet: ${missing.map((s) => s.account.name).join(', ')}` : ''));
  }

  function walletCard(s) {
    const { account, last, since, balance } = s;
    const status = !last ? h('span', { class: 'tag' }, 'not counted yet')
      : balance < 0 ? h('span', { class: 'tag bad' }, '▲ Below zero')
        : last.diff == null ? h('span', { class: 'tag accent' }, 'Starting point')
          : last.diff === 0 ? h('span', { class: 'tag good' }, `✓ Matched ${fmtDate(last.check.date, { year: false })}`)
            : h('span', { class: 'tag warn' }, `● ${money(Math.abs(last.diff))} not explained`);
    const lines = [...since.lines].sort((a, b) => momentOf(b) - momentOf(a));
    return h('section', { class: 'card' },
      h('div', { class: 'row between' }, h('h3', { style: { margin: 0 } }, account.name), status),
      h('div', { class: 'wallet-value' }, balance == null ? '—' : money(balance)),
      h('p', { class: 'muted small', style: { margin: 0 } }, !last ? (ctx.canWrite ? 'Count it below to start.' : 'The owner of this sheet has not counted it yet.')
        : `Counted ${money(last.check.amount)} on ${fmtWhen(last.check, { year: false })}.${lines.length ? ` Since then ${money(since.in)} in and ${money(since.out)} out.` : ' Nothing recorded since.'}`),
      balance < 0 ? h('p', { class: 'small', style: { margin: '.4rem 0 0' } }, 'More went out than came in, so a move or cash-in into this wallet is missing.') : null,
      last && lines.length ? h('details', { style: { marginTop: '.5rem' } },
        h('summary', null, `${lines.length} recorded since`),
        h('ul', { class: 'ledger' }, lines.slice(0, 12).map((t) => {
          const other = otherWallet(t, ctx.data.transactions);
          return h('li', null,
            h('span', { class: 'muted nowrap' }, fmtDate(t.date, { year: false })),
            h('span', null, t.description, h('span', { class: 'muted' }, other ? ` ↔ ${other}` : t.category ? ` · ${t.category}` : ' · no category yet')),
            h('span', { class: ['num', t.flow === 'In' ? 'flow-in' : 'flow-out'] }, money(t.amount)));
        })),
        h('button', { class: 'btn small ghost', onclick: () => { ctx.ui.tx = { period: '', account: account.name, category: '', q: '' }; ctx.navigate('transactions'); } }, `All ${account.name} transactions →`)) : null);
  }

  // ---------------------------------------------------------------- differences
  function differencesCard(list) {
    return h('section', { class: 'card' },
      h('h2', null, 'Not explained yet'),
      h('p', { class: 'muted small' }, 'Your count and your records disagree. Import or add what is missing, then record the rest in one go so the budget includes it.'),
      h('div', { class: 'stack' }, list.slice(0, 6).map(differenceRow)),
      list.length > 6 ? h('p', { class: 'muted small', style: { margin: '.75rem 0 0' } }, `${list.length - 6} older differences are in “All counts” below.`) : null);
  }

  function differenceRow({ account, check, prev, expected, diff }) {
    const short = diff < 0;
    const span = `${fmtWhen(prev, { year: false })} to ${fmtWhen(check, { year: false })}`;
    const text = h('div', null,
      h('b', null, `${account.name}: ${money(Math.abs(diff))} ${short ? 'less' : 'more'} than recorded`),
      h('div', { class: 'muted small' }, `${span}. You counted ${money(check.amount)}; the records say ${money(expected)}. ${short ? 'Some spending was not written down.' : 'Money came in that was not written down, or a spending was entered twice.'}`));
    if (!ctx.canWrite) return h('div', { class: 'filecard' }, text);

    const fallback = short ? ctx.data.categories.find((c) => c.kind === 'Expense' && /unplanned|^other\b/i.test(c.name))?.name || '' : '';
    let category = fallback;
    const date = h('input', { class: 'input', type: 'date', value: check.date, min: prev.date, max: check.date });
    const desc = h('input', { class: 'input', placeholder: short ? 'e.g. Taxi, lunch' : 'e.g. Cash gift' });
    const amount = h('input', { class: 'input', type: 'number', min: '0.01', step: '0.01', inputmode: 'decimal', value: String(Math.abs(diff)), style: { width: '8.5rem' } });
    const save = h('button', { class: 'btn primary', onclick: async () => {
      const amt = round2(Number(amount.value));
      if (!(amt > 0)) { toast('Type an amount above zero.', 'error'); return; }
      if (!(date.value >= prev.date && date.value <= check.date)) { toast(`Pick a date from ${fmtDate(prev.date)} to ${fmtDate(check.date)}.`, 'error'); return; }
      save.disabled = true;
      try {
        await ctx.importTransactions([{
          id: newId('T', 'difference'), date: date.value, time: timeBetween(date.value, prev, check), account: account.name,
          description: desc.value.trim() || `Not written down, ${fmtDate(prev.date, { year: false })} to ${fmtDate(check.date, { year: false })}`,
          amount: amt, flow: short ? 'Out' : 'In', category, note: '', ref: '', matchId: '', by: category ? 'you' : '', source: HAND_SOURCE,
        }]);
        toast(`Recorded ${money(amt)}.`, 'good');
        update();
      } catch (e) { save.disabled = false; ctx.onError(e, 'Could not record it'); }
    } }, 'Record');
    const form = h('div', { class: 'row', style: { alignItems: 'flex-end' } },
      h('label', { class: 'field' }, h('span', null, 'Date'), date),
      h('label', { class: 'field', style: { flex: '1 1 160px' } }, h('span', null, short ? 'What for (if you remember)' : 'From where'), desc),
      h('label', { class: 'field' }, h('span', null, 'Amount'), amount),
      h('label', { class: 'field' }, h('span', null, 'Category'), categorySelect(ctx, { value: fallback, blank: 'Categorize later', label: 'Category', flow: short ? 'Out' : 'In', onChange: (v) => { category = v; } })),
      save);
    if (account.parser === 'manual') return h('div', { class: 'filecard' }, text, form);
    // A wallet with statements: its history has the real lines, so that comes first.
    return h('div', { class: 'filecard' }, text,
      h('div', { class: 'row' }, h('a', { class: 'btn primary', href: '#/import' }, `Import its history up to ${fmtDate(check.date, { year: false })}`), h('span', { class: 'muted small' }, 'This usually explains it.')),
      h('details', null, h('summary', null, 'Or record it by hand'), h('div', { style: { marginTop: '.5rem' } }, form)));
  }

  // ---------------------------------------------------------------- counting
  function countCard(started) {
    const at = h('input', { class: 'input', type: 'datetime-local', value: countedAt || `${todayISO()}T${nowTime()}` });
    const when = () => { // until you pick a time, "now" is the moment you press Save
      const [date, time] = countedAt ? countedAt.split('T') : [todayISO(), nowTime()];
      return { date, time: (time || '').slice(0, 5) };
    };
    const total = h('div', { class: 'num' });
    const wallets = walletsOf(ctx.data);
    const where = (account) => (isCash(account) && wallets.filter(isCash).length > 1 ? '' : WHERE[account.type]);
    const rows = wallets.map((account) => {
      const says = h('div', { class: 'says' });
      const input = h('input', { class: 'input', type: 'number', min: '0', step: '0.01', inputmode: 'decimal', placeholder: '0.00', 'aria-label': `What you have in ${account.name}`, value: typedIn.get(account.name) || '', oninput: () => { typedIn.set(account.name, input.value); refresh(); } });
      const el = h('div', { class: 'count-row' },
        h('div', null, h('b', null, account.name), where(account) ? h('div', { class: 'muted small' }, where(account)) : null),
        input, says);
      return { account, input, says, el };
    });
    const typed = (r) => (r.input.value.trim() === '' ? null : round2(Number(r.input.value)));
    function refresh() {
      const moment = momentOf(when());
      let sum = 0;
      for (const r of rows) {
        const expected = Number.isFinite(moment) ? expectedAt(ctx.data, r.account.name, moment) : null;
        const value = typed(r);
        const d = value == null || expected == null ? null : round2(value - expected);
        r.says.textContent = expected == null ? (value == null ? '' : 'Starting point')
          : d === 0 ? '✓ Matches your records'
            : `Records say ${money(expected)}.${d == null ? '' : ` You have ${money(Math.abs(d))} ${d < 0 ? 'less' : 'more'}.`}`;
        sum += value || 0;
      }
      total.textContent = money(round2(sum));
    }
    at.addEventListener('change', () => { countedAt = at.value; refresh(); });

    const save = h('button', { class: 'btn primary', onclick: async () => {
      const filled = rows.filter((r) => typed(r) != null);
      const moment = when();
      if (!filled.length) { toast('Type what you have in at least one wallet.', 'error'); return; }
      if (filled.some((r) => !(typed(r) >= 0))) { toast('Amounts cannot be below zero.', 'error'); return; }
      if (momentOf(moment) > momentOf({ date: todayISO(), time: nowTime() })) { toast('Pick a date and time that is not in the future.', 'error'); return; }
      save.disabled = true;
      try {
        await ctx.addChecks(filled.map((r) => ({ id: newId('C', r.account.name), ...moment, account: r.account.name, amount: typed(r), note: '' })));
        const off = moneyOnHand(ctx.data).differences.filter((d) => filled.some((r) => r.account === d.account) && momentOf(d.check) === momentOf(moment));
        if (off.length) toast(`Saved. ${off.map((d) => d.account.name).join(' and ')} did not match; see “Not explained yet”.`, 'info', 6000);
        else toast(started ? 'Saved. Your records match.' : 'Saved. Your records start from here.', 'good', 5000);
        typedIn.clear();
        countedAt = '';
        draw();
        window.scrollTo({ top: 0 });
      } catch (e) { save.disabled = false; ctx.onError(e, 'Could not save the count'); }
    } }, 'Save this count');

    refresh();
    return h('section', { class: 'card' },
      h('h2', null, started ? 'Count again' : 'Count your money'),
      h('p', { class: 'muted small' }, started ? 'Do this once a week or on payday. Fill in only the wallets you checked.'
        : 'Type what you have in each wallet now. This is the starting point: from here on, Kuwenta adds and subtracts what you record, and the next count shows what was missed.'),
      rows.map((r) => r.el),
      h('div', { class: 'count-row total' }, h('b', null, 'Total'), total),
      h('div', { class: 'row', style: { marginTop: '.75rem', alignItems: 'flex-end' } },
        h('label', { class: 'field' }, h('span', null, 'Counted on'), at),
        save,
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn', onclick: addWallet }, '+ Add a wallet')));
  }

  async function addWallet() {
    const name = h('input', { class: 'input', autocomplete: 'off', placeholder: 'e.g. BDO Savings, Maya', required: true });
    const type = h('select', { class: 'input' }, WALLET_TYPES.map((t) => h('option', { value: t }, t)));
    const problem = h('p', { class: 'small', style: { margin: 0, color: 'var(--critical-text)' } });
    const added = await formDialog({
      title: 'Add a wallet',
      okText: 'Add',
      body: [
        h('p', { class: 'muted small', style: { margin: 0 } }, 'Anywhere you keep money you can spend: a savings account, another e-wallet, an envelope at home.'),
        h('label', { class: 'field' }, h('span', null, 'Name'), name),
        h('label', { class: 'field' }, h('span', null, 'Type'), type), problem,
      ],
      submit: async () => {
        const account = { name: name.value.trim(), type: type.value, parser: 'manual', notes: '' };
        if (!account.name) return null;
        if (ctx.data.accounts.some((a) => a.name.toLowerCase() === account.name.toLowerCase())) { problem.textContent = `You already have an account named “${account.name}”.`; return null; }
        try { await ctx.addAccount(account); } catch (e) { ctx.onError(e, 'Could not add the wallet'); return null; }
        return account;
      },
    });
    if (added) { toast(`Added ${added.name}. Count it to start.`, 'good'); draw(); }
  }

  // ---------------------------------------------------------------- moving money
  function moveCard() {
    const wallets = walletsOf(ctx.data);
    const cash = wallets.find(isCash);
    const pick = (selected) => h('select', { class: 'input' }, wallets.map((a) => h('option', { value: a.name, selected: a === selected }, a.name)));
    const from = pick(wallets.find((a) => a !== cash));
    const to = pick(cash);
    const num = (width) => h('input', { class: 'input', type: 'number', min: '0', step: '0.01', inputmode: 'decimal', placeholder: '0.00', style: { width } });
    const amount = num('9rem'), fee = num('7rem');
    const date = h('input', { class: 'input', type: 'date', value: todayISO(), max: todayISO() });
    const when = whenPicker(ctx, { date: () => date.value, wallets: () => [from.value, to.value] });
    for (const el of [date, from, to]) el.addEventListener('change', when.refresh);

    const save = h('button', { class: 'btn primary', onclick: async () => {
      const amt = round2(Number(amount.value)), f = round2(Number(fee.value) || 0);
      if (from.value === to.value) { toast('Pick two different wallets.', 'error'); return; }
      if (!(amt > 0) || f < 0 || !date.value) { toast('Type the amount you moved and the date.', 'error'); return; }
      // An imported statement may already show this: use that line instead of adding another.
      const off = (t) => Math.abs(round2(t.amount - amt - f));
      const line = ctx.data.transactions
        .filter((t) => t.account === from.value && t.flow === 'Out' && !t.matchId && !isByHand(t) && Math.abs(daysBetween(t.date, date.value)) <= 2
          && (t.amount === amt || off(t) === 0 || isUsualFee(round2(t.amount - amt))))
        .sort((a, b) => off(a) - off(b))[0];
      let same = false;
      if (line) {
        same = await confirmDialog({ title: 'Is this the same move?', message: `${from.value} already shows ${money(line.amount)} out on ${fmtDate(line.date)}: “${line.description}”.`, okText: 'Yes, use that line', otherText: 'No, add another' });
        if (!same) return;
      }
      save.disabled = true;
      try {
        if (same === true) await ctx.linkMove(line, to.value, amt);
        else await ctx.importTransactions(moveRows({ date: date.value, time: when.time(), from: from.value, to: to.value, amount: amt, fee: f, categories: ctx.data.categories }, `${Date.now()}|${Math.random()}`));
        toast(`Moved ${money(amt)} from ${from.value} to ${to.value}.`, 'good');
        draw();
      } catch (e) { save.disabled = false; ctx.onError(e, 'Could not save the move'); }
    } }, 'Save move');

    return h('section', { class: 'card' },
      h('h2', null, 'Move money between wallets'),
      h('p', { class: 'muted small' }, 'An ATM withdrawal, GCash to your bank, a cash-in. Moves are not spending; only the fee is. If you import this wallet’s statement later, the same line is recognised and skipped.'),
      wallets.length < 2 ? h('p', { class: 'muted' }, 'Add a second wallet first.') : h('div', { class: 'row', style: { alignItems: 'flex-end' } },
        h('label', { class: 'field' }, h('span', null, 'From'), from),
        h('label', { class: 'field' }, h('span', null, 'To'), to),
        h('label', { class: 'field' }, h('span', null, 'Amount that arrived'), amount),
        h('label', { class: 'field' }, h('span', null, 'Fee, if any'), fee),
        h('label', { class: 'field' }, h('span', null, 'Date'), date),
        when.el,
        save));
  }

  function spendCard() {
    const cash = walletsOf(ctx.data).find(isCash);
    return h('section', { class: 'card' },
      h('h2', null, 'Add spending or income by hand'),
      h('p', { class: 'muted small' }, 'For cash, and anything no statement shows. Small things can wait for the next count; write down the big ones.'),
      handEntryForm(ctx, { account: cash?.name, onAdded: update }));
  }

  // ---------------------------------------------------------------- history
  function historyCard(states) {
    const all = states.flatMap((s) => s.checks).sort((a, b) => momentOf(b.check) - momentOf(a.check));
    return h('details', { class: 'card', open: showCounts, ontoggle: (e) => { showCounts = e.target.open; } },
      h('summary', null, `All counts (${all.length})`),
      h('div', { class: 'table-wrap', style: { marginTop: '.75rem' } }, h('table', null,
        h('thead', null, h('tr', null, h('th', null, 'Counted on'), h('th', null, 'Wallet'), h('th', { class: 'num' }, 'Counted'), h('th', { class: 'num' }, 'Records said'), h('th', { class: 'num' }, 'Difference'), h('th', null, 'Note'), ctx.canWrite ? h('th', null, '') : null)),
        h('tbody', null, all.map(({ account, check, prev, expected, diff }) => h('tr', null,
          h('td', { class: 'nowrap' }, fmtWhen(check)),
          h('td', null, account.name),
          h('td', { class: 'num' }, money(check.amount)),
          h('td', { class: 'num' }, expected == null ? '—' : money(expected)),
          h('td', { class: 'num' }, diff == null ? 'starting point' : diff === 0 ? '✓' : money(diff, { sign: true })),
          h('td', { class: 'muted small' }, check.note || ''),
          ctx.canWrite ? h('td', null, /^K\d+$/.test(check.id) ? h('span', { class: 'muted small' }, 'typed in the sheet') : h('button', { class: 'btn small ghost danger', 'aria-label': `Delete the ${account.name} count of ${fmtWhen(check)}`, onclick: async (e) => {
            const btn = e.currentTarget;
            const after = prev ? 'The balance is then worked out from the counts that are left.'
              : all.some((c) => c.account === account && c.check !== check) ? 'The next count becomes the starting point.'
                : `${account.name} then has no balance until you count it again.`;
            if (!(await confirmDialog({ title: 'Delete this count?', message: `${account.name}, ${fmtWhen(check)}: ${money(check.amount)}. ${after}`, okText: 'Delete', danger: true }))) return;
            btn.disabled = true;
            try { await ctx.removeChecks([check.id]); draw(); } catch (err) { btn.disabled = false; ctx.onError(err, 'Could not delete it'); }
          } }, 'Delete')) : null))))));
  }

  draw();
}
