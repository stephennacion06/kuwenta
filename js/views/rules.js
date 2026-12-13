// Rules: "description contains X → category Y", checked top to bottom, first match wins.
import { h, clear, toast, todayISO } from '../util.js';
import { MATCH_TYPES, compileRules, matchRule, ruleLabel } from '../rules.js';
import { GROUP_ORDER } from '../categories.js';
import { asksForWallet } from '../wallets.js';

export function renderRules(root, ctx) {
  const st = ctx.ui.rules || (ctx.ui.rules = { draft: null, dirty: false, test: '', testFlow: 'Out' });
  const data = ctx.data;
  if (!st.dirty || !st.draft) st.draft = data.rules.map((r) => ({ ...r }));
  const cats = [...data.categories].sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group));
  const editable = ctx.canWrite;

  const saveBar = h('div', { class: 'row' });
  const listHost = h('div');
  const testOut = h('div', { class: 'small', style: { minHeight: '1.4em' } });

  function markDirty() {
    st.dirty = true;
    drawSaveBar();
    runTest();
  }

  function drawSaveBar() {
    clear(saveBar);
    if (!editable) return;
    if (st.dirty) {
      saveBar.append(
        h('span', { class: 'tag warn' }, '● Unsaved changes'),
        h('button', { class: 'btn ghost', onclick: () => { st.dirty = false; st.draft = data.rules.map((r) => ({ ...r })); drawList(); drawSaveBar(); runTest(); } }, 'Discard'),
        h('button', { class: 'btn primary', onclick: save }, 'Save rules'));
    }
  }

  async function save(e) {
    const btn = e.currentTarget;
    const clean = st.draft.filter((r) => r.text.trim() && r.category).map((r) => ({ ...r, text: r.text.trim() }));
    const bad = clean.find((r) => { if (r.type !== 'regex') return false; try { new RegExp(r.text); return false; } catch { return true; } });
    if (bad) { toast(`“${bad.text}” is not a valid regular expression.`, 'error'); return; }
    btn.disabled = true;
    try {
      await ctx.replaceRules(clean);
      st.dirty = false;
      st.draft = data.rules.map((r) => ({ ...r }));
      toast('Rules saved.', 'good');
      drawList(); drawSaveBar();
    } catch (err) { btn.disabled = false; ctx.onError(err, 'Could not save rules'); }
  }

  function move(i, d) {
    const j = i + d;
    if (j < 0 || j >= st.draft.length) return;
    [st.draft[i], st.draft[j]] = [st.draft[j], st.draft[i]];
    markDirty(); drawList();
  }

  function opt(list, value, blank) {
    return [blank ? h('option', { value: '' }, blank) : null, ...list.map(([v, l]) => h('option', { value: v, selected: v === value }, l))];
  }

  function drawList() {
    clear(listHost);
    if (!st.draft.length) {
      listHost.append(h('p', { class: 'muted' }, 'No rules yet. Tick “Remember” while categorizing and they appear here.'));
    } else {
      const rows = st.draft.map((r, i) => {
        if (!editable) {
          return h('tr', { class: r.enabled === false ? 'dim' : '' }, h('td', { class: 'muted' }, String(i + 1)), h('td', null, ruleLabel(r)), h('td', null, r.account || 'any'), h('td', null, r.flow || 'any'), h('td', null, r.category), h('td', null, r.rename || ''));
        }
        const set = (k) => (e) => { r[k] = e.target.type === 'checkbox' ? e.target.checked : e.target.value; markDirty(); };
        return h('tr', { class: r.enabled === false ? 'dim' : '' },
          h('td', { class: 'muted' }, String(i + 1)),
          h('td', null, h('div', { class: 'row', style: { gap: '.3rem', flexWrap: 'nowrap' } },
            h('select', { class: 'input', 'aria-label': 'Match type', onchange: set('type') }, opt(MATCH_TYPES.map((m) => [m, m]), r.type || 'contains')),
            h('input', { class: 'input', value: r.text, 'aria-label': 'Match text', dataset: { rule: String(i) }, oninput: set('text'), style: { minWidth: '160px' } }))),
          h('td', null, h('select', { class: 'input', 'aria-label': 'Account', onchange: set('account') }, opt(data.accounts.map((a) => [a.name, a.name]), r.account, 'any'))),
          h('td', null, h('select', { class: 'input', 'aria-label': 'Flow', onchange: set('flow') }, opt([['Out', 'out'], ['In', 'in']], r.flow, 'any'))),
          h('td', null, h('select', { class: 'input', 'aria-label': 'Category', onchange: set('category') }, opt(cats.map((c) => [c.name, c.name]), r.category, 'Choose…'))),
          h('td', null, h('input', { class: 'input', value: r.rename || '', placeholder: 'optional', 'aria-label': 'Rename to', oninput: set('rename'), style: { width: '9rem' } })),
          h('td', null, h('input', { type: 'checkbox', checked: r.enabled !== false, 'aria-label': 'Enabled', onchange: (e) => { r.enabled = e.target.checked; markDirty(); drawList(); } })),
          h('td', { class: 'nowrap' },
            h('button', { class: 'btn small ghost', 'aria-label': 'Move up', disabled: i === 0, onclick: () => move(i, -1) }, '↑'),
            h('button', { class: 'btn small ghost', 'aria-label': 'Move down', disabled: i === st.draft.length - 1, onclick: () => move(i, 1) }, '↓'),
            h('button', { class: 'btn small ghost danger', 'aria-label': 'Delete rule', onclick: () => { st.draft.splice(i, 1); markDirty(); drawList(); } }, '✕')));
      });
      listHost.append(h('div', { class: 'table-wrap' }, h('table', null,
        h('thead', null, h('tr', null, h('th', null, '#'), h('th', null, 'When the description…'), h('th', null, 'Account'), h('th', null, 'Flow'), h('th', null, 'Category'), h('th', null, 'Rename to'), editable ? h('th', null, 'On') : null, editable ? h('th', null, '') : null)),
        h('tbody', null, rows))));
    }
    if (editable) {
      listHost.append(h('div', { class: 'row', style: { marginTop: '.75rem' } },
        h('button', { class: 'btn', onclick: () => {
          st.draft.push({ text: '', type: 'contains', account: '', flow: 'Out', category: '', rename: '', enabled: true, created: todayISO(), notes: '' });
          markDirty(); drawList();
          listHost.querySelector(`[data-rule="${st.draft.length - 1}"]`)?.focus();
        } }, '+ Add rule')));
    }
  }

  // Try a description against the rules as they are on screen (saved or not).
  const testInput = h('input', { class: 'input', value: st.test, placeholder: 'Paste a description, e.g. PAYMENT TO MERALCO', style: { flex: '1 1 260px' }, oninput: (e) => { st.test = e.target.value; runTest(); } });
  const testFlow = h('select', { class: 'input', 'aria-label': 'Money in or out', onchange: (e) => { st.testFlow = e.target.value; runTest(); } },
    h('option', { value: 'Out', selected: st.testFlow === 'Out' }, 'money out'), h('option', { value: 'In', selected: st.testFlow === 'In' }, 'money in'));
  function runTest() {
    clear(testOut);
    if (!st.test.trim()) return;
    const compiled = compileRules(st.draft);
    const hit = matchRule({ description: st.test, flow: st.testFlow, account: '' }, compiled.filter((r) => !r.account));
    testOut.append(hit ? h('span', null, `Rule #${hit.index + 1} (${ruleLabel(hit)}) → `, h('b', null, hit.category)) : h('span', { class: 'muted' }, 'No rule matches (account-specific rules are not tested here).'));
  }

  async function applyToUncategorized(e) {
    const btn = e.currentTarget;
    if (st.dirty) { toast('Save your rule changes first.', 'error'); return; }
    let n = 0;
    for (const t of data.transactions) {
      if (t.category) continue;
      const r = matchRule(t, ctx.compiled);
      if (!r || asksForWallet(t, r.category, data)) continue;
      t.category = r.category;
      t.by = `rule ${ruleLabel(r)}`;
      ctx.queueUpdate({ id: t.id, category: t.category, by: t.by });
      n++;
    }
    btn.disabled = true;
    await ctx.flush();
    btn.disabled = false;
    toast(n ? `${n} transaction${n === 1 ? '' : 's'} categorized by your rules.` : 'No uncategorized transaction matches a rule.', n ? 'good' : 'info');
  }

  root.append(
    h('div', { class: 'page-head' },
      h('div', null, h('h1', null, 'Rules'),
        h('p', { class: 'muted' }, 'Checked from the top; the first rule that matches wins. Rules only fill blank categories, so your own choices are never overwritten.')),
      saveBar),
    h('section', { class: 'card' }, listHost),
    h('section', { class: 'card' },
      h('h2', null, 'Test a description'),
      h('div', { class: 'row' }, testInput, testFlow),
      testOut,
      editable ? h('div', { class: 'row', style: { marginTop: '.75rem' } },
        h('button', { class: 'btn', onclick: applyToUncategorized }, 'Apply saved rules to uncategorized transactions')) : null));
  drawList();
  drawSaveBar();
  runTest();
}
