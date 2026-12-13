// Import: drop statements, check what was read, then add only the new lines to your sheet.
// Files are read on this page; nothing is uploaded anywhere.
import { h, clear, money, fmtDate, fmtWhen, toast, todayISO, round2, serialFromISO, isoFromSerial, momentOf, shortHash } from '../util.js';
import { readFile, readCSV, parseText, PasswordNeeded, SOURCE_LABEL } from '../import/index.js';
import { looksLikeCSV } from '../import/csv.js';
import { assignIds, matchCardPayments, bankOfAccount } from '../matcher.js';
import { matchRule, ruleLabel } from '../rules.js';
import { labelFor } from '../budget.js';
import { isWallet, isFromPhone, matchByHand, missingFee, fixFromStatement, asksForWallet } from '../wallets.js';
import { categorySelect } from './parts.js';

const HINTS = [
  ['auto', 'Detect automatically'],
  ['gcash', 'GCash transaction history'],
  ['unionbank', 'UnionBank credit card'],
  ['bdo', 'BDO credit card'],
  ['metrobank', 'Metrobank credit card'],
  ['card', 'Other credit card'],
  ['generic', 'Other statement'],
];

// PDF passwords that worked, kept in this tab's memory only (never stored), so a second
// GCash history in the same session opens without asking again.
const workedPasswords = [];
let seq = 0;

const shiftISO = (iso, days) => isoFromSerial(serialFromISO(iso) + days);

export function renderImport(root, ctx) {
  const st = ctx.ui.imp || (ctx.ui.imp = { files: [], hint: 'auto', review: null, hideOld: true });
  let alive = true;

  function defaultAccount(source) {
    const accts = ctx.data.accounts;
    const direct = accts.find((a) => a.parser === source);
    if (direct) return direct.name;
    const bank = accts.find((a) => /card/i.test(a.type) && bankOfAccount(a) === source);
    return bank ? bank.name : '';
  }

  async function processEntry(entry, password) {
    entry.status = 'reading';
    draw();
    const tries = password != null ? [password] : [undefined, ...workedPasswords];
    for (const pw of tries) {
      try {
        if (entry.text != null) {
          entry.result = looksLikeCSV(entry.text) ? readCSV(entry.text) : parseText(entry.text, entry.hint);
        } else {
          entry.result = await readFile(entry.file, { password: pw, hint: entry.hint });
        }
        if (pw && !workedPasswords.includes(pw)) workedPasswords.push(pw);
        entry.status = 'ready';
        entry.account = entry.account || defaultAccount(entry.result.source);
        break;
      } catch (e) {
        if (e instanceof PasswordNeeded) {
          entry.status = 'password';
          entry.wrong = password != null;
          continue;
        }
        console.error(e);
        entry.status = 'error';
        entry.error = e.message || String(e);
        break;
      }
    }
    st.review = null;
    st.redraw?.();
  }

  function addFiles(list) {
    for (const file of list) {
      const entry = { key: ++seq, name: file.name, size: file.size, file, hint: st.hint, status: 'reading', account: '' };
      st.files.push(entry);
      processEntry(entry);
    }
  }

  function addText(text) {
    if (!text.trim()) return;
    const entry = { key: ++seq, name: 'Pasted text', size: text.length, text, hint: st.hint, status: 'reading', account: '' };
    st.files.push(entry);
    processEntry(entry);
  }

  // The newest balance in a GCash history is as good as counting it yourself. Older ones are
  // left out: the days up to your last count may not be imported yet.
  function closingCount(f) {
    const c = f.result?.meta?.closing;
    if (!c || !ctx.data.hasWallets || !isWallet(ctx.data.accounts.find((a) => a.name === f.account))) return null;
    const count = { id: `C${shortHash(`closing|${f.account}|${c.date}|${c.time}|${c.amount}`)}`, date: c.date, time: c.time, account: f.account, amount: c.amount, note: `from the ${SOURCE_LABEL[f.result.source] || 'statement'}` };
    const counts = ctx.data.checks.filter((x) => x.account === f.account);
    const latest = Math.max(...counts.map(momentOf));
    return counts.some((x) => x.id === count.id) || momentOf(count) < latest - 2 * 1440 ? null : count;
  }
  const keepsClosing = (f) => f.saveClosing ?? f.result.meta.reconciled !== false;

  // ---------------------------------------------------------------- review
  function buildReview() {
    const data = ctx.data;
    const existingIds = new Set(data.transactions.map((t) => t.id));
    const batchIds = new Set();
    const rows = [];
    for (const f of st.files) {
      if (f.status !== 'ready' || !f.account) continue;
      const label = SOURCE_LABEL[f.result.source] || 'Statement';
      const txns = f.result.transactions.map((t) => ({
        date: t.date, time: t.time || '', account: f.account, description: t.description, amount: round2(t.amount), flow: t.flow,
        ref: t.ref || '', category: '', note: '', matchId: '', by: '', source: `${label}, imported ${todayISO()}`,
      }));
      assignIds(txns);
      txns.forEach((t, i) => {
        const src = f.result.transactions[i];
        let status = 'new';
        if (existingIds.has(t.id)) status = 'existing';
        else if (batchIds.has(t.id)) status = 'dup';
        batchIds.add(t.id);
        rows.push({ t, status, include: status === 'new', file: f.name, warn: src.warning || (src.guessed ? 'Money in or out was guessed from the wording. Check the sign.' : '') });
      });
    }
    // Lines you already typed in yourself, or that your phone logged, are left out, not added twice.
    const twins = matchByHand(rows.filter((r) => r.status === 'new').map((r) => r.t), data.transactions);
    for (const r of rows) if (twins.has(r.t)) Object.assign(r, { status: 'hand', include: false, twin: twins.get(r.t) });
    const fresh = rows.filter((r) => r.status === 'new');

    // The other way around: what your phone logged that the statement for those days does not show.
    const seen = new Set([...rows.map((r) => r.t.id), ...[...twins.values()].flatMap((x) => x.rows.map((t) => t.id))]);
    const unseen = new Set();
    for (const f of st.files) {
      if (f.status !== 'ready' || !f.result.transactions.length) continue;
      const at = f.result.transactions.map(momentOf).sort((a, b) => a - b);
      for (const t of data.transactions) {
        if (isFromPhone(t) && t.account === f.account && t.category !== 'Ignore' && !seen.has(t.id) && momentOf(t) >= at[0] && momentOf(t) <= at[at.length - 1]) unseen.add(t);
      }
    }

    // Rules first (they only fill blank categories).
    for (const r of fresh) {
      const rule = matchRule(r.t, ctx.compiled);
      if (!rule || asksForWallet(r.t, rule.category, data)) continue;
      r.t.category = rule.category;
      r.t.by = `rule ${ruleLabel(rule)}`;
      r.rule = rule;
      if (rule.rename) { r.t.note = `Statement text: ${r.t.description}`; r.t.description = rule.rename; }
    }

    // Then pair card payments with the money that paid them (new lines and recent sheet lines).
    let pairs = [];
    const copies = [];
    if (fresh.length) {
      const dates = fresh.map((r) => r.t.date).sort();
      const lo = shiftISO(dates[0], -10), hi = shiftISO(dates[dates.length - 1], 10);
      for (const t of data.transactions) if (!t.matchId && t.date >= lo && t.date <= hi) copies.push({ ...t, orig: t });
      pairs = matchCardPayments([...copies, ...fresh.map((r) => r.t)], data.accounts, data.categories);
      const rowOf = new Map(fresh.map((r) => [r.t, r]));
      for (const p of pairs) for (const side of [p.payer, p.card]) { const r = rowOf.get(side); if (r) r.pair = p; }
    }
    return { rows, pairs, copies, unseen: [...unseen], known: data.transactions.length };
  }

  // What was already recorded takes the statement's date and time, so it falls on the right side
  // of every count, and gets the fee you may not have known about.
  function corrections(rv) {
    const updates = [];
    const fees = [];
    for (const r of rv.rows) {
      if (r.status !== 'hand' || r.include) continue;
      const { rows, fee } = r.twin;
      for (const t of rows) {
        const fix = isFromPhone(t) ? fixFromStatement(t, r.t) : {};
        if (t.date !== r.t.date || (r.t.time && t.time !== r.t.time)) Object.assign(fix, { date: r.t.date, time: r.t.time });
        if (Object.keys(fix).length) updates.push({ id: t.id, ...fix });
      }
      if (fee && !isFromPhone(rows[0])) fees.push(missingFee(rows[0], fee, r.t, ctx.data.categories));
    }
    return { updates, fees };
  }

  async function doImport(button) {
    const rv = st.review;
    const included = new Set(rv.rows.filter((r) => r.include).map((r) => r.t));
    const counts = st.files.filter((f) => f.status === 'ready' && keepsClosing(f)).map(closingCount).filter(Boolean);
    const { updates: existingUpdates, fees } = corrections(rv);
    const recorded = existingUpdates.length + fees.length;
    if (!included.size && !counts.length && !recorded) { toast('Nothing is ticked to import.'); return; }
    const isCopy = (t) => Boolean(t.orig);
    for (const p of rv.pairs) {
      const sides = [p.payer, p.card];
      if (!sides.every((t) => isCopy(t) || included.has(t))) {
        for (const t of sides) {
          if (isCopy(t)) continue;
          t.matchId = '';
          if (t.by === 'matched payment') { t.category = ''; t.by = ''; }
        }
        continue;
      }
      for (const t of sides) {
        if (!isCopy(t)) continue;
        const u = { id: t.id, matchId: t.matchId };
        if (t.category !== t.orig.category) { u.category = t.category; u.by = t.by; }
        existingUpdates.push(u);
      }
    }
    const toAdd = rv.rows.filter((r) => r.include).map((r) => r.t);
    button.disabled = true;
    button.textContent = 'Adding…';
    try {
      await ctx.importTransactions([...toAdd, ...fees], existingUpdates);
      if (counts.length) await ctx.addChecks(counts);
      const auto = toAdd.filter((t) => t.category).length;
      const matched = rv.pairs.filter((p) => included.has(p.payer) || included.has(p.card)).length;
      const updated = !toAdd.length && !counts.length && recorded;
      toast(updated ? `Updated ${updated} recorded line${updated === 1 ? '' : 's'}.` : `Added ${toAdd.length} transaction${toAdd.length === 1 ? '' : 's'}${auto ? `, ${auto} categorized automatically` : ''}${matched ? `, ${matched} card payment${matched === 1 ? '' : 's'} matched` : ''}${counts.length ? `. ${counts.map((c) => `${c.account} counted at ${money(c.amount)}`).join(', ')}` : ''}.`, 'good', 6000);
      st.files = [];
      st.review = null;
      const todo = ctx.data.transactions.filter((t) => !t.category).length;
      ctx.navigate(todo ? 'categorize' : 'dashboard');
    } catch (e) {
      button.disabled = false;
      button.textContent = 'Try again';
      ctx.onError(e, 'Import failed');
      draw(); // if part of it was saved, those lines now show as already in the sheet
    }
  }

  // ---------------------------------------------------------------- UI
  function draw() {
    if (!alive) return;
    clear(root);
    root.append(h('div', { class: 'page-head' }, h('div', null,
      h('h1', null, 'Import statements'),
      h('p', { class: 'muted' }, 'GCash history PDFs, credit card e-statements, CSV exports or pasted text. Files are read on this page and never uploaded.'))));

    const input = h('input', { type: 'file', accept: '.pdf,.csv,.txt,application/pdf,text/csv,text/plain', multiple: true, hidden: true, onchange: (e) => { addFiles([...e.target.files]); e.target.value = ''; } });
    const drop = h('div', { class: 'drop', tabindex: 0, role: 'button', 'aria-label': 'Choose statement files',
      onclick: () => input.click(),
      onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } },
      ondragover: (e) => { e.preventDefault(); drop.classList.add('over'); },
      ondragleave: () => drop.classList.remove('over'),
      ondrop: (e) => { e.preventDefault(); drop.classList.remove('over'); addFiles([...e.dataTransfer.files]); } },
    h('strong', null, 'Drop statements here, or click to choose'),
    h('span', { class: 'muted small' }, 'PDF, CSV or text · several at once is fine'));

    const pasteBox = h('textarea', { class: 'input', placeholder: 'Paste statement lines here, e.g. copied from a PDF or an email alert…' });
    root.append(h('section', { class: 'card' },
      h('div', { class: 'row', style: { marginBottom: '.75rem' } },
        h('label', { class: 'field', style: { minWidth: '260px' } }, h('span', null, 'Statement type'),
          h('select', { class: 'input', onchange: (e) => { st.hint = e.target.value; } }, HINTS.map(([v, l]) => h('option', { value: v, selected: v === st.hint }, l))))),
      drop, input,
      h('details', { style: { marginTop: '.75rem' } }, h('summary', null, 'Paste text instead'),
        h('div', { class: 'stack', style: { marginTop: '.5rem' } }, pasteBox,
          h('button', { class: 'btn', onclick: () => { addText(pasteBox.value); pasteBox.value = ''; } }, 'Read pasted text'))),
      h('details', { style: { marginTop: '.5rem' } }, h('summary', null, 'How to get your statements'),
        h('ul', { class: 'howto' },
          h('li', null, h('b', null, 'GCash: '), 'in the app, open your transaction history and tap “Request transaction history”, pick the dates, and GCash emails you a password-protected PDF within a few minutes. The password is usually your last name in lowercase plus the last 4 digits of your mobile number.'),
          h('li', null, h('b', null, 'Credit cards: '), 'download the e-statement (eSOA) PDF from the bank’s email or online banking. BDO and Metrobank statements are password-protected; Kuwenta asks for the password and uses it only in this tab.'),
          h('li', null, h('b', null, 'Anything else: '), 'a CSV export, or paste the lines as text. Pick the statement type above if detection gets it wrong.')))));

    if (st.files.length) {
      root.append(h('section', { class: 'card' },
        h('div', { class: 'card-head' }, h('h2', null, 'Files'),
          h('button', { class: 'btn small ghost', onclick: () => { st.files = []; st.review = null; draw(); } }, 'Clear all')),
        h('div', { class: 'stack' }, st.files.map(fileCard))));
    }

    const ready = st.files.filter((f) => f.status === 'ready');
    if (ready.length) {
      const missing = ready.filter((f) => !f.account);
      if (missing.length) {
        root.append(h('section', { class: 'card' }, h('p', { class: 'muted', style: { margin: 0 } }, `Choose which account ${missing.length === 1 ? 'this file belongs' : 'these files belong'} to, above, to see the transactions.`)));
      }
      if (st.review?.known !== ctx.data.transactions.length) st.review = buildReview();
      if (st.review.rows.length) root.append(reviewCard());
    }
  }

  function fileCard(f) {
    const remove = h('button', { class: 'btn small ghost', 'aria-label': `Remove ${f.name}`, onclick: () => { st.files = st.files.filter((x) => x !== f); st.review = null; draw(); } }, 'Remove');
    const head = h('div', { class: 'row between' }, h('span', { class: 'fname' }, f.name), remove);
    if (f.status === 'reading') return h('div', { class: 'filecard' }, head, h('div', { class: 'loading', style: { padding: 0 } }, h('span', { class: 'spinner' }), 'Reading…'));
    if (f.status === 'password') {
      const pw = h('input', { class: 'input', type: 'password', autocomplete: 'off', placeholder: 'PDF password', 'aria-label': `Password for ${f.name}` });
      const unlock = () => { if (pw.value) processEntry(f, pw.value); };
      pw.addEventListener('keydown', (e) => { if (e.key === 'Enter') unlock(); });
      queueMicrotask(() => pw.focus());
      return h('div', { class: 'filecard' }, head,
        h('p', { class: f.wrong ? 'small' : 'muted small', style: { margin: 0, color: f.wrong ? 'var(--critical-text)' : '' } },
          f.wrong ? 'That password did not open it. Try again.' : 'This PDF is password-protected. The password is used only on this page and is not saved.'),
        h('div', { class: 'row' }, pw, h('button', { class: 'btn primary', onclick: unlock }, 'Unlock')));
    }
    if (f.status === 'error') {
      return h('div', { class: 'filecard' }, head, h('p', { class: 'small', style: { margin: 0, color: 'var(--critical-text)' } }, f.error),
        h('div', { class: 'row' }, h('span', { class: 'muted small' }, 'Try another statement type:'), hintSelect(f)));
    }
    const r = f.result;
    const n = r.transactions.length;
    const accountSel = h('select', { class: 'input', 'aria-label': `Account for ${f.name}`, onchange: (e) => { f.account = e.target.value; st.review = null; draw(); } },
      h('option', { value: '' }, 'Choose account…'),
      ctx.data.accounts.map((a) => h('option', { value: a.name, selected: a.name === f.account }, `${a.name} (${a.type})`)));
    const facts = [];
    const m = r.meta || {};
    if (r.source === 'gcash' || m.startBalance != null) {
      if (m.startBalance != null) facts.push(`Start balance ${money(m.startBalance)}`);
      if (m.endBalance != null) facts.push(`end ${money(m.endBalance)}`);
    }
    if (m.statementDate) facts.push(`Statement date ${fmtDate(m.statementDate)}${m.statementDateGuessed ? ' (guessed)' : ''}`);
    if (m.dueDate) facts.push(`due ${fmtDate(m.dueDate)}`);
    if (m.totalDue != null) facts.push(`total due ${money(m.totalDue)}`);
    if (m.sumOut != null) facts.push(`${money(m.sumOut)} out`);
    if (m.sumIn != null) facts.push(`${money(m.sumIn)} in`);
    const check = m.reconciled === true ? h('span', { class: 'tag good' }, '✓ Totals match the statement')
      : m.reconciled === false ? h('span', { class: 'tag bad' }, '▲ Totals don’t match: some lines may be missing')
        : null;
    const warnings = r.transactions.filter((t) => t.warning || t.guessed).length;
    const closing = closingCount(f);
    return h('div', { class: 'filecard' }, head,
      h('div', { class: 'row' },
        h('span', { class: 'tag accent' }, SOURCE_LABEL[r.source] || r.source),
        h('span', null, `${n} transaction${n === 1 ? '' : 's'} found`),
        r.skipped?.length ? h('span', { class: 'muted small' }, `${r.skipped.length} line${r.skipped.length === 1 ? '' : 's'} skipped`) : null,
        check,
        warnings ? h('span', { class: 'tag warn' }, `● ${warnings} to double-check`) : null),
      facts.length ? h('div', { class: 'muted small' }, facts.join(' · ')) : null,
      closing ? h('label', { class: 'check small' },
        h('input', { type: 'checkbox', checked: keepsClosing(f), onchange: (e) => { f.saveClosing = e.target.checked; draw(); } }),
        `Also save its last balance, ${money(closing.amount)} on ${fmtWhen(closing)}, as a ${f.account} count`) : null,
      h('div', { class: 'row' }, h('label', { class: 'field' }, h('span', null, 'Account'), accountSel),
        h('label', { class: 'field' }, h('span', null, 'Statement type'), hintSelect(f))),
      r.source === 'csv' ? csvMapping(f) : null,
      n === 0 ? h('p', { class: 'small', style: { margin: 0, color: 'var(--critical-text)' } }, 'No transactions were recognised. Try another statement type, or open “What was read” and send the layout so a parser can be added.') : null,
      h('details', null, h('summary', null, 'What was read'),
        r.skipped?.length ? h('div', null, h('p', { class: 'small muted' }, 'Skipped lines (not transactions):'), h('pre', { class: 'debug' }, r.skipped.join('\n'))) : null,
        r.lines?.length ? h('pre', { class: 'debug' }, r.lines.join('\n')) : null));
  }

  function hintSelect(f) {
    return h('select', { class: 'input', onchange: (e) => { f.hint = e.target.value; f.account = ''; processEntry(f); } },
      HINTS.map(([v, l]) => h('option', { value: v, selected: v === f.hint }, l)));
  }

  function csvMapping(f) {
    const { header, mapping, text } = f.result.csv;
    const opts = (key) => h('select', { class: 'input', onchange: (e) => { mapping[key] = Number(e.target.value); reread(); } },
      h('option', { value: -1 }, '—'), header.map((col, i) => h('option', { value: i, selected: mapping[key] === i }, col || `Column ${i + 1}`)));
    f.positiveIs = f.positiveIs || 'out';
    const reread = () => { f.result = readCSV(text, mapping, { positiveIs: f.positiveIs }); st.review = null; draw(); };
    return h('div', { class: 'row' },
      ...[['date', 'Date'], ['description', 'Description'], ['amount', 'Amount'], ['debit', 'Money out'], ['credit', 'Money in'], ['ref', 'Reference']]
        .map(([k, l]) => h('label', { class: 'field' }, h('span', null, l), opts(k))),
      h('label', { class: 'field' }, h('span', null, 'Positive amounts are'),
        h('select', { class: 'input', onchange: (e) => { f.positiveIs = e.target.value; reread(); } },
          h('option', { value: 'out', selected: f.positiveIs === 'out' }, 'money out'),
          h('option', { value: 'in', selected: f.positiveIs === 'in' }, 'money in'))));
  }

  function reviewCard() {
    const rv = st.review;
    const counts = { new: 0, existing: 0, dup: 0, hand: 0 };
    rv.rows.forEach((r) => { counts[r.status]++; });
    const shown = rv.rows.filter((r) => !st.hideOld || r.status === 'new' || r.status === 'hand');
    const balance = st.files.some((f) => f.status === 'ready' && keepsClosing(f) && closingCount(f));
    const importBtn = h('button', { class: 'btn primary', onclick: (e) => doImport(e.currentTarget) });
    const updateBtn = () => {
      const n = rv.rows.filter((r) => r.include).length;
      const { updates, fees } = corrections(rv);
      const fixes = n || balance ? 0 : updates.length + fees.length;
      importBtn.textContent = n || !(balance || fixes) ? `Add ${n} to ${ctx.mode === 'demo' ? 'demo' : 'sheet'}` : balance ? 'Save the balance' : `Update ${fixes} recorded line${fixes === 1 ? '' : 's'}`;
      importBtn.disabled = !n && !balance && !fixes;
    };
    updateBtn();
    const settings = ctx.data.settings;
    const body = shown.map((r) => {
      const t = r.t;
      const tags = [];
      if (r.status === 'existing') tags.push(h('span', { class: 'tag' }, 'Already in sheet'));
      if (r.status === 'dup') tags.push(h('span', { class: 'tag' }, 'Duplicate'));
      if (r.status === 'hand') {
        const { rows: [own], fee } = r.twin;
        const phone = isFromPhone(own);
        tags.push(h('span', { class: 'tag accent', title: `${fmtDate(own.date)}: ${own.description}, ${money(own.amount)}. Tick this line only if it is something else.` }, phone ? 'Logged from your phone' : 'You recorded this'));
        if (fee && phone) tags.push(h('span', { class: 'tag accent', title: `Your phone logged ${money(own.amount)}. It is corrected to the amount on the statement.` }, `Was ${money(own.amount)}`));
        else if (fee) tags.push(h('span', { class: 'tag accent', title: 'The statement shows a fee you did not type in. It is added to your move.' }, `+ ${money(fee)} fee`));
      }
      if (r.pair) {
        const other = r.pair.payer === t ? r.pair.card : r.pair.payer;
        tags.push(h('span', { class: 'tag accent', title: `Matched with ${other.account}, ${fmtDate(other.date)}: ${other.description}` }, `↔ ${other.account}`));
      }
      if (r.rule) tags.push(h('span', { class: 'tag good', title: `Rule: ${ruleLabel(r.rule)}` }, 'Rule'));
      if (r.warn) tags.push(h('span', { class: 'tag warn', title: r.warn }, '● Check'));
      const box = h('input', { type: 'checkbox', checked: r.include, 'aria-label': `Include ${t.description}`, onchange: (e) => { r.include = e.target.checked; tr.classList.toggle('dim', !r.include); updateBtn(); } });
      const tr = h('tr', { class: r.include ? '' : 'dim' },
        h('td', null, box),
        h('td', { class: 'nowrap' }, fmtDate(t.date, { year: false }), h('span', { class: 'sub muted small', style: { display: 'block' } }, labelFor(t, settings))),
        h('td', null, t.account),
        h('td', { class: 'desc' }, t.description, t.ref ? h('span', { class: 'sub' }, `Ref ${t.ref}`) : null),
        h('td', { class: 'num' }, h('span', { class: t.flow === 'In' ? 'flow-in' : 'flow-out' }, money(t.amount))),
        h('td', { class: 'status' }, h('div', { class: 'row', style: { gap: '.3rem' } }, tags)),
        h('td', null, r.status === 'new' || r.status === 'hand' ? categorySelect(ctx, { value: t.category, blank: 'Categorize later', label: `Category for ${t.description}`, flow: t.flow, onChange: (v) => { t.category = v; t.by = v ? 'you' : ''; } }) : null));
      return tr;
    });
    return h('section', { class: 'card' },
      h('div', { class: 'card-head' },
        h('div', null, h('h2', null, 'Review'),
          h('p', { class: 'muted small', style: { margin: 0 } },
            `${counts.new} new`, counts.existing ? ` · ${counts.existing} already in your sheet` : '', counts.dup ? ` · ${counts.dup} duplicates` : '', counts.hand ? ` · ${counts.hand} already recorded` : '',
            rv.pairs.length ? ` · ${rv.pairs.length} card payment${rv.pairs.length === 1 ? '' : 's'} matched` : '')),
        h('div', { class: 'row' },
          counts.existing + counts.dup ? h('label', { class: 'check small' }, h('input', { type: 'checkbox', checked: st.hideOld, onchange: (e) => { st.hideOld = e.target.checked; draw(); } }), 'Hide lines already imported') : null,
          importBtn)),
      h('p', { class: 'muted small' }, 'Leave the category blank to sort it on the Categorize page next. Lines that match a rule, and card payments matched to the money that paid them, are filled in for you.'),
      rv.unseen.length ? h('p', { class: 'small' }, h('span', { class: 'tag warn' }, `● ${rv.unseen.length} not on the statement`),
        ` Your phone logged ${rv.unseen.slice(0, 5).map((t) => `${t.description} (${money(t.amount)}, ${fmtDate(t.date, { year: false })})`).join('; ')}${rv.unseen.length > 5 ? ' and more' : ''}. If a payment did not go through, set it to Ignore on the Transactions page.`) : null,
      h('div', { class: 'table-wrap' }, h('table', null,
        h('thead', null, h('tr', null, h('th', null, ''), h('th', null, 'Date'), h('th', null, 'Account'), h('th', null, 'Description'), h('th', { class: 'num' }, 'Amount'), h('th', null, 'Status'), h('th', null, 'Category'))),
        h('tbody', null, body))));
  }

  st.redraw = draw;
  draw();
  return () => { alive = false; if (st.redraw === draw) st.redraw = null; };
}
