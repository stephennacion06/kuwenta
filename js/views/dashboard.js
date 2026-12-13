// Dashboard: one pay period at a time (plan vs actual per category) plus the spending trend.
import { h, s, clear, money, fmtDate, debounce } from '../util.js';
import { computeActuals, planFor, allPeriods, currentPeriod } from '../budget.js';
import { parsePeriodLabel, periodRange, periodSortKey } from '../periods.js';
import { GROUP_LABEL } from '../categories.js';
import { moneyOnHand } from '../wallets.js';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function niceStep(x) {
  if (!(x > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(x));
  const n = x / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}

// Status of one category in one period. Status colours always come with an icon and words.
function statusOf(kind, actual, plan) {
  const diff = plan - actual;
  const close = Math.abs(diff) < Math.max(1, plan * 0.005);
  if (plan <= 0) return actual > 0.005 ? { cls: 'unplanned', icon: '◆', text: 'Not in plan' } : null;
  if (kind === 'Debt Payment') {
    if (actual <= 0) return { cls: '', icon: '', text: 'Not paid yet' };
    if (close) return { cls: 'done', icon: '✓', text: 'Paid' };
    if (actual > plan) return { cls: 'done', icon: '✓', text: `Paid, ${money(actual - plan)} extra` };
    return { cls: '', icon: '', text: `${money(diff)} still to pay` };
  }
  if (close) return { cls: 'done', icon: '✓', text: 'Right on plan' };
  if (actual > plan) return { cls: 'over', icon: '▲', text: `Over by ${money(actual - plan)}` };
  if (actual >= plan * 0.9) return { cls: 'near', icon: '●', text: `${money(diff)} left` };
  return { cls: '', icon: '', text: `${money(diff)} left` };
}

export function renderDashboard(root, ctx) {
  const ui = ctx.ui.dash || (ctx.ui.dash = { table: false, period: '' });
  let observer = null;

  function draw(focusKey) {
    if (observer) { observer.disconnect(); observer = null; }
    clear(root);
    const data = ctx.data;
    const actuals = computeActuals(data);
    const periods = allPeriods(data);
    const head = h('div', { class: 'page-head' }, h('div', null,
      h('h1', null, 'Dashboard'),
      h('p', { class: 'muted' }, ctx.mode === 'demo' ? 'Made-up demo numbers. Connect your own sheet in Settings.' : `${data.title} · plan: ${data.settings.planTab}`)));
    root.append(head);

    if (!periods.length) {
      root.append(h('div', { class: 'card empty' }, h('div', { class: 'big' }, '🧾'),
        h('p', null, 'No pay periods yet: your plan tab has none, and nothing has been imported.'),
        ctx.canWrite ? h('a', { class: 'btn primary', href: '#/import' }, 'Import a statement') : null));
      return;
    }

    const cur = currentPeriod(data);
    if (!periods.includes(ui.period)) {
      const withData = [...actuals.keys()].filter((p) => periodSortKey(p) <= periodSortKey(cur)).sort((a, b) => periodSortKey(a) - periodSortKey(b));
      ui.period = periods.includes(cur) ? cur : withData.pop() || periods[0];
    }
    const idx = periods.indexOf(ui.period);
    const go = (label, key) => { ui.period = label; draw(key); };

    // Period picker
    const picker = h('div', { class: 'row' },
      h('button', { class: 'btn small', 'aria-label': 'Previous pay period', disabled: idx <= 0, dataset: { focus: 'prev' }, onclick: () => go(periods[idx - 1], 'prev') }, '‹'),
      h('select', { class: 'input', 'aria-label': 'Pay period', dataset: { focus: 'period' }, onchange: (e) => go(e.target.value, 'period') },
        periods.map((p) => h('option', { value: p, selected: p === ui.period }, p === cur ? `${p} (now)` : p))),
      h('button', { class: 'btn small', 'aria-label': 'Next pay period', disabled: idx >= periods.length - 1, dataset: { focus: 'next' }, onclick: () => go(periods[idx + 1], 'next') }, '›'));
    head.append(picker);

    const range = periodRange(ui.period, data.settings.cutoff);
    const act = actuals.get(ui.period) || { byCat: new Map(), income: 0, spend: 0, card: 0, uncategorized: 0, count: 0 };
    const plan = planFor(data, ui.period);
    const net = act.income - act.spend;
    const planNet = plan.income - plan.spend;

    // ---- money on hand: what you have now, whichever period is shown ----
    const hand = moneyOnHand(data);
    const gaps = hand.differences.length;
    if (hand.counted.length || ctx.canWrite) root.append(h('section', { class: 'card kpi onhand' },
      h('div', null, h('div', { class: 'label' }, 'Money on hand now'), h('div', { class: 'value' }, hand.counted.length ? money(hand.total) : '—')),
      h('div', { class: 'delta' }, hand.counted.length ? hand.counted.map((s) => `${s.account.name} ${money(s.balance)}`).join(' · ') : 'Count what you have to keep track of it here.'),
      h('a', { href: '#/wallets' }, gaps ? `${gaps} difference${gaps === 1 ? '' : 's'} to explain →` : hand.counted.length ? 'Wallets →' : 'Count your money →')));

    // ---- stat tiles ----
    const leftover = plan.spend - act.spend;
    root.append(h('div', { class: 'kpis' },
      tile('Income', money(act.income),
        plan.income ? `${money(plan.income)} planned` : 'nothing planned',
        act.income === 0 && plan.income > 0 ? h('div', { class: 'small muted' }, 'No income recorded yet. ', ctx.canWrite ? h('a', { href: '#/transactions' }, 'Add it') : null) : null),
      tile('Spent', money(act.spend),
        plan.spend ? (leftover >= 0 ? `${money(leftover)} left of ${money(plan.spend, { whole: true })}` : `${money(-leftover)} over ${money(plan.spend, { whole: true })} plan`) : 'no spending plan',
        null, plan.spend ? (leftover >= 0 ? 'good' : 'bad') : ''),
      tile('Net cash flow', money(net), `plan: ${money(planNet)}`, null, net >= planNet ? 'good' : 'bad'),
      tile('To categorize', String(act.uncategorized),
        act.uncategorized ? `of ${act.count} lines in this period` : act.count ? `all ${act.count} lines done` : 'nothing imported yet',
        act.uncategorized && ctx.canWrite ? h('a', { href: '#/categorize' }, 'Categorize now →') : null,
        act.uncategorized ? 'bad' : 'good')));

    // ---- plan vs actual per category ----
    const kinds = new Map(data.categories.map((c) => [c.name, c]));
    const rows = data.categories
      .filter((c) => c.kind === 'Expense' || c.kind === 'Debt Payment')
      .map((c) => ({ c, actual: act.byCat.get(c.name) || 0, plan: plan.byCat.get(c.name) || 0 }))
      .filter((r) => r.plan > 0 || Math.abs(r.actual) > 0.005);
    const over = rows.filter((r) => statusOf(r.c.kind, r.actual, r.plan)?.cls === 'over').length;

    const meters = h('div', { class: 'meters', role: 'list' },
      rows.length ? rows.map((r) => meterRow(r, kinds)) : h('p', { class: 'muted' }, 'Nothing planned or spent in this period.'));
    const catCard = h('section', { class: 'card' },
      h('div', { class: 'card-head' },
        h('div', null, h('h2', null, `Plan vs actual · ${ui.period}`),
          h('p', { class: 'muted small', style: { margin: 0 } }, range ? `${fmtDate(range.start)} – ${fmtDate(range.end)}` : '', over ? ` · ${over} over plan` : '')),
        act.card ? h('span', { class: 'tag' }, `💳 ${money(act.card)} of it on cards`) : null),
      meters);
    root.append(catCard);

    // ---- trend ----
    const trendRows = periods.map((p) => {
      const a = actuals.get(p);
      return { label: p, actual: a ? a.spend : 0, plan: planFor(data, p).spend, future: periodSortKey(p) > periodSortKey(cur) };
    });
    const chartHost = h('div');
    const toggle = h('button', { class: 'btn small ghost', dataset: { focus: 'table' }, 'aria-pressed': String(ui.table), onclick: () => { ui.table = !ui.table; draw('table'); } }, ui.table ? 'Show chart' : 'Show as table');
    const trendCard = h('section', { class: 'card' },
      h('div', { class: 'card-head' },
        h('div', null, h('h2', null, 'Spending per pay period'),
          h('p', { class: 'muted small', style: { margin: 0 } }, 'Expenses and debt payments. Click a period to open it.')),
        toggle),
      ui.table ? null : h('div', { class: 'legend', 'aria-hidden': 'true' },
        h('span', null, h('span', { class: 'sw-rect' }), 'Spent'),
        h('span', null, h('span', { class: 'sw-line' }), 'Plan')),
      chartHost);
    root.append(trendCard);
    if (ui.table) chartHost.append(trendTable(trendRows, ui.period, (p) => go(p, 'table')));
    else {
      const chart = trendChart(trendRows, ui.period, (p) => go(p, `bar:${p}`));
      chartHost.append(chart.el);
      chart.draw();
      observer = new ResizeObserver(debounce(() => chart.draw(), 120));
      observer.observe(chartHost);
    }

    // ---- statements on file ----
    const latest = new Map();
    for (const t of data.transactions) {
      const cur2 = latest.get(t.account);
      if (!cur2 || t.date > cur2.date) latest.set(t.account, { date: t.date, n: (cur2?.n || 0) + 1 });
      else cur2.n++;
    }
    const totalTodo = data.transactions.filter((t) => !t.category).length;
    root.append(h('div', { class: 'grid two', style: { marginTop: '1rem' } },
      h('section', { class: 'card' },
        h('h2', null, 'Statements on file'),
        h('p', { class: 'muted small' }, 'Latest transaction imported per account.'),
        h('div', { class: 'table-wrap' }, h('table', null,
          h('thead', null, h('tr', null, h('th', null, 'Account'), h('th', null, 'Type'), h('th', null, 'Latest'), h('th', { class: 'num' }, 'Lines'))),
          h('tbody', null, data.accounts.map((a) => {
            const l = latest.get(a.name);
            return h('tr', null, h('td', null, a.name), h('td', { class: 'muted' }, a.type),
              h('td', null, l ? fmtDate(l.date) : h('span', { class: 'muted' }, 'none yet')), h('td', { class: 'num' }, l ? String(l.n) : '0'));
          }))))),
      h('section', { class: 'card' },
        h('h2', null, 'Needs attention'),
        h('ul', { class: 'howto', style: { paddingLeft: '1.1rem', margin: 0 } },
          totalTodo ? h('li', null, `${totalTodo} transaction${totalTodo === 1 ? '' : 's'} waiting for a category. `, ctx.canWrite ? h('a', { href: '#/categorize' }, 'Categorize') : null) : h('li', null, 'Every transaction has a category.'),
          over ? h('li', null, `${over} categor${over === 1 ? 'y is' : 'ies are'} over plan in ${ui.period}.`) : null,
          act.income === 0 && plan.income > 0 ? h('li', null, `No income recorded for ${ui.period}. If your salary lands in a bank you don't import, add it by hand on the Transactions page.`) : null,
          ctx.mode === 'google' ? h('li', null, 'Totals per pay period are also in your sheet: see the “', data.settings.actualsTab || 'Actuals', '” and “Plan vs Actual” tabs.') : null))));

    if (focusKey) root.querySelector(`[data-focus="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
  }

  draw();
  return () => { if (observer) observer.disconnect(); };
}

function tile(label, value, delta, extra, deltaCls = '') {
  return h('div', { class: 'card kpi' },
    h('div', { class: 'label' }, label),
    h('div', { class: 'value' }, value),
    delta ? h('div', { class: ['delta', deltaCls] }, delta) : null,
    extra);
}

function meterRow(r, cats) {
  const st = statusOf(r.c.kind, r.actual, r.plan);
  const pct = r.plan > 0 ? Math.max(0, Math.min(1, r.actual / r.plan)) : (r.actual > 0 ? 1 : 0);
  return h('div', { class: ['meter', st?.cls], role: 'listitem' },
    h('div', { class: 'name', title: r.c.name }, r.c.name, h('span', { class: 'sub' }, GROUP_LABEL[cats.get(r.c.name)?.group] || r.c.group || '')),
    h('div', { class: 'track', 'aria-hidden': 'true' }, h('div', { class: 'fill', style: { width: `${(pct * 100).toFixed(1)}%` } })),
    h('div', { class: 'fig num' },
      h('span', null, money(r.actual), h('span', { class: 'muted' }, ` / ${money(r.plan, { whole: true })}`)),
      st ? h('span', { class: 'state' }, st.icon ? `${st.icon} ` : '', st.text) : null));
}

function trendTable(rows, selected, onSelect) {
  return h('div', { class: 'table-wrap' }, h('table', null,
    h('thead', null, h('tr', null, h('th', null, 'Pay period'), h('th', { class: 'num' }, 'Plan'), h('th', { class: 'num' }, 'Spent'), h('th', { class: 'num' }, 'Left / over'))),
    h('tbody', null, rows.map((r) => h('tr', { class: r.label === selected ? 'sel' : '' },
      h('td', null, h('button', { class: 'btn small ghost', onclick: () => onSelect(r.label) }, r.label)),
      h('td', { class: 'num' }, money(r.plan)),
      h('td', { class: 'num' }, r.future && !r.actual ? '—' : money(r.actual)),
      h('td', { class: 'num' }, r.future && !r.actual ? '' : r.actual > r.plan ? `${money(r.actual - r.plan)} over` : `${money(r.plan - r.actual)} left`))))));
}

function trendChart(rows, selected, onSelect) {
  const scroller = h('div', { class: 'chart-scroll' });
  const tip = h('div', { class: 'tooltip', hidden: true });
  const el = h('div', { class: 'chart' }, scroller, tip);

  function draw() {
    const W = Math.max(scroller.clientWidth || 640, rows.length * 18 + 70);
    const H = 240;
    const m = { t: 14, r: 10, b: 30, l: 58 };
    const iw = W - m.l - m.r;
    const ih = H - m.t - m.b;
    const top = Math.max(1, ...rows.map((r) => Math.max(r.actual, r.plan)));
    const step = niceStep(top / 4);
    const max = step * Math.ceil(top / step);
    const y = (v) => m.t + ih - (Math.max(0, Math.min(v, max)) / max) * ih;
    const band = iw / rows.length;
    const bw = Math.min(24, Math.max(3, band * 0.6));
    const svg = s('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Column chart of spending per pay period, with the plan for each period marked as a line' });

    const sel = rows.findIndex((r) => r.label === selected);
    if (sel >= 0) svg.append(s('rect', { class: 'selband', x: m.l + sel * band, y: m.t, width: band, height: ih, rx: 4 }));
    for (let v = step; v <= max + 1e-6; v += step) {
      const yy = Math.round(y(v)) + 0.5;
      svg.append(s('line', { class: 'gridline', x1: m.l, x2: W - m.r, y1: yy, y2: yy }));
    }
    for (let v = 0; v <= max + 1e-6; v += step) {
      svg.append(s('text', { class: 'tick', x: m.l - 8, y: y(v) + 4, 'text-anchor': 'end' }, money(v, { compact: true })));
    }

    rows.forEach((r, i) => {
      const cx = m.l + band * (i + 0.5);
      if (r.actual > 0) {
        const y0 = y(0), y1 = y(r.actual);
        const rad = Math.min(4, bw / 2, y0 - y1);
        const x0 = cx - bw / 2;
        svg.append(s('path', { class: 'bar', d: `M${x0},${y0}V${y1 + rad}Q${x0},${y1} ${x0 + rad},${y1}H${x0 + bw - rad}Q${x0 + bw},${y1} ${x0 + bw},${y1 + rad}V${y0}Z` }));
      }
      if (r.plan > 0) {
        const py = y(r.plan);
        const half = bw / 2 + Math.min(5, band * 0.15);
        svg.append(s('line', { class: 'plan-halo', x1: cx - half, x2: cx + half, y1: py, y2: py }));
        svg.append(s('line', { class: 'plan', x1: cx - half, x2: cx + half, y1: py, y2: py }));
      }
    });
    const base = Math.round(y(0)) + 0.5;
    svg.append(s('line', { class: 'baseline', x1: m.l, x2: W - m.r, y1: base, y2: base }));

    // Month labels, one per pair of half-month periods.
    const crowded = band * 2 < 34;
    rows.forEach((r, i) => {
      const p = parsePeriodLabel(r.label);
      if (!p || (p.half === 2 && i !== 0)) return;
      const next = rows[i + 1] && parsePeriodLabel(rows[i + 1].label);
      const end = p.half === 1 && next && next.m === p.m && next.y === p.y ? i + 1 : i;
      const showYear = p.m === 1 || i === 0;
      if (crowded && p.m % 2 === 0 && !showYear) return;
      const isSel = sel === i || sel === end;
      svg.append(s('text', { class: `tick${isSel ? ' sel' : ''}`, x: m.l + band * ((i + end) / 2 + 0.5), y: H - m.b + 18, 'text-anchor': 'middle' },
        `${MON[p.m - 1]}${showYear ? ` ’${String(p.y).slice(-2)}` : ''}`));
    });

    // Hover / focus targets: the whole column, bigger than the bar.
    rows.forEach((r, i) => {
      const hit = s('rect', {
        class: 'hit', x: m.l + i * band, y: m.t, width: band, height: ih + 22, tabindex: 0, role: 'button',
        'aria-label': `${r.label}: spent ${money(r.actual)}, plan ${money(r.plan)}`, 'aria-pressed': String(i === sel), 'data-focus': `bar:${r.label}`,
      });
      hit.addEventListener('mouseenter', () => show(i));
      hit.addEventListener('focus', () => show(i));
      hit.addEventListener('mouseleave', hide);
      hit.addEventListener('blur', hide);
      hit.addEventListener('click', () => onSelect(r.label));
      hit.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(r.label); }
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          e.preventDefault();
          const j = i + (e.key === 'ArrowRight' ? 1 : -1);
          svg.querySelectorAll('.hit')[j]?.focus();
        }
      });
      svg.append(hit);
    });

    function show(i) {
      const r = rows[i];
      clear(tip).append(
        h('div', { class: 't-title' }, r.label),
        h('div', { class: 't-row' }, h('span', { class: 'key' }, h('span', { class: 'sw-rect' }), 'Spent'), h('b', null, money(r.actual))),
        h('div', { class: 't-row' }, h('span', { class: 'key' }, h('span', { class: 'sw-line' }), 'Plan'), h('b', null, money(r.plan))),
        r.plan > 0 && (r.actual > 0 || !r.future)
          ? h('div', { class: 't-row' }, h('span', { class: 'key' }, r.actual > r.plan ? '▲ Over' : 'Left'), h('b', null, money(Math.abs(r.plan - r.actual))))
          : null);
      tip.hidden = false;
      const cx = m.l + band * (i + 0.5) - scroller.scrollLeft;
      const tw = tip.offsetWidth;
      let left = cx + bw / 2 + 10;
      if (left + tw > el.clientWidth) left = cx - bw / 2 - 10 - tw;
      tip.style.left = `${Math.max(0, left)}px`;
      tip.style.top = `${m.t}px`;
    }
    function hide() { tip.hidden = true; }

    clear(scroller).append(svg);
  }
  return { el, draw };
}
