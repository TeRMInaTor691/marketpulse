// Live page: paper trading (1 lot, no real orders) below the straddle chart.
// Data: paper.json on the 'paper' branch, written by scripts/paper.py from the 30-second Angel One loop (scripts/tick.py).
(() => {
  'use strict';
  const { $, el, ok, F, signCls, chart, lineChart, makeTable, seg, kpis } = window.MP;
  const RAW = window.MP_PAPER_RAW || 'https://raw.githubusercontent.com/marketpulse-in/marketpulse-in.github.io/paper/';
  const U = { NIFTY: 'Nifty', BANKNIFTY: 'Bank Nifty', CRUDEOIL: 'Crude oil', GOLD: 'Gold', SILVER: 'Silver' };
  const ST = { straddle: 'Short straddle', strangle: 'Short strangle', calendar: 'Double calendar', ema: '21/50 EMA short option' };
  const COL = { straddle: 'var(--s1)', strangle: 'var(--s2)', calendar: 'var(--s3)', ema: 'var(--s4)' };
  let P = null, started = false, pick = '', T = {};

  const rs = (v) => (ok(v) ? (v < 0 ? '−₹' : '₹') + Math.abs(Math.round(v)).toLocaleString('en-IN') : '—');
  const pnlEl = (v) => el('span', signCls(v), ok(v) ? (v > 0 ? '+' : '') + rs(v) : '—');
  const istDay = (iso) => String(iso || '').slice(0, 10);
  const when = (iso) => (iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' }) : '—');
  const today = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  const net = (p, k) => p.legs.reduce((s, l) => s - l.side * l[k], 0);   // per unit: + credit received / − debit paid
  const legsTxt = (p) => p.legs.map((l) => `${l.side < 0 ? 'Sell' : 'Buy'} ${Number(l.strike).toLocaleString('en-IN')} ${l.type === 'CE' ? 'call' : 'put'} ${F.dayShort(l.expiry)}`).join(' · ');
  const inPick = (r) => !pick || r.u === pick;
  const nAdj = (p) => (p.adjust || []).length;
  const adjEl = (v, p) => {   // count, with every roll listed on hover
    if (!v) return '—';
    const sp = el('span', 'linkish', String(v));
    sp.title = p.adjust.map((a) => `${when(a.t)} · delta ${a.before > 0 ? '+' : ''}${a.before} → ${a.after > 0 ? '+' : ''}${a.after} · `
      + a.moves.map((m) => `${m[0] === 'CE' ? 'call' : 'put'} ${Number(m[1]).toLocaleString('en-IN')} → ${Number(m[4]).toLocaleString('en-IN')}`).join(', ')).join('\n');
    return sp;
  };

  function paint() {
    const trades = (P.trades || []).filter(inPick), open = (P.open || []).filter(inPick), d0 = today();
    const realized = d3.sum(trades, (t) => t.pnl), mtm = d3.sum(open, (p) => p.mark_pnl);
    const todayR = d3.sum(trades.filter((t) => istDay(t.closed) === d0), (t) => t.pnl);
    const wins = trades.filter((t) => t.pnl > 0).length;
    const todayAll = todayR + d3.sum(open.filter((p) => p.strategy !== 'ema' || istDay(p.opened) === d0), (p) => p.mark_pnl);
    kpis($('#pt-kpis'), [
      { k: 'Total P&L', v: rs(realized + mtm), cls: signCls(realized + mtm), s: `${rs(realized)} booked · ${rs(mtm)} open` },
      { k: 'Today', v: rs(todayAll), cls: signCls(todayAll), s: 'booked today + open intraday trades' },
      { k: 'Open positions', v: F.int(open.length), s: open.length ? `${rs(mtm)} mark-to-market` : 'none right now' },
      { k: 'Closed trades', v: F.int(trades.length), s: trades.length ? `${Math.round((wins / trades.length) * 100)}% winners` : 'none yet' },
    ]);
    // scoreboard: underlying x strategy
    const rows = [];
    Object.keys(U).filter((u) => !pick || u === pick).forEach((u) => Object.keys(ST).forEach((s) => {
      const tr = (P.trades || []).filter((t) => t.u === u && t.strategy === s), op = (P.open || []).find((p) => p.u === u && p.strategy === s);
      const td = tr.filter((t) => istDay(t.closed) === d0);
      let status = '—';
      if (op) status = s === 'ema' ? `Short ${op.legs[0].type === 'CE' ? 'call' : 'put'} open` : 'Open';
      else if (td.length) status = td[td.length - 1].reason === 'stop-loss' ? 'Stop-loss hit' : td[td.length - 1].reason === 'exit time' ? 'Closed at exit time' : td[td.length - 1].reason;
      else if (s === 'ema') status = ((P.ema || {})[u] || {}).status === 'ok' ? 'Waiting for a cross' : (((P.ema || {})[u] || {}).status || 'Starting');
      else if (!((P.markets || {})[u] || {}).open) status = 'Market closed';
      const adjToday = d3.sum(td, nAdj) + (op ? nAdj(op) : 0);
      rows.push({ u, s, status, adj: s === 'straddle' || s === 'strangle' ? adjToday : null, today: d3.sum(td, (t) => t.pnl) + (op && (s !== 'ema' || istDay(op.opened) === d0) ? op.mark_pnl : 0), open: op ? op.mark_pnl : null,
        total: d3.sum(tr, (t) => t.pnl) + (op ? op.mark_pnl : 0), n: tr.length, win: tr.length ? (tr.filter((t) => t.pnl > 0).length / tr.length) * 100 : null,
        best: tr.length ? d3.max(tr, (t) => t.pnl) : null, worst: tr.length ? d3.min(tr, (t) => t.pnl) : null });
    }));
    T.score.set(rows);
    // cumulative booked P&L by day, one line per strategy
    const days = [...new Set(trades.map((t) => istDay(t.closed)))].sort();
    if (days.length < 2) $('#pt-chart').replaceChildren(el('p', 'empty', days.length ? 'The running total chart appears after the second trading day.' : 'No closed trades yet. The first ones close at today\'s exit time.'));
    else {
      const x = days.map((d) => d3.utcParse('%Y-%m-%d')(d));
      const series = Object.keys(ST).map((s) => { let c = 0; return { name: ST[s], color: COL[s], v: days.map((d) => (c += d3.sum(trades.filter((t) => t.strategy === s && istDay(t.closed) === d), (t) => t.pnl))) }; });
      chart($('#pt-chart'), (node, w) => lineChart(node, w, { height: 240, label: 'Cumulative booked paper P&L by strategy', x, series, ref: 0, yFmt: (v) => rs(v), tipFmt: (v) => rs(v) }));
    }
    $('#pt-legend').replaceChildren(...Object.keys(ST).map((s) => { const k = el('span', 'note'); const sw = el('span', '', '■ '); sw.style.color = COL[s]; k.append(sw, ST[s] + '   '); return k; }));
    T.open.set(open);
    T.ema.set(Object.keys(U).filter((u) => !pick || u === pick).map((u) => ({ u, ...((P.ema || {})[u] || {}), pos: (P.open || []).find((p) => p.u === u && p.strategy === 'ema') })));
    T.log.set(trades);
  }

  async function load() {
    try {
      const r = await fetch(RAW + 'paper.json', { cache: 'no-store' });
      if (!r.ok) throw new Error(r.status);
      const N = await r.json();
      if (P && P.updated && N.updated && N.updated < P.updated) return;   // the cached file is older than the last tick
      P = N;
    } catch (e) {
      if (!P) $('#pt-updated').textContent = 'Paper trading starts with the next market session; results will appear here.';
      return;
    }
    showUpdated();
    paint();
  }

  // every 30 s in market hours: the tick file carries open positions + today's closed trades (scripts/paper.py view())
  let lastPt = '';
  document.addEventListener('mp:tick', (ev) => {
    const pt = ev.detail && ev.detail.pt;
    if (!P || !pt || !pt.updated || pt.updated <= lastPt || (P.updated && pt.updated < P.updated)) return;
    lastPt = pt.updated;
    P.open = pt.open || [];
    const ids = new Set((pt.today || []).map((t) => t.id));
    P.trades = (P.trades || []).filter((t) => !ids.has(t.id)).concat(pt.today || []);
    P.updated = pt.updated;
    showUpdated();
    if (location.hash.split('/')[0] === '#live') paint();
  });
  function showUpdated() {
    const L = P.rules || {};
    $('#pt-updated').textContent = `Updated ${when(P.updated)} IST · P&L refreshes every 30 seconds in market hours · lots: ` + Object.entries(L.lots || {}).map(([u, q]) => `${U[u] || u} ${F.int(q)}`).join(', ');
  }

  function start() {
    if (started) return; started = true;
    T.score = makeTable($('#pt-score'), [
      { key: 'u', label: 'Underlying', fmt: (v) => U[v] || v },
      { key: 's', label: 'Strategy', fmt: (v) => ST[v] },
      { key: 'status', label: 'Today', wrap: true },
      { key: 'adj', label: 'Adj. today', num: true, fmt: (v) => (ok(v) ? F.int(v) : '—') },
      { key: 'today', label: 'Today ₹', num: true, fmt: pnlEl },
      { key: 'total', label: 'Total ₹', num: true, fmt: pnlEl },
      { key: 'n', label: 'Trades', num: true, fmt: (v) => F.int(v) },
      { key: 'win', label: 'Win %', num: true, fmt: (v) => (ok(v) ? Math.round(v) + '%' : '—') },
      { key: 'best', label: 'Best ₹', num: true, fmt: pnlEl },
      { key: 'worst', label: 'Worst ₹', num: true, fmt: pnlEl },
    ], { empty: 'No data yet.' });
    T.open = makeTable($('#pt-open'), [
      { key: 'u', label: 'Underlying', fmt: (v) => U[v] || v },
      { key: 'strategy', label: 'Strategy', fmt: (v) => ST[v] },
      { key: 'opened', label: 'Opened', fmt: when },
      { key: 'legs', label: 'Legs', sort: false, wrap: true, fmt: (v, p) => legsTxt(p) },
      { key: 'in', label: 'Entry (current legs)', num: true, get: (p) => net(p, 'entry'), fmt: (v) => (v < 0 ? 'Paid ' : 'Got ') + F.inr(Math.abs(v)) },
      { key: 'now', label: 'Now', num: true, get: (p) => net(p, 'mark'), fmt: (v) => F.inr(Math.abs(v)) },
      { key: 'delta', label: 'Net delta', num: true, fmt: (v) => (ok(v) ? (v > 0 ? '+' : '') + v.toFixed(2) : '—') },
      { key: 'adjn', label: 'Adj.', num: true, get: nAdj, fmt: (v, p) => adjEl(v, p) },
      { key: 'mark_pnl', label: 'P&L ₹', num: true, fmt: pnlEl },
      { key: 'sl', label: 'Stop-loss at', num: true, fmt: (v) => (ok(v) ? '−' + rs(v) : 'opposite cross') },
    ], { sort: { key: 'u', dir: 1 }, empty: 'No open paper positions.' });
    T.ema = makeTable($('#pt-ema'), [
      { key: 'u', label: 'Underlying', fmt: (v) => U[v] || v },
      { key: 'src', label: 'Price used', fmt: (v) => v || '—' },
      { key: 'close', label: 'Last 15-min close', num: true, fmt: (v) => F.inr(v) },
      { key: 'ema21', label: '21 EMA', num: true, fmt: (v) => F.inr(v) },
      { key: 'ema50', label: '50 EMA', num: true, fmt: (v) => F.inr(v) },
      { key: 'trend', label: 'Now', fmt: (v, r) => (r.status !== 'ok' ? (r.status || '—') : el('span', v === 'up' ? 'up' : 'down', v === 'up' ? '21 above 50' : '21 below 50')) },
      { key: 'last_cross', label: 'Last cross', sort: false, fmt: (v) => (v ? `${v.dir === 'up' ? 'Up' : 'Down'} · ${when(new Date(v.t * 1000).toISOString())}` : 'none yet') },
      { key: 'pos', label: 'Position', sort: false, fmt: (v) => (v ? `Short ${Number(v.legs[0].strike).toLocaleString('en-IN')} ${v.legs[0].type === 'CE' ? 'call' : 'put'} ${F.dayShort(v.legs[0].expiry)}` : '—') },
    ], { empty: 'No data yet.' });
    T.log = makeTable($('#pt-log'), [
      { key: 'closed', label: 'Closed', fmt: when },
      { key: 'u', label: 'Underlying', fmt: (v) => U[v] || v },
      { key: 'strategy', label: 'Strategy', fmt: (v) => ST[v] },
      { key: 'legs', label: 'Legs', sort: false, wrap: true, fmt: (v, p) => legsTxt(p) },
      { key: 'opened', label: 'Opened', fmt: when },
      { key: 'in', label: 'Entry', num: true, get: (p) => net(p, 'entry'), fmt: (v) => (v < 0 ? 'Paid ' : 'Got ') + F.inr(Math.abs(v)) },
      { key: 'out', label: 'Exit', num: true, get: (p) => net(p, 'exit'), fmt: (v) => F.inr(Math.abs(v)) },
      { key: 'adjn', label: 'Adj.', num: true, get: nAdj, fmt: (v, p) => adjEl(v, p) },
      { key: 'pnl', label: 'P&L ₹', num: true, fmt: pnlEl },
      { key: 'reason', label: 'Why closed', wrap: true, fmt: (v) => ({ 'exit time': 'Exit time', 'stop-loss': 'Stop-loss (30%)' })[v] || (v ? v[0].toUpperCase() + v.slice(1) : '—') },
    ], { sort: { key: 'closed', dir: -1 }, limit: () => 200, empty: 'No closed paper trades yet.' });
    seg('pt-u', (v) => { pick = v; if (P) paint(); });
    load();
    setInterval(() => { if (!document.hidden && location.hash.split('/')[0] === '#live') load(); }, 60 * 1000);
  }
  const check = () => { if (location.hash.split('/')[0] === '#live') start(); };
  addEventListener('hashchange', check);
  document.addEventListener('mp:ready', check);
  check();
})();
