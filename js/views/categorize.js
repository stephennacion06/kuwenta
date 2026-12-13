// Categorize: one transaction at a time. Pick a category (click it or press its key), accept
// the suggestion with Enter, and keep "Remember" ticked so similar lines are done for you.
import { h, clear, money, fmtDate, toast, todayISO, normDesc, momentOf } from '../util.js';
import { GROUP_ORDER, GROUP_LABEL } from '../categories.js';
import { matchRule, ruleLabel, suggestFromHistory, compileRules, patternFor } from '../rules.js';
import { isCardPaymentCredit } from '../matcher.js';
import { labelFor } from '../budget.js';
import { isWallet, walletsOf, isMoveId, suggestMove, asksForWallet } from '../wallets.js';
import { newCategoryDialog, moveLine } from './parts.js';

const KEYS = '1234567890qwertyiopadfghjklxcvbm'; // s = skip, z = undo, n = note, u unused

export function renderCategorize(root, ctx) {
  const st = ctx.ui.cz || (ctx.ui.cz = { skipped: [], history: [], done: 0, remember: null, onlyAccount: false });
  let keymap = new Map();
  let current = null;
  let sug = null;
  let noteInput = null;
  let patternInput = null;
  let rememberBox = null;
  let busy = false;

  const data = () => ctx.data;
  const hasCat = (name) => data().categories.some((c) => c.name === name);

  function queue() {
    const order = new Map(st.skipped.map((id, i) => [id, i]));
    const todo = data().transactions.filter((t) => !t.category);
    const byDate = (a, b) => momentOf(a) - momentOf(b) || (a.row || 0) - (b.row || 0);
    return [
      ...todo.filter((t) => !order.has(t.id)).sort(byDate),
      ...todo.filter((t) => order.has(t.id)).sort((a, b) => order.get(a.id) - order.get(b.id)),
    ];
  }

  // What to do with a line: { category, why }, or { wallet, why } for a move between wallets.
  function suggestion(t) {
    const acct = data().accounts.find((a) => a.name === t.account);
    if (acct && /card/i.test(acct.type) && isCardPaymentCredit(t) && hasCat('Card Payment')) {
      return { category: 'Card Payment', why: 'A payment to this card. The money that paid it (e.g. from GCash) carries the budget category, so this side is not counted twice.' };
    }
    const rule = matchRule(t, ctx.compiled);
    if (rule && !asksForWallet(t, rule.category, data())) return { category: rule.category, why: `Your rule ${ruleLabel(rule)}` };
    const move = suggestMove(t, data());
    if (move && !(move.early && move.cash)) {
      const note = !move.early ? '' : move.first ? ` It was before your first ${move.wallet} count, so that balance stays the same.` : ` ${move.wallet} has not been counted yet.`;
      return { wallet: move.wallet, why: `${move.why}.${note} Moving your own money is not spending.` };
    }
    const hist = suggestFromHistory(t, data().transactions.filter((o) => !isMoveId(o.matchId)));
    if (hist && hasCat(hist.category)) return { category: hist.category, why: `Like “${hist.example.description}” on ${fmtDate(hist.example.date)}` };
    return null;
  }

  function orderedCategories(t) {
    const groups = t.flow === 'In'
      ? ['Income', 'Not spending', ...GROUP_ORDER.filter((g) => g !== 'Income' && g !== 'Not spending')]
      : [...GROUP_ORDER.filter((g) => g !== 'Income'), 'Income'];
    const byGroup = new Map(groups.map((g) => [g, []]));
    for (const c of data().categories) {
      if (!byGroup.has(c.group)) byGroup.set(c.group, []);
      byGroup.get(c.group).push(c);
    }
    return [...byGroup].filter(([, list]) => list.length);
  }

  const accept = () => (sug.wallet ? chooseMove(sug.wallet) : choose(sug.category));

  // The money went to (or came from) another of your wallets: that wallet gets the other side.
  async function chooseMove(wallet) {
    if (!current || busy) return;
    busy = true;
    const t = current;
    const entry = { id: t.id, prev: { category: t.category, note: t.note, by: t.by }, auto: [], rule: null, replacedRule: null, moved: true };
    const note = noteInput ? noteInput.value.trim() : t.note;
    try {
      if (await moveLine(ctx, t, wallet)) {
        if (note !== (t.note || '')) { t.note = note; ctx.queueUpdate({ id: t.id, note }); }
        st.skipped = st.skipped.filter((id) => id !== t.id);
        st.history.push(entry);
        st.done += 1;
      }
    } catch (e) { ctx.onError(e, 'Could not save the move'); }
    busy = false;
    draw();
  }

  async function addCategory() {
    if (!current || busy) return;
    const name = await newCategoryDialog(ctx, { flow: current.flow });
    if (name) choose(name);
  }

  async function choose(category) {
    if (!current || busy) return;
    busy = true;
    const t = current;
    const entry = { id: t.id, prev: { category: t.category, note: t.note, by: t.by }, auto: [], rule: null, replacedRule: null };
    const note = noteInput ? noteInput.value.trim() : t.note;
    t.category = category;
    t.by = 'you';
    const update = { id: t.id, category, by: 'you' };
    if (note !== (t.note || '')) { t.note = note; update.note = note; }
    ctx.queueUpdate(update);
    st.skipped = st.skipped.filter((id) => id !== t.id);

    // Remember: save a rule and apply it to the rest of the queue.
    const kind = data().categories.find((c) => c.name === category)?.kind;
    if (rememberBox?.checked && patternInput?.value.trim() && kind) {
      const text = patternInput.value.trim();
      const rule = { text, type: 'contains', account: st.onlyAccount ? t.account : '', flow: t.flow, category, rename: '', enabled: true, created: todayISO(), notes: 'saved while categorizing' };
      try {
        const rules = data().rules;
        const same = rules.findIndex((r) => r.type === 'contains' && normDesc(r.text) === normDesc(text) && (r.account || '') === rule.account && (r.flow || '') === rule.flow);
        const hit = matchRule(t, ctx.compiled); // the rule that wins for this line today
        if (same >= 0 && rules[same].category !== category) {
          entry.replacedRule = { index: same, rule: rules[same] };
          const next = rules.map((r, i) => (i === same ? { ...r, category, enabled: true } : r));
          await ctx.replaceRules(next);
        } else if (same < 0 && hit && hit.category !== category) {
          // An older rule says something else: put the new one above it so it wins.
          const next = [...rules];
          next.splice(hit.index, 0, rule);
          await ctx.replaceRules(next);
          entry.rule = rule;
        } else if (same < 0 && !(hit && hit.category === category)) {
          await ctx.addRules([rule]);
          entry.rule = rule;
        }
        const compiled = compileRules([rule]);
        for (const other of data().transactions) {
          if (other.category || other === t || !matchRule(other, compiled) || asksForWallet(other, category, data())) continue;
          entry.auto.push({ id: other.id, prev: { category: other.category, by: other.by } });
          other.category = category;
          other.by = `rule ${ruleLabel(rule)}`;
          ctx.queueUpdate({ id: other.id, category, by: other.by });
        }
        if (entry.auto.length) toast(`Rule saved. ${entry.auto.length} similar transaction${entry.auto.length === 1 ? '' : 's'} also set to ${category}.`, 'good');
      } catch (e) {
        ctx.onError(e, 'Could not save the rule');
      }
    }
    st.history.push(entry);
    st.done += 1 + entry.auto.length;
    busy = false;
    draw();
  }

  async function undo() {
    const entry = st.history.pop();
    if (!entry || busy) return;
    busy = true;
    const byId = new Map(data().transactions.map((t) => [t.id, t]));
    const t = byId.get(entry.id);
    if (t && entry.moved) {
      try { await ctx.unlinkMove(t); } catch (e) { ctx.onError(e, 'Could not undo the move'); st.history.push(entry); busy = false; return; }
    }
    if (t) {
      Object.assign(t, entry.prev);
      ctx.queueUpdate({ id: t.id, category: entry.prev.category || '', note: entry.prev.note || '', by: entry.prev.by || '' });
    }
    for (const a of entry.auto) {
      const o = byId.get(a.id);
      if (!o) continue;
      Object.assign(o, a.prev);
      ctx.queueUpdate({ id: o.id, category: a.prev.category || '', by: a.prev.by || '' });
    }
    try {
      if (entry.rule) await ctx.replaceRules(data().rules.filter((r) => r !== entry.rule));
      else if (entry.replacedRule) {
        const { index, rule } = entry.replacedRule;
        await ctx.replaceRules(data().rules.map((r, i) => (i === index ? rule : r)));
      }
    } catch (e) { ctx.onError(e, 'Could not undo the rule'); }
    st.done = Math.max(0, st.done - 1 - entry.auto.length);
    st.skipped = st.skipped.filter((id) => id !== entry.id);
    busy = false;
    toast('Undone');
    draw();
  }

  function skip() {
    if (!current) return;
    st.skipped = [...st.skipped.filter((id) => id !== current.id), current.id];
    draw();
  }

  function draw() {
    clear(root);
    keymap = new Map();
    const q = queue();
    const total = q.length + st.done;
    const pct = total ? Math.round((st.done / total) * 100) : 100;
    root.append(h('div', { class: 'cz' },
      h('div', { class: 'page-head' }, h('div', null,
        h('h1', null, 'Categorize'),
        h('p', { class: 'muted' }, q.length ? `${q.length} left${st.done ? ` · ${st.done} done this session` : ''}` : 'Nothing waiting.')),
        st.history.length ? h('button', { class: 'btn small', onclick: undo }, 'Undo ', h('kbd', null, 'Z')) : null),
      total ? h('div', { class: 'progress', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': pct, 'aria-label': 'Progress' }, h('div', { style: { width: `${pct}%` } })) : null));
    const wrap = root.lastChild;

    if (!q.length) {
      current = null;
      wrap.append(h('div', { class: 'card empty', style: { marginTop: '1rem' } },
        h('div', { class: 'big' }, '✓'),
        h('h2', null, 'All caught up'),
        h('p', null, 'Every transaction has a category.'),
        h('div', { class: 'row', style: { justifyContent: 'center' } },
          h('a', { class: 'btn primary', href: '#/dashboard' }, 'See the dashboard'),
          h('a', { class: 'btn', href: '#/import' }, 'Import more'))));
      return;
    }

    const t = (current = q[0]);
    sug = suggestion(t);
    const settings = data().settings;
    const skippedBefore = st.skipped.includes(t.id);

    const pattern = patternFor(t.description);
    const remember = st.remember ?? Boolean(pattern);
    rememberBox = h('input', { type: 'checkbox', checked: remember, onchange: (e) => { st.remember = e.target.checked; } });
    patternInput = h('input', { class: 'input', value: pattern, 'aria-label': 'Rule text', style: { flex: '1 1 220px' } });
    const patternHint = h('span', { class: 'muted small' });
    const checkPattern = () => {
      const ok = normDesc(t.description).includes(normDesc(patternInput.value));
      patternHint.textContent = ok ? '' : 'This text is not in the description, so the rule would not match it.';
    };
    patternInput.addEventListener('input', checkPattern);
    noteInput = h('input', { class: 'input', value: t.note || '', placeholder: 'Note (optional)', 'aria-label': 'Note', style: { flex: '1 1 260px' } });

    let k = 0;
    const ordered = orderedCategories(t);
    const groups = ordered.map(([group, list]) => h('div', { class: 'cat-group' },
      h('h4', null, GROUP_LABEL[group] || group),
      h('div', { class: 'chips' }, list.map((c) => {
        const key = KEYS[k++];
        if (key) keymap.set(key, c.name);
        return h('button', { class: ['chip', sug?.category === c.name ? 'suggested' : ''], 'aria-label': key ? `${c.name} (key ${key.toUpperCase()})` : c.name, title: c.notes || null, onclick: () => choose(c.name) },
          key ? h('kbd', null, key.toUpperCase()) : null, c.name);
      }))));

    // Wallets this line may have moved money to or from.
    const account = data().accounts.find((a) => a.name === t.account);
    const others = isWallet(account) ? walletsOf(data()).filter((a) => a !== account) : [];
    if (others.length) {
      groups.splice(ordered.findIndex(([group]) => group === 'Not spending') + 1 || groups.length, 0, h('div', { class: 'cat-group' },
        h('h4', null, t.flow === 'Out' ? '↔ Moved to my own wallet' : '↔ Came from my own wallet'),
        h('div', { class: 'chips' }, others.map((a) => h('button', { class: ['chip', sug?.wallet === a.name ? 'suggested' : ''], onclick: () => chooseMove(a.name) }, a.name)))));
    }
    // Cash taken out before cash was first counted is long spent: say what it went to instead.
    const move = sug?.wallet ? null : suggestMove(t, data());
    const example = data().categories.find((c) => c.kind === 'Expense' && /allowance/i.test(c.name))?.name;
    const cashHint = move?.cash && move.early ? h('p', { class: 'small', style: { margin: '.6rem 0 0' } },
      `Cash taken out. Pick what you spent it on${example ? `, for example ${example}` : ''}, so it counts in your budget. `,
      move.first ? `It was before your first cash count on ${fmtDate(move.first.date)}, so your cash now stays the same.`
        : [h('a', { href: '#/wallets' }, 'Count your cash'), ' to keep track of it from here on.']) : null;

    const pairNote = t.matchId ? data().transactions.find((o) => o.matchId === t.matchId && o !== t) : null;
    wrap.append(h('section', { class: 'card cz-card', style: { marginTop: '1rem' } },
      h('div', { class: 'cz-meta' },
        h('span', null, fmtDate(t.date)),
        h('span', { class: 'tag' }, t.account),
        h('span', { class: 'tag' }, labelFor(t, settings)),
        t.ref ? h('span', { class: 'small' }, `Ref ${t.ref}`) : null,
        skippedBefore ? h('span', { class: 'tag warn' }, 'skipped before') : null),
      h('div', { class: 'cz-desc' }, t.description),
      h('div', { class: ['cz-amount', t.flow === 'In' ? 'in' : ''] }, `${t.flow === 'In' ? '+' : '−'}${money(t.amount)}`,
        h('span', { class: 'muted small', style: { fontWeight: 400, marginLeft: '.5rem', letterSpacing: 0 } }, t.flow === 'In' ? 'money in' : 'money out')),
      pairNote ? h('p', { class: 'muted small' }, `Matched with ${pairNote.account}, ${fmtDate(pairNote.date)}: ${pairNote.description}`) : null,
      sug ? h('div', { class: 'suggest' },
        h('span', null, 'Suggested: ', h('b', null, sug.wallet ? `${t.flow === 'Out' ? 'Moved to' : 'Came from'} ${sug.wallet}` : sug.category)),
        h('span', { class: 'muted small', style: { flex: '1 1 200px' } }, sug.why),
        h('button', { class: 'btn primary small', onclick: accept }, 'Use it ', h('kbd', null, 'Enter'))) : null,
      cashHint,
      h('div', { class: 'cat-groups' }, groups,
        h('div', { class: 'cat-group' }, h('div', { class: 'chips' },
          h('button', { class: 'chip add', onclick: addCategory }, h('kbd', null, '+'), 'New category')))),
      h('div', { class: 'remember' },
        h('label', { class: 'check' }, rememberBox, h('span', null, 'Remember: next time a description contains')),
        h('div', { class: 'row' }, patternInput,
          h('label', { class: 'check small' }, h('input', { type: 'checkbox', checked: st.onlyAccount, onchange: (e) => { st.onlyAccount = e.target.checked; } }), `only on ${t.account}`)),
        patternHint,
        h('p', { class: 'muted small', style: { margin: 0 } }, `…use the same category (for money ${t.flow === 'In' ? 'in' : 'out'}). It also fills matching lines still in this queue.${others.length ? ' Moves between your own wallets need no rule: the same wallet is suggested next time.' : ''}`)),
      h('div', { class: 'row', style: { marginTop: '.9rem' } }, noteInput,
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn', onclick: skip }, 'Skip ', h('kbd', null, 'S')))));
    checkPattern();
    if (wrap.querySelector('.cz-desc').getBoundingClientRect().top < 60) window.scrollTo({ top: 0 }); // under the top bar
  }

  function onKey(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable || document.querySelector('dialog[open]')) {
      if (e.key === 'Enter' && e.target === noteInput && sug) { e.preventDefault(); accept(); }
      return;
    }
    const key = e.key.toLowerCase();
    if (e.key === 'Enter' && sug && (tag !== 'BUTTON' && tag !== 'A')) { e.preventDefault(); accept(); return; }
    if (key === '+' || key === '=') { e.preventDefault(); addCategory(); return; }
    if (key === 's') { e.preventDefault(); skip(); return; }
    if (key === 'z') { e.preventDefault(); undo(); return; }
    if (key === 'n') { e.preventDefault(); noteInput?.focus(); return; }
    if (keymap.has(key)) { e.preventDefault(); choose(keymap.get(key)); }
  }

  document.addEventListener('keydown', onKey);
  draw();
  return () => document.removeEventListener('keydown', onKey);
}
