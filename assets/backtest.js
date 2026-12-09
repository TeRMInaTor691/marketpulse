/* MarketPulse — Backtest page. A rule builder and a daily/weekly bar-by-bar engine that runs in the browser.
   Data: data/bt/index.json + data/bt/<id>.json (scripts/bt_data.py). Helpers come from app.js (window.MP). */
(function () {
  'use strict';
  const M = window.MP; if (!M) return;
  const { $, el, ok, F, signCls, chart, redraw, svgFor, measure, yAxisLeft, lineChart, makeTable, kpis, tipShow, tipHide, BASE, parseDay } = M;
  const page = document.querySelector('.page[data-page="backtest"]'); if (!page) return;

  // ================================================================ indicators
  // Each returns an array aligned with the bars (null while warming up).
  const I = {
    sma(v, n) { const o = Array(v.length).fill(null); let s = 0, c = 0; for (let i = 0; i < v.length; i++) { if (v[i] == null) { s = 0; c = 0; continue; } s += v[i]; c++; if (c > n) { s -= v[i - n]; c = n; } if (c === n) o[i] = s / n; } return o; },
    ema(v, n) { const o = Array(v.length).fill(null); const k = 2 / (n + 1); let e = null, s = 0, c = 0; for (let i = 0; i < v.length; i++) { if (v[i] == null) continue; if (e == null) { s += v[i]; c++; if (c === n) { e = s / n; o[i] = e; } } else { e = v[i] * k + e * (1 - k); o[i] = e; } } return o; },
    wilder(v, n) { const o = Array(v.length).fill(null); let e = null, s = 0, c = 0; for (let i = 0; i < v.length; i++) { if (v[i] == null) continue; if (e == null) { s += v[i]; c++; if (c === n) { e = s / n; o[i] = e; } } else { e = (e * (n - 1) + v[i]) / n; o[i] = e; } } return o; },
    rsi(c, n) { const g = c.map((x, i) => (i ? Math.max(0, x - c[i - 1]) : null)), l = c.map((x, i) => (i ? Math.max(0, c[i - 1] - x) : null)); const ag = I.wilder(g, n), al = I.wilder(l, n); return ag.map((a, i) => (a == null || al[i] == null ? null : al[i] === 0 ? 100 : 100 - 100 / (1 + a / al[i]))); },
    tr(B) { return B.c.map((x, i) => (i ? Math.max(B.h[i] - B.l[i], Math.abs(B.h[i] - B.c[i - 1]), Math.abs(B.l[i] - B.c[i - 1])) : B.h[i] - B.l[i])); },
    atr(B, n) { return I.wilder(I.tr(B), n); },
    hh(v, n) { const o = Array(v.length).fill(null); for (let i = n; i < v.length; i++) { let m = -Infinity; for (let j = i - n; j < i; j++) m = Math.max(m, v[j]); o[i] = m; } return o; },   // previous n bars, today excluded
    ll(v, n) { const o = Array(v.length).fill(null); for (let i = n; i < v.length; i++) { let m = Infinity; for (let j = i - n; j < i; j++) m = Math.min(m, v[j]); o[i] = m; } return o; },
    sd(v, n) { const o = Array(v.length).fill(null); for (let i = n - 1; i < v.length; i++) { let s = 0, q = 0; for (let j = i - n + 1; j <= i; j++) { s += v[j]; q += v[j] * v[j]; } o[i] = Math.sqrt(Math.max(0, q / n - (s / n) ** 2)); } return o; },
    supertrend(B, n, m) {
      const a = I.atr(B, n), N = B.c.length, st = Array(N).fill(null); let fu = null, fl = null, prev = null;
      for (let i = 0; i < N; i++) {
        if (a[i] == null) continue;
        const mid = (B.h[i] + B.l[i]) / 2, bu = mid + m * a[i], bl = mid - m * a[i];
        const nfu = fu == null || bu < fu || B.c[i - 1] > fu ? bu : fu, nfl = fl == null || bl > fl || B.c[i - 1] < fl ? bl : fl;
        let s; if (prev == null) s = B.c[i] <= nfu ? nfu : nfl; else if (prev === fu) s = B.c[i] <= nfu ? nfu : nfl; else s = B.c[i] >= nfl ? nfl : nfu;
        fu = nfu; fl = nfl; prev = s; st[i] = s;
      }
      return st;
    },
    adx(B, n) {
      const N = B.c.length, pdm = Array(N).fill(null), mdm = Array(N).fill(null);
      for (let i = 1; i < N; i++) { const up = B.h[i] - B.h[i - 1], dn = B.l[i - 1] - B.l[i]; pdm[i] = up > dn && up > 0 ? up : 0; mdm[i] = dn > up && dn > 0 ? dn : 0; }
      const tr = I.tr(B); tr[0] = null;
      const s = I.wilder(tr, n), p = I.wilder(pdm, n), q = I.wilder(mdm, n);
      const dx = s.map((t, i) => { if (!t || p[i] == null) return null; const a = (100 * p[i]) / t, b = (100 * q[i]) / t; return a + b ? (100 * Math.abs(a - b)) / (a + b) : 0; });
      return I.wilder(dx, n);
    },
  };

  // The operands a condition can compare. p = parameter names shown as number boxes; overlay = drawn on the price chart.
  const OPS = [
    { t: 'close', label: 'Close', p: [], overlay: false },
    { t: 'open', label: 'Open', p: [] },
    { t: 'high', label: 'High', p: [] },
    { t: 'low', label: 'Low', p: [] },
    { t: 'lag', label: 'Close, N bars ago', p: [['n', 1]] },
    { t: 'sma', label: 'SMA', p: [['n', 50]], overlay: true },
    { t: 'ema', label: 'EMA', p: [['n', 20]], overlay: true },
    { t: 'hh', label: 'Highest high (prior N)', p: [['n', 20]], overlay: true },
    { t: 'll', label: 'Lowest low (prior N)', p: [['n', 20]], overlay: true },
    { t: 'bbu', label: 'Bollinger upper', p: [['n', 20], ['k', 2]], overlay: true },
    { t: 'bbm', label: 'Bollinger middle', p: [['n', 20]], overlay: true },
    { t: 'bbl', label: 'Bollinger lower', p: [['n', 20], ['k', 2]], overlay: true },
    { t: 'st', label: 'Supertrend', p: [['n', 10], ['k', 3]], overlay: true },
    { t: 'rsi', label: 'RSI', p: [['n', 14]] },
    { t: 'roc', label: 'Rate of change %', p: [['n', 20]] },
    { t: 'macd', label: 'MACD line', p: [['n', 12], ['m', 26]] },
    { t: 'macds', label: 'MACD signal', p: [['n', 12], ['m', 26], ['k', 9]] },
    { t: 'adx', label: 'ADX', p: [['n', 14]] },
    { t: 'atrp', label: 'ATR % of close', p: [['n', 14]] },
    { t: 'dd', label: '% below N-bar high', p: [['n', 252]] },
    { t: 'num', label: 'Number', p: [['v', 0]] },
  ];
  const OP = Object.fromEntries(OPS.map((o) => [o.t, o]));
  const CMP = [['xa', 'crosses above'], ['xb', 'crosses below'], ['gt', 'is above'], ['lt', 'is below']];

  function series(B, o, cache) {
    const key = JSON.stringify(o);
    if (cache.has(key)) return cache.get(key);
    const n = Math.max(1, Math.round(+o.n || 1)), c = B.c; let r;
    switch (o.t) {
      case 'close': r = c; break; case 'open': r = B.o; break; case 'high': r = B.h; break; case 'low': r = B.l; break;
      case 'lag': r = c.map((x, i) => (i >= n ? c[i - n] : null)); break;
      case 'sma': case 'bbm': r = I.sma(c, n); break;
      case 'ema': r = I.ema(c, n); break;
      case 'hh': r = I.hh(B.h, n); break;
      case 'll': r = I.ll(B.l, n); break;
      case 'bbu': case 'bbl': { const m = I.sma(c, n), s = I.sd(c, n), k = +o.k || 2, sg = o.t === 'bbu' ? 1 : -1; r = m.map((x, i) => (x == null ? null : x + sg * k * s[i])); break; }
      case 'st': r = I.supertrend(B, n, +o.k || 3); break;
      case 'rsi': r = I.rsi(c, n); break;
      case 'roc': r = c.map((x, i) => (i >= n ? (100 * x) / c[i - n] - 100 : null)); break;
      case 'macd': case 'macds': { const a = I.ema(c, n), b = I.ema(c, Math.max(1, Math.round(+o.m || 26))); const l = a.map((x, i) => (x == null || b[i] == null ? null : x - b[i])); r = o.t === 'macd' ? l : I.ema(l, Math.max(1, Math.round(+o.k || 9))); break; }
      case 'adx': r = I.adx(B, n); break;
      case 'atrp': { const a = I.atr(B, n); r = a.map((x, i) => (x == null ? null : (100 * x) / c[i])); break; }
      case 'dd': { const h = B.h.map((x, i) => { let m = -Infinity; for (let j = Math.max(0, i - n + 1); j <= i; j++) m = Math.max(m, B.h[j]); return m; }); r = c.map((x, i) => (i >= n - 1 ? 100 - (100 * x) / h[i] : null)); break; }
      case 'num': r = c.map(() => +o.v); break;
      default: r = c.map(() => null);
    }
    cache.set(key, r); return r;
  }

  // ================================================================ data
  const cacheData = new Map();
  async function getJ(p) { const r = await fetch(`${BASE}data/bt/${p}.json`); if (!r.ok) throw new Error(`${p}: HTTP ${r.status}`); return r.json(); }
  async function loadSeries(id) { if (!cacheData.has(id)) cacheData.set(id, getJ(id).catch((e) => { cacheData.delete(id); throw e; })); return cacheData.get(id); }

  // bars from the stored rows: optional roll back-adjustment (MCX), optional weekly resample
  function bars(d, weekly, adjust) {
    const R = d.rows; const N = R.length;
    const f = Array(N).fill(1);
    if (adjust && d.rolls && d.rolls.length) {
      const roll = new Set(d.rolls); let mult = 1;
      for (let i = N - 1; i >= 1; i--) { f[i] = mult; if (roll.has(R[i][0])) { const g = R[i][1] / R[i - 1][4]; if (g > 0 && isFinite(g)) mult *= g; } }
      f[0] = mult;
    }
    let B = { d: [], o: [], h: [], l: [], c: [], roll: [] };
    const rollSet = new Set(d.rolls || []);
    R.forEach((r, i) => { B.d.push(r[0]); B.o.push(r[1] * f[i]); B.h.push(r[2] * f[i]); B.l.push(r[3] * f[i]); B.c.push(r[4] * f[i]); B.roll.push(rollSet.has(r[0])); });
    if (!weekly) return B;
    const W = { d: [], o: [], h: [], l: [], c: [], roll: [] }; let wk = null;
    const weekOf = (s) => { const t = Date.parse(s + 'T00:00:00Z'); const day = (new Date(t).getUTCDay() + 6) % 7; return t - day * 864e5; };
    B.d.forEach((s, i) => {
      const w = weekOf(s);
      if (w !== wk) { wk = w; W.d.push(s); W.o.push(B.o[i]); W.h.push(B.h[i]); W.l.push(B.l[i]); W.c.push(B.c[i]); W.roll.push(B.roll[i]); }
      else { const k = W.d.length - 1; W.d[k] = s; W.h[k] = Math.max(W.h[k], B.h[i]); W.l[k] = Math.min(W.l[k], B.l[i]); W.c[k] = B.c[i]; W.roll[k] = W.roll[k] || B.roll[i]; }
    });
    return W;
  }

  // ================================================================ engine
  function run(S, B, meta) {
    const cache = new Map(); const N = B.c.length;
    const cond = (c) => ({ A: series(B, c.a, cache), Z: series(B, c.b, cache), op: c.op });
    const E = S.entry.conds.map(cond), X = S.exit.conds.map(cond);
    const test = (C, all, i) => {
      if (!C.length) return false;
      const r = C.map(({ A, Z, op }) => {
        const a = A[i], b = Z[i]; if (a == null || b == null) return false;
        if (op === 'gt') return a > b; if (op === 'lt') return a < b;
        const pa = A[i - 1], pb = Z[i - 1]; if (pa == null || pb == null) return false;
        return op === 'xa' ? pa <= pb && a > b : pa >= pb && a < b;
      });
      return all ? r.every(Boolean) : r.some(Boolean);
    };
    const atr = S.atrStop > 0 ? I.atr(B, 14) : null;
    let i0 = B.d.findIndex((d) => d >= S.from); if (i0 < 0) i0 = N; if (i0 < 1) i0 = 1;
    let i1 = N - 1; while (i1 >= 0 && B.d[i1] > S.to) i1--;
    if (i1 - i0 < 5) return { err: 'Too few bars in this date range.' };

    const side = S.dir === 'short' ? -1 : 1, cost = (+S.cost || 0) / 100, slip = (+S.slip || 0) / 100;
    const pv = meta.point_value || 1;
    let cash = +S.capital, units = 0, entry = null, pending = null, dead = false;
    const trades = [], eq = [], bh = [], dates = [], inMkt = [];
    const fill = (px, dir) => px * (1 + dir * slip);   // slippage always against us
    const equityAt = (px) => cash + units * px;
    function open(i, px, why) {
      px = fill(px, side);
      const e = equityAt(px);
      const u = S.size === 'lots' ? (+S.lots || 1) * pv : (e * ((+S.alloc || 100) / 100) * (+S.lev || 1)) / px;
      if (!(u > 0) || e <= 0) return;
      units = side * u; const fee = u * px * cost; cash -= units * px + fee;
      entry = { i, d: B.d[i], px, fee, peak: px, trough: px, atr: atr ? atr[i - (S.fill === 'close' ? 0 : 1)] : null, why };
    }
    function close(i, px, why) {
      px = fill(px, -side);
      const u = Math.abs(units), fee = u * px * cost;
      cash += units * px - fee;
      const pnl = units * (px - entry.px) - entry.fee - fee;
      trades.push({ n: trades.length + 1, side: side > 0 ? 'Long' : 'Short', in: entry.d, inPx: entry.px, out: B.d[i], outPx: px, bars: i - entry.i, pnl, ret: (100 * side * (px - entry.px)) / entry.px - 100 * cost * (1 + px / entry.px), why });
      units = 0; entry = null;
    }
    const bh0 = B.o[i0] * (1 + cost);   // buy & hold: in at the first bar's open, costs included
    for (let i = i0; i <= i1; i++) {
      if (!dead) {
        // 1. orders placed at yesterday's close fill at today's open
        if (pending) { if (pending.t === 'open' && !entry) open(i, B.o[i], pending.why); else if (pending.t === 'close' && entry) close(i, B.o[i], pending.why); pending = null; }
        // 2. stops and targets inside today's bar (a stop wins if both are touched the same day)
        if (entry) {
          const L = side > 0, e = entry; const lv = [];
          if (S.sl > 0) lv.push([L ? e.px * (1 - S.sl / 100) : e.px * (1 + S.sl / 100), 'Stop loss']);
          if (S.atrStop > 0 && e.atr) lv.push([L ? e.px - S.atrStop * e.atr : e.px + S.atrStop * e.atr, 'ATR stop']);
          if (S.trail > 0) lv.push([L ? e.peak * (1 - S.trail / 100) : e.trough * (1 + S.trail / 100), 'Trailing stop']);
          let hit = null;
          if (lv.length) {
            const best = lv.reduce((a, b) => (L ? (b[0] > a[0] ? b : a) : (b[0] < a[0] ? b : a)));
            if (L ? B.l[i] <= best[0] : B.h[i] >= best[0]) hit = [e.i === i ? best[0] : (L ? Math.min(B.o[i], best[0]) : Math.max(B.o[i], best[0])), best[1]];
          }
          if (!hit && S.tp > 0) { const t = L ? e.px * (1 + S.tp / 100) : e.px * (1 - S.tp / 100); if (L ? B.h[i] >= t : B.l[i] <= t) hit = [e.i === i ? t : (L ? Math.max(B.o[i], t) : Math.min(B.o[i], t)), 'Target']; }
          if (hit) close(i, hit[0], hit[1]);
          else { e.peak = Math.max(e.peak, B.h[i]); e.trough = Math.min(e.trough, B.l[i]); }
        }
        // 3. signals at today's close
        if (i < i1) {
          if (entry) {
            let why = null;
            if (test(X, S.exit.mode !== 'any', i)) why = 'Exit rule';
            else if (S.maxBars > 0 && i - entry.i >= S.maxBars) why = 'Time exit';
            if (why) { if (S.fill === 'close') close(i, B.c[i], why); else pending = { t: 'close', why }; }
          } else if (test(E, S.entry.mode !== 'any', i)) {
            if (S.fill === 'close') open(i, B.c[i], 'Entry rule'); else pending = { t: 'open', why: 'Entry rule' };
          }
        }
        if (equityAt(B.c[i]) <= 0) { if (entry) close(i, B.c[i], 'Account wiped out'); dead = true; }
      }
      dates.push(B.d[i]); eq.push(Math.max(0, equityAt(B.c[i]))); bh.push((+S.capital * B.c[i]) / bh0); inMkt.push(!!entry);
    }
    if (entry) close(i1, B.c[i1], 'Still open at end');
    eq[eq.length - 1] = cash;
    return { dates, eq, bh, inMkt, trades, i0, i1, cache };
  }

  function stats(R, S, weekly) {
    const ppy = weekly ? 52 : 252, eq = R.eq, n = eq.length, cap = +S.capital;
    const yrs = Math.max(1 / 365, (Date.parse(R.dates[n - 1]) - Date.parse(R.dates[0])) / (365.25 * 864e5));
    const cagr = (v) => (v[n - 1] > 0 ? 100 * ((v[n - 1] / cap) ** (1 / yrs) - 1) : -100);
    const mdd = (v) => { let pk = -Infinity, m = 0; v.forEach((x) => { pk = Math.max(pk, x); if (pk > 0) m = Math.min(m, x / pk - 1); }); return 100 * m; };
    const rets = (v) => v.slice(1).map((x, i) => (v[i] > 0 ? x / v[i] - 1 : 0));
    const sharpe = (v) => { const r = rets(v); const mu = d3.mean(r), sd = d3.deviation(r); return sd ? (mu / sd) * Math.sqrt(ppy) : null; };
    const sortino = (v) => { const r = rets(v); const mu = d3.mean(r); const dn = Math.sqrt(d3.mean(r.map((x) => Math.min(0, x) ** 2))); return dn ? (mu / dn) * Math.sqrt(ppy) : null; };
    const T = R.trades, wins = T.filter((t) => t.pnl > 0), loss = T.filter((t) => t.pnl <= 0);
    const gw = d3.sum(wins, (t) => t.pnl), gl = -d3.sum(loss, (t) => t.pnl);
    return {
      total: 100 * (eq[n - 1] / cap - 1), cagr: cagr(eq), mdd: mdd(eq), sharpe: sharpe(eq), sortino: sortino(eq),
      bhTotal: 100 * (R.bh[n - 1] / cap - 1), bhCagr: cagr(R.bh), bhMdd: mdd(R.bh), bhSharpe: sharpe(R.bh),
      trades: T.length, win: T.length ? (100 * wins.length) / T.length : null, pf: gl > 0 ? gw / gl : (gw > 0 ? Infinity : null),
      avg: T.length ? d3.mean(T, (t) => t.ret) : null, avgW: wins.length ? d3.mean(wins, (t) => t.ret) : null, avgL: loss.length ? d3.mean(loss, (t) => t.ret) : null,
      hold: T.length ? d3.mean(T, (t) => t.bars) : null, expo: (100 * R.inMkt.filter(Boolean).length) / n,
      best: d3.max(T, (t) => t.ret), worst: d3.min(T, (t) => t.ret), yrs, final: eq[n - 1],
    };
  }

  // ================================================================ presets
  const C = (a, op, b) => ({ a, op, b });
  const PRESETS = [
    { id: 'gx', name: 'Golden cross: SMA 50 / SMA 200', s: { entry: { mode: 'all', conds: [C({ t: 'sma', n: 50 }, 'xa', { t: 'sma', n: 200 })] }, exit: { mode: 'all', conds: [C({ t: 'sma', n: 50 }, 'xb', { t: 'sma', n: 200 })] } } },
    { id: 'ema', name: 'EMA 20 / 50 crossover + 2× ATR stop', s: { entry: { mode: 'all', conds: [C({ t: 'ema', n: 20 }, 'xa', { t: 'ema', n: 50 })] }, exit: { mode: 'all', conds: [C({ t: 'ema', n: 20 }, 'xb', { t: 'ema', n: 50 })] }, atrStop: 2 } },
    { id: 'trend200', name: 'Close above / below 200-day SMA', s: { entry: { mode: 'all', conds: [C({ t: 'close' }, 'xa', { t: 'sma', n: 200 })] }, exit: { mode: 'all', conds: [C({ t: 'close' }, 'xb', { t: 'sma', n: 200 })] } } },
    { id: 'w30', name: '30-week moving average (weekly bars)', s: { bar: 'w', entry: { mode: 'all', conds: [C({ t: 'close' }, 'xa', { t: 'sma', n: 30 })] }, exit: { mode: 'all', conds: [C({ t: 'close' }, 'xb', { t: 'sma', n: 30 })] } } },
    { id: 'donchian', name: 'Donchian breakout 55 / 20 (turtle)', s: { entry: { mode: 'all', conds: [C({ t: 'close' }, 'gt', { t: 'hh', n: 55 })] }, exit: { mode: 'all', conds: [C({ t: 'close' }, 'lt', { t: 'll', n: 20 })] } } },
    { id: 'rsi2', name: 'RSI(2) dip-buying in an uptrend', s: { entry: { mode: 'all', conds: [C({ t: 'rsi', n: 2 }, 'lt', { t: 'num', v: 10 }), C({ t: 'close' }, 'gt', { t: 'sma', n: 200 })] }, exit: { mode: 'any', conds: [C({ t: 'close' }, 'gt', { t: 'sma', n: 5 })] }, maxBars: 10 } },
    { id: 'bb', name: 'Bollinger band mean reversion', s: { entry: { mode: 'all', conds: [C({ t: 'close' }, 'lt', { t: 'bbl', n: 20, k: 2 })] }, exit: { mode: 'all', conds: [C({ t: 'close' }, 'gt', { t: 'bbm', n: 20 })] }, sl: 5 } },
    { id: 'st', name: 'Supertrend (10, 3)', s: { entry: { mode: 'all', conds: [C({ t: 'close' }, 'xa', { t: 'st', n: 10, k: 3 })] }, exit: { mode: 'all', conds: [C({ t: 'close' }, 'xb', { t: 'st', n: 10, k: 3 })] } } },
    { id: 'macd', name: 'MACD crosses signal, ADX above 20', s: { entry: { mode: 'all', conds: [C({ t: 'macd', n: 12, m: 26 }, 'xa', { t: 'macds', n: 12, m: 26, k: 9 }), C({ t: 'adx', n: 14 }, 'gt', { t: 'num', v: 20 })] }, exit: { mode: 'all', conds: [C({ t: 'macd', n: 12, m: 26 }, 'xb', { t: 'macds', n: 12, m: 26, k: 9 })] } } },
    { id: 'dip', name: 'Buy 10% dips from the 1-year high, 15% target', s: { entry: { mode: 'all', conds: [C({ t: 'dd', n: 252 }, 'xa', { t: 'num', v: 10 })] }, exit: { mode: 'all', conds: [] }, tp: 15, sl: 10 } },
  ];
  const DEFAULT = { inst: 'nifty50', bar: 'd', dir: 'long', from: '2010-01-01', to: '', capital: 1000000, size: 'pct', alloc: 100, lev: 1, lots: 1, cost: 0.05, slip: 0.02, fill: 'open', adjust: true, sl: 0, tp: 0, trail: 0, atrStop: 0, maxBars: 0, preset: 'gx', mode: 'rules', o: null };
  const clone = (o) => JSON.parse(JSON.stringify(o));
  function fromPreset(id, base) {
    const p = PRESETS.find((x) => x.id === id) || PRESETS[0];
    const s = Object.assign(clone(base || DEFAULT), { sl: 0, tp: 0, trail: 0, atrStop: 0, maxBars: 0, bar: 'd' }, clone(p.s), { preset: p.id });
    return s;
  }


  // ================================================================ options (Nifty / Bank Nifty, end of day)
  // Chains: data/opt/<U>/<YYYY>.json (scripts/opt_data.py). Each day: s spot, lot, x {expiry: [[strike, ce, pe, ce_contracts, pe_contracts]]}
  const OU = { NIFTY: { name: 'Nifty 50', bt: 'nifty50' }, BANKNIFTY: { name: 'Nifty Bank', bt: 'banknifty' } };
  const BAND = 0.12, RATE = 0.065;
  const chainCache = new Map();
  async function getOpt(p) { const r = await fetch(`${BASE}data/opt/${p}.json`); if (!r.ok) throw new Error(`${p}: HTTP ${r.status}`); return r.json(); }
  function loadYear(u, y) { const k = u + y; if (!chainCache.has(k)) chainCache.set(k, getOpt(`${u}/${y}`).catch((e) => { chainCache.delete(k); throw e; })); return chainCache.get(k); }
  // Black-Scholes on the spot with r = 6.5%, no dividends; used only to pick strikes by delta
  const erf = (x) => { const s = Math.sign(x); x = Math.abs(x); const t = 1 / (1 + 0.3275911 * x); return s * (1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x)); };
  const Nd = (x) => 0.5 * (1 + erf(x / Math.SQRT2));
  function bs(type, S0, K, T, sg) { const d1 = (Math.log(S0 / K) + (RATE + sg * sg / 2) * T) / (sg * Math.sqrt(T)), d2 = d1 - sg * Math.sqrt(T); return type === 'CE' ? { p: S0 * Nd(d1) - K * Math.exp(-RATE * T) * Nd(d2), d: Nd(d1) } : { p: K * Math.exp(-RATE * T) * Nd(-d2) - S0 * Nd(-d1), d: Nd(d1) - 1 }; }
  function deltaOf(type, S0, K, T, px) { let lo = 0.01, hi = 3; for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (bs(type, S0, K, T, m).p > px) hi = m; else lo = m; } return bs(type, S0, K, T, (lo + hi) / 2).d; }

  function pickStrike(rows, s, leg, T) {
    const col = leg.type === 'CE' ? 1 : 2;
    const priced = rows.filter((r) => r[col] != null && r[col] > 0);
    if (!priced.length) return null;
    const atm = priced.reduce((a, r) => (Math.abs(r[0] - s) < Math.abs(a[0] - s) ? r : a));
    const v = +leg.v || 0; let pick = atm;
    if (leg.m === 'steps') {
      const i = priced.indexOf(atm) + (leg.type === 'CE' ? 1 : -1) * Math.round(v);
      pick = priced[Math.max(0, Math.min(priced.length - 1, i))];
    } else if (leg.m === 'pct') {
      const t = s * (1 + (leg.type === 'CE' ? 1 : -1) * v / 100);
      pick = priced.reduce((a, r) => (Math.abs(r[0] - t) < Math.abs(a[0] - t) ? r : a));
    } else if (leg.m === 'prem') {
      const otm = priced.filter((r) => (leg.type === 'CE' ? r[0] >= atm[0] : r[0] <= atm[0]));
      pick = otm.reduce((a, r) => (Math.abs(r[col] - v) < Math.abs(a[col] - v) ? r : a), otm[0] || atm);
    } else if (leg.m === 'delta') {
      const tgt = Math.abs(v); let best = null, bd = Infinity;
      priced.forEach((r) => { const d = Math.abs(deltaOf(leg.type, s, r[0], T, r[col])); if (Math.abs(d - tgt) < bd) { bd = Math.abs(d - tgt); best = r; } });
      pick = best || atm;
    }
    return { k: pick[0], px: pick[col] };
  }

  function condTester(B, cache) {
    return (R, i) => {
      if (!R.conds.length) return true;
      const r = R.conds.map((c) => {
        const A = series(B, c.a, cache), Z = series(B, c.b, cache); const a = A[i], b = Z[i];
        if (a == null || b == null) return false;
        if (c.op === 'gt') return a > b; if (c.op === 'lt') return a < b;
        const pa = A[i - 1], pb = Z[i - 1]; if (pa == null || pb == null) return false;
        return c.op === 'xa' ? pa <= pb && a > b : pa >= pb && a < b;
      });
      return R.mode === 'any' ? r.some(Boolean) : r.every(Boolean);
    };
  }

  function runOpt(S, days, Bu) {
    const O = S.o, cap = +S.capital;
    const T = Object.keys(days).sort().filter((d) => d >= (S.from || '0') && d <= (S.to || '9'));
    if (T.length < 5) return { err: 'No option data for this period.' };
    // underlying bars: full index history before the first option day (indicator warm-up), then one bar per option day
    const pre = Bu.d.findIndex((d) => d >= T[0]); const cut = pre < 0 ? Bu.d.length : pre;
    const bi = new Map(Bu.d.map((d, i) => [d, i]));
    const B = { d: Bu.d.slice(0, cut), o: Bu.o.slice(0, cut), h: Bu.h.slice(0, cut), l: Bu.l.slice(0, cut), c: Bu.c.slice(0, cut) };
    T.forEach((d) => { const i = bi.get(d); const s = days[d].s; B.d.push(d); if (i != null) { B.o.push(Bu.o[i]); B.h.push(Bu.h[i]); B.l.push(Bu.l[i]); B.c.push(Bu.c[i]); } else { B.o.push(s); B.h.push(s); B.l.push(s); B.c.push(s); } });
    const i0 = cut, cache = new Map(), pass = condTester(B, cache);
    const spotOn = (d) => (days[d] ? days[d].s : (bi.has(d) ? Bu.c[bi.get(d)] : null));
    // expiry cycles
    const all = new Set(); T.forEach((d) => Object.keys(days[d].x).forEach((e) => all.add(e)));
    let exps = [...all].sort();
    if (O.exp === 'm') { const by = new Map(); exps.forEach((e) => by.set(e.slice(0, 7), e)); exps = [...by.values()]; }
    const before = (d) => d3.bisectLeft(T, d);   // number of option days strictly before d
    const plan = new Map();   // entry day -> expiry
    exps.forEach((X) => { const k = before(X) - Math.max(1, Math.round(+O.entry || 1)); if (k >= 0 && k < T.length && X <= T[T.length - 1] && !plan.has(T[k])) plan.set(T[k], X); });

    let lastLot = 0, cash = cap, pos = null; const trades = [], eq = [], bh = [], inMkt = []; let skipped = 0, filtered = 0;
    const fee = +O.fee || 0, slip = +O.slip || 0, mult = Math.max(1, Math.round(+O.lots || 1));
    const s0 = days[T[0]].s;
    const intrinsic = (type, k, s) => (type === 'CE' ? Math.max(0, s - k) : Math.max(0, k - s));
    function mark(L, d) {
      const day = days[d], s = day ? day.s : spotOn(d);
      if (d >= pos.X) return intrinsic(L.type, L.k, spotOn(pos.X) || s);
      const row = day && day.x[pos.X] && day.x[pos.X].find((r) => r[0] === L.k);
      const v = row ? row[L.type === 'CE' ? 1 : 2] : null;
      if (v != null) return v;
      return Math.abs(L.k / s - 1) > BAND ? intrinsic(L.type, L.k, s) : L.last;
    }
    const value = (marks) => pos.legs.reduce((a, L, j) => a + L.side * L.q * pos.lot * marks[j], 0);
    function exit(j, why, atExpiry) {
      const d = T[j];
      const marks = pos.legs.map((L) => mark(L, d));
      const fills = atExpiry ? marks : marks.map((m, n) => Math.max(0, m - pos.legs[n].side * slip));
      const fees = atExpiry ? 0 : fee * pos.legs.length;
      cash += value(fills) - fees;
      const pnl = pos.legs.reduce((a, L, n) => a + L.side * L.q * pos.lot * (fills[n] - L.px), 0) - pos.fees - fees;
      trades.push({ n: trades.length + 1, in: pos.d, out: d, exp: pos.X, bars: j - pos.j, legs: pos.legs.map((L) => `${L.side > 0 ? 'Buy' : 'Sell'} ${L.q > 1 ? L.q + '× ' : ''}${F.int(L.k)} ${L.type} @ ${L.px.toFixed(2)}`).join(' · '),
        prem: -pos.legs.reduce((a, L) => a + L.side * L.q * pos.lot * L.px, 0), lot: pos.lot, pnl, ret: (100 * pnl) / cap, why, side: 'Options', inPx: 0, outPx: 0 });
      pos = null;
    }
    for (let j = 0; j < T.length; j++) {
      const d = T[j], day = days[d]; if (day.lot) lastLot = day.lot;
      if (pos) {
        pos.legs.forEach((L) => { const m = mark(L, d); if (m != null) L.last = m; });
        if (d >= pos.X) exit(j, 'Expiry', true);
        else if (+O.exitDays > 0 && j >= before(pos.X) - Math.round(+O.exitDays)) exit(j, 'Time exit', false);
        else if (+O.tp > 0 || +O.sl > 0) {
          const base = Math.abs(pos.legs.reduce((a, L) => a + L.side * L.q * L.px, 0));
          const pl = pos.legs.reduce((a, L) => a + L.side * L.q * ((L.last != null ? L.last : L.px) - L.px), 0);
          if (+O.sl > 0 && pl <= -(+O.sl / 100) * base) exit(j, 'Stop loss', false);
          else if (+O.tp > 0 && pl >= (+O.tp / 100) * base) exit(j, 'Target', false);
        }
      }
      if (!pos && plan.has(d)) {
        const X = plan.get(d);
        if (!pass(O.filter, i0 + j)) filtered++;
        else {
          const rows = day.x[X]; const Ty = Math.max(0.5, (Date.parse(X) - Date.parse(d)) / 864e5) / 365;
          const legs = rows ? O.legs.map((L) => { const p = pickStrike(rows, day.s, L, Ty); return p ? { type: L.type, side: L.side === 'buy' ? 1 : -1, q: Math.max(1, Math.round(+L.lots || 1)) * mult, k: p.k, px: p.px } : null; }) : [];
          if (!O.legs.length || !rows || legs.some((L) => !L) || !lastLot) skipped++;
          else {
            legs.forEach((L) => { L.px = Math.max(0.05, L.px + L.side * slip); L.last = L.px; });
            pos = { d, j, X, lot: lastLot, legs, fees: fee * legs.length };
            cash -= legs.reduce((a, L) => a + L.side * L.q * lastLot * L.px, 0) + pos.fees;
          }
        }
      }
      const e = cash + (pos ? value(pos.legs.map((L) => (L.last != null ? L.last : L.px))) : 0);
      eq.push(e); bh.push((cap * day.s) / s0); inMkt.push(!!pos);
    }
    if (pos) { const j = T.length - 1; const p = pos; exit(j, 'Still open at end', false); trades[trades.length - 1].exp = p.X; eq[eq.length - 1] = cash; }
    return { dates: T, eq, bh, inMkt, trades, i0, i1: i0 + T.length - 1, cache, B, skipped, filtered, cycles: plan.size };
  }

  const OPRESETS = [
    { id: 'ss', name: 'Short ATM straddle, weekly, 2 days before expiry', o: { exp: 'w', entry: 2, exitDays: 0, tp: 0, sl: 0, legs: [{ side: 'sell', type: 'CE', m: 'steps', v: 0, lots: 1 }, { side: 'sell', type: 'PE', m: 'steps', v: 0, lots: 1 }] } },
    { id: 'sstr', name: 'Short 2% OTM strangle, monthly, 50% target, 100% stop', o: { exp: 'm', entry: 20, exitDays: 0, tp: 50, sl: 100, legs: [{ side: 'sell', type: 'CE', m: 'pct', v: 2, lots: 1 }, { side: 'sell', type: 'PE', m: 'pct', v: 2, lots: 1 }] } },
    { id: 'ic', name: 'Iron condor: sell 0.20Δ, buy 0.10Δ, monthly', o: { exp: 'm', entry: 20, exitDays: 3, tp: 0, sl: 0, legs: [{ side: 'sell', type: 'CE', m: 'delta', v: 0.2, lots: 1 }, { side: 'buy', type: 'CE', m: 'delta', v: 0.1, lots: 1 }, { side: 'sell', type: 'PE', m: 'delta', v: 0.2, lots: 1 }, { side: 'buy', type: 'PE', m: 'delta', v: 0.1, lots: 1 }] } },
    { id: 'prem', name: 'Sell ₹30-premium strangle, weekly, 200% stop', o: { exp: 'w', entry: 3, exitDays: 0, tp: 0, sl: 200, legs: [{ side: 'sell', type: 'CE', m: 'prem', v: 30, lots: 1 }, { side: 'sell', type: 'PE', m: 'prem', v: 30, lots: 1 }] } },
    { id: 'ls', name: 'Long ATM straddle, weekly, 3 days before expiry', o: { exp: 'w', entry: 3, exitDays: 0, tp: 0, sl: 0, legs: [{ side: 'buy', type: 'CE', m: 'steps', v: 0, lots: 1 }, { side: 'buy', type: 'PE', m: 'steps', v: 0, lots: 1 }] } },
    { id: 'bps', name: 'Bull put spread when above 50-day SMA, monthly', o: { exp: 'm', entry: 15, exitDays: 0, tp: 0, sl: 0, legs: [{ side: 'sell', type: 'PE', m: 'steps', v: 2, lots: 1 }, { side: 'buy', type: 'PE', m: 'steps', v: 8, lots: 1 }], filter: { mode: 'all', conds: [C({ t: 'close' }, 'gt', { t: 'sma', n: 50 })] } } },
    { id: 'lc', name: 'Buy OTM call when above 200-day SMA, monthly', o: { exp: 'm', entry: 20, exitDays: 5, tp: 100, sl: 50, legs: [{ side: 'buy', type: 'CE', m: 'steps', v: 1, lots: 1 }], filter: { mode: 'all', conds: [C({ t: 'close' }, 'gt', { t: 'sma', n: 200 })] } } },
    { id: 'hedge', name: 'Tail hedge: buy 5% OTM put every month', o: { exp: 'm', entry: 20, exitDays: 0, tp: 0, sl: 0, legs: [{ side: 'buy', type: 'PE', m: 'pct', v: 5, lots: 1 }] } },
  ];
  const ODEFAULT = { u: 'NIFTY', exp: 'w', entry: 2, exitDays: 0, tp: 0, sl: 0, lots: 1, fee: 40, slip: 0.5, preset: 'ss', filter: { mode: 'all', conds: [] }, legs: [] };
  function oFromPreset(id, base) {
    const p = OPRESETS.find((x) => x.id === id) || OPRESETS[0];
    return Object.assign(clone(base || ODEFAULT), { filter: { mode: 'all', conds: [] } }, clone(p.o), { preset: p.id });
  }
  const LEGM = [['steps', 'Strikes OTM (0 = ATM)'], ['pct', '% OTM'], ['prem', 'Premium near ₹'], ['delta', 'Delta near']];
  function legsUI() {
    const box = q('bt-legs'); box.replaceChildren();
    if (!S.o.legs.length) box.append(el('p', 'note', 'Add at least one leg.'));
    S.o.legs.forEach((L, k) => {
      const row = el('div', 'bt-cond');
      const sel = (opts, val, set, label) => { const s = el('select'); s.setAttribute('aria-label', label); opts.forEach(([v, t]) => { const o = el('option', '', t); o.value = v; if (v === val) o.selected = true; s.append(o); }); s.addEventListener('change', () => { set(s.value); oChanged(); }); return s; };
      row.append(sel([['sell', 'Sell'], ['buy', 'Buy']], L.side, (v) => { L.side = v; }, 'Buy or sell'));
      row.append(num(L.lots || 1, (v) => { L.lots = Math.max(1, Math.round(v)); }, { label: 'Lots', min: 1, step: 1 }), el('span', 'bt-lab', 'lot'));
      row.append(sel([['CE', 'Call (CE)'], ['PE', 'Put (PE)']], L.type, (v) => { L.type = v; }, 'Call or put'));
      row.append(el('span', 'bt-lab', 'strike by'));
      row.append(sel(LEGM, L.m, (v) => { L.m = v; L.v = { steps: 0, pct: 2, prem: 30, delta: 0.2 }[v]; legsUI(); }, 'Strike rule'));
      row.append(num(L.v, (v) => { L.v = v; }, { label: 'Strike value', step: 'any' }));
      const x = el('button', 'bt-x', '×'); x.type = 'button'; x.setAttribute('aria-label', 'Remove leg');
      x.addEventListener('click', () => { S.o.legs.splice(k, 1); legsUI(); oChanged(); });
      row.append(x); box.append(row);
    });
    q('bt-leg-add').disabled = S.o.legs.length >= 4;
  }
  function oChanged() { S.o.preset = ''; q('bt-opreset').value = ''; schedule(); }
  function paintOpt() {
    setSeg('bt-ou', S.o.u); setSeg('bt-oexp', S.o.exp);
    q('bt-opreset').value = OPRESETS.some((p) => p.id === S.o.preset) ? S.o.preset : '';
    ['entry', 'exitDays', 'tp', 'sl', 'lots', 'fee', 'slip'].forEach((k) => { q('bt-o' + k).value = S.o[k] || 0; });
    const r = OIDX && OIDX.range && OIDX.range[S.o.u];
    q('bt-orange').textContent = r ? `Option data: ${F.day(r[0])} – ${F.day(r[1])}` : 'Option data is still being collected.';
    q('bt-ofilter-mode').value = S.o.filter.mode;
    legsUI();
  }
  let OIDX = null;
  async function goOpt(status) {
    if (!OIDX) { try { OIDX = await getOpt('index'); paintOpt(); } catch (e) { status.textContent = 'Option data is not available yet.'; return; } }
    const O = S.o, ys = (OIDX.years || {})[O.u] || [];
    if (!O.legs.length) { status.textContent = 'Add an option leg to run the test.'; return; }
    const y0 = +(S.from || '2016').slice(0, 4), y1 = +(S.to || '9999').slice(0, 4);
    const need = ys.filter((y) => y >= y0 && y <= y1);
    if (!need.length) { status.textContent = 'No option data for this period.'; q('bt-results').hidden = true; return; }
    status.textContent = `Loading ${OU[O.u].name} option chains ${need[0]}–${need[need.length - 1]}…`;
    let files, Bd;
    try { [files, Bd] = await Promise.all([Promise.all(need.map((y) => loadYear(O.u, y))), loadSeries(OU[O.u].bt)]); }
    catch (e) { status.textContent = 'Could not load option data.'; return; }
    const days = Object.assign({}, ...files.map((f) => f.days));
    const t0 = performance.now();
    const R = runOpt(S, days, bars(Bd, false, false));
    if (R.err) { status.textContent = R.err; q('bt-results').hidden = true; return; }
    const st = stats(R, S, false);
    const it = { id: 'opt-' + O.u.toLowerCase(), name: OU[O.u].name, kind: 'index' };
    last = { R, st, B: R.B, it, weekly: false, opt: true, S: Object.assign(clone(S), { entry: O.filter, exit: { conds: [] }, dir: 'long' }) };
    status.textContent = `${F.int(R.dates.length)} trading days · ${F.day(R.dates[0])} – ${F.day(R.dates[R.dates.length - 1])} · ${R.cycles} expiry cycles` +
      (R.filtered ? `, ${R.filtered} skipped by the filter` : '') + (R.skipped ? `, ${R.skipped} skipped (strike or price missing)` : '') + ` · computed in ${Math.max(1, Math.round(performance.now() - t0))} ms`;
    q('bt-results').hidden = false;
    paintResults();
  }

  // ================================================================ state <-> URL
  const enc = (s) => btoa(unescape(encodeURIComponent(JSON.stringify(s)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const dec = (t) => JSON.parse(decodeURIComponent(escape(atob(t.replace(/-/g, '+').replace(/_/g, '/')))));
  function stateFromUrl() {
    const m = location.hash.match(/^#backtest\/(.+)$/); if (!m) return null;
    try { const s = dec(m[1]); if (s && s.entry && s.exit) { const r = Object.assign(clone(DEFAULT), s); r.o = Object.assign(oFromPreset('ss'), s.o || {}); return r; } } catch (e) { /* bad link */ }
    return null;
  }
  const writeUrl = () => { try { history.replaceState(null, '', '#backtest/' + enc(S)); } catch (e) { /* file:// etc. */ } };

  // ================================================================ UI
  let S = null, IDX = null, last = null;
  const q = (id) => document.getElementById(id);
  function num(val, onset, o = {}) {
    const i = el('input'); i.type = 'number'; i.value = val; i.className = 'bt-num' + (o.wide ? ' wide' : '');
    if (o.min != null) i.min = o.min; if (o.step) i.step = o.step; i.setAttribute('aria-label', o.label || 'value');
    i.addEventListener('change', () => { onset(i.value === '' ? 0 : +i.value); changed(); });
    return i;
  }
  function operandUI(o, onset) {
    const wrap = el('span', 'bt-opnd');
    const sel = el('select'); sel.setAttribute('aria-label', 'Indicator');
    OPS.forEach((d) => { const op = el('option', '', d.label); op.value = d.t; if (d.t === o.t) op.selected = true; sel.append(op); });
    sel.addEventListener('change', () => { const d = OP[sel.value]; const n = { t: d.t }; d.p.forEach(([k, v]) => { n[k] = o[k] != null && k !== 'v' ? o[k] : v; }); onset(n); paintRules(); changed(); });
    wrap.append(sel);
    OP[o.t].p.forEach(([k, def]) => {
      if (o[k] == null) o[k] = def;
      const lab = { n: o.t === 'lag' ? 'bars' : 'N', m: 'slow', k: o.t === 'macds' ? 'signal' : o.t === 'st' ? '×ATR' : 'σ', v: '' }[k];
      const box = num(o[k], (v) => { o[k] = v; }, { label: `${OP[o.t].label} ${lab || 'value'}`, step: k === 'k' && o.t !== 'macds' ? 0.1 : 'any', min: k === 'v' ? null : 1 });
      if (lab) wrap.append(el('span', 'bt-lab', lab)); wrap.append(box);
    });
    return wrap;
  }
  function rulesUI(box, R) {
    box.replaceChildren();
    if (!R.conds.length) box.append(el('p', 'note', box.id === 'bt-exit' ? 'No exit rule: trades close only on the stops, target or time limit below.' : box.id === 'bt-ofilter' ? 'No filter: a trade is opened every expiry cycle.' : 'Add at least one condition.'));
    R.conds.forEach((c, k) => {
      const row = el('div', 'bt-cond');
      if (k) row.append(el('span', 'bt-join', R.mode === 'any' ? 'or' : 'and'));
      row.append(operandUI(c.a, (n) => { c.a = n; }));
      const op = el('select'); op.setAttribute('aria-label', 'Comparison');
      CMP.forEach(([v, t]) => { const o = el('option', '', t); o.value = v; if (v === c.op) o.selected = true; op.append(o); });
      op.addEventListener('change', () => { c.op = op.value; changed(); });
      row.append(op, operandUI(c.b, (n) => { c.b = n; }));
      const x = el('button', 'bt-x', '×'); x.type = 'button'; x.setAttribute('aria-label', 'Remove condition');
      x.addEventListener('click', () => { R.conds.splice(k, 1); paintRules(); changed(); });
      row.append(x); box.append(row);
    });
  }
  function paintRules() {
    rulesUI(q('bt-entry'), S.entry); rulesUI(q('bt-exit'), S.exit); rulesUI(q('bt-ofilter'), S.o.filter);
    q('bt-entry-mode').value = S.entry.mode; q('bt-exit-mode').value = S.exit.mode;
  }
  function paintForm() {
    const inst = q('bt-inst'); inst.value = S.inst; if (inst.value !== S.inst) { S.inst = IDX.items[0].id; inst.value = S.inst; }
    q('bt-preset').value = PRESETS.some((p) => p.id === S.preset) ? S.preset : '';
    setSeg('bt-bar', S.bar); setSeg('bt-dir', S.dir); setSeg('bt-fill', S.fill); setSeg('bt-size', S.size);
    ['from', 'to', 'capital', 'alloc', 'lev', 'lots', 'cost', 'slip', 'sl', 'tp', 'trail', 'atrStop', 'maxBars'].forEach((k) => { const i = q('bt-' + k); if (i) i.value = S[k] || (k === 'to' || k === 'from' ? '' : 0); });
    q('bt-adjust').checked = !!S.adjust;
    const it = IDX.items.find((x) => x.id === S.inst) || {};
    q('bt-mcx-opts').hidden = it.kind !== 'mcx';
    q('bt-lots-wrap').hidden = S.size !== 'lots'; q('bt-pct-wrap').hidden = S.size === 'lots';
    q('bt-range-note').textContent = it.from ? `Data: ${F.day(it.from)} – ${F.day(it.to)}` : '';
    setSeg('bt-mode', S.mode);
    document.querySelectorAll('.bt-rules-only').forEach((n) => { n.hidden = S.mode === 'opt'; });
    document.querySelectorAll('.bt-opt-only').forEach((n) => { n.hidden = S.mode !== 'opt'; });
    if (S.mode === 'opt') { q('bt-range-note').textContent = ''; q('bt-mcx-opts').hidden = true; }
    paintRules(); paintOpt();
  }
  function setSeg(id, v) { document.querySelectorAll(`#${id} button`).forEach((b) => b.setAttribute('aria-pressed', b.dataset.v === v ? 'true' : 'false')); }
  function bindSeg(id, key, after) {
    document.querySelectorAll(`#${id} button`).forEach((b) => b.addEventListener('click', () => { S[key] = b.dataset.v; setSeg(id, b.dataset.v); if (after) after(); changed(); }));
  }

  let timer = null;
  function changed() { if (S.mode === 'opt') { oChanged(); return; } q('bt-preset').value = ''; S.preset = ''; schedule(); }
  function schedule() { clearTimeout(timer); timer = setTimeout(go, 120); }

  async function go() {
    writeUrl();
    const it = IDX.items.find((x) => x.id === S.inst);
    const status = q('bt-status');
    if (S.mode === 'opt') return goOpt(status);
    if (!S.entry.conds.length) { status.textContent = 'Add an entry condition to run the test.'; return; }
    status.textContent = 'Running…';
    let d; try { d = await loadSeries(S.inst); } catch (e) { status.textContent = 'Could not load price data for this instrument.'; return; }
    const weekly = S.bar === 'w';
    const B = bars(d, weekly, it.kind === 'mcx' && S.adjust);
    const t0 = performance.now();
    const R = run(Object.assign({}, S, { from: S.from || '1900-01-01', to: S.to || '9999-12-31' }), B, it);
    if (R.err) { status.textContent = R.err; q('bt-results').hidden = true; return; }
    const st = stats(R, S, weekly);
    last = { R, st, B, it, weekly, S: clone(S) };
    status.textContent = `${F.int(R.dates.length)} ${weekly ? 'weekly' : 'daily'} bars · ${F.day(R.dates[0])} – ${F.day(R.dates[R.dates.length - 1])} · computed in ${Math.max(1, Math.round(performance.now() - t0))} ms`;
    if (!R.trades.length) status.textContent += ' · No trades: the entry rule never triggered in this period. Try other settings, daily bars or a longer range.';
    q('bt-results').hidden = false;
    paintResults();
  }

  // ---------------------------------------------------------------- results
  const pct = (v, d = 1) => (v === Infinity ? '∞' : F.pct(v, d));
  const fx = (v, d = 2) => (v === Infinity ? '∞' : ok(v) ? Number(v).toFixed(d) : '—');
  const rupees = (v) => (ok(v) ? '₹' + (Math.abs(v) >= 1e7 ? (v / 1e7).toLocaleString('en-IN', { maximumFractionDigits: 2 }) + ' cr' : Math.abs(v) >= 1e5 ? (v / 1e5).toLocaleString('en-IN', { maximumFractionDigits: 2 }) + ' L' : Math.round(v).toLocaleString('en-IN')) : '—');
  function paintResults() {
    const { R, st, it, S: s } = last;
    const bhName = last.opt ? `${it.name} (scaled)` : 'Buy & hold';
    q('bt-bh-legend').textContent = bhName;
    if (last.opt) {
      const T = R.trades, pnl = T.map((t) => t.pnl), prem = d3.sum(T, (t) => t.prem);
      kpis(q('bt-kpis'), [
        { k: 'CAGR on capital', v: pct(st.cagr), cls: signCls(st.cagr), s: `${it.name} ${pct(st.bhCagr)}` },
        { k: 'Total P&L', v: rupees(st.final - +s.capital), cls: signCls(st.final - +s.capital), s: `${rupees(+s.capital)} → ${rupees(st.final)}` },
        { k: 'Max drawdown', v: pct(st.mdd), cls: 'down', s: `${it.name} ${pct(st.bhMdd)}` },
        { k: 'Sharpe ratio', v: fx(st.sharpe), s: `Sortino ${fx(st.sortino)}` },
        { k: 'Trades', v: F.int(T.length), s: T.length ? `${fx(st.hold, 0)} days held on average` : 'No trades' },
        { k: 'Win rate', v: ok(st.win) ? st.win.toFixed(0) + '%' : '—', s: `Profit factor ${fx(st.pf)}` },
        { k: 'Average trade', v: T.length ? rupees(d3.mean(pnl)) : '—', cls: signCls(d3.mean(pnl)), s: T.length ? `Best ${rupees(d3.max(pnl))} · worst ${rupees(d3.min(pnl))}` : '' },
        { k: 'Net premium', v: rupees(prem), s: prem >= 0 ? 'collected in total (sold − bought)' : 'paid in total (bought − sold)' },
      ]);
    } else kpis(q('bt-kpis'), [
      { k: 'CAGR', v: pct(st.cagr), cls: signCls(st.cagr), s: `Buy & hold ${pct(st.bhCagr)}` },
      { k: 'Total return', v: pct(st.total, 0), cls: signCls(st.total), s: `${rupees(+s.capital)} → ${rupees(st.final)}` },
      { k: 'Max drawdown', v: pct(st.mdd), cls: 'down', s: `Buy & hold ${pct(st.bhMdd)}` },
      { k: 'Sharpe ratio', v: fx(st.sharpe), s: `Sortino ${fx(st.sortino)} · B&H Sharpe ${fx(st.bhSharpe)}` },
      { k: 'Trades', v: F.int(st.trades), s: st.trades ? `${fx(st.hold, 0)} bars held on average` : 'No trades' },
      { k: 'Win rate', v: ok(st.win) ? st.win.toFixed(0) + '%' : '—', s: `Profit factor ${fx(st.pf)}` },
      { k: 'Average trade', v: pct(st.avg, 2), cls: signCls(st.avg), s: `Wins ${pct(st.avgW)} · losses ${pct(st.avgL)}` },
      { k: 'Time in market', v: st.expo.toFixed(0) + '%', s: `Best ${pct(st.best)} · worst ${pct(st.worst)}` },
    ]);
    const x = R.dates.map(parseDay);
    q('bt-eq-title').textContent = last.opt ? `Options strategy vs ${it.name}` : `${s.dir === 'short' ? 'Short' : 'Long'} strategy vs buy & hold, ${it.name}`;
    chart(q('bt-eq'), (node, w) => {
      if (q('bt-log').checked) { relog(node); return; }
      lineChart(node, w, {
        height: 320, label: 'Equity curve', x,
        series: [{ name: 'Strategy', v: R.eq, color: 'var(--s1)', width: 2 }, { name: bhName, v: R.bh, color: 'var(--faint)', width: 1.4 }],
        yFmt: (v) => rupees(v), tipFmt: (v) => rupees(v), ref: +s.capital,
      });
    });
    const dd = (v) => { let pk = -Infinity; return v.map((y) => { pk = Math.max(pk, y); return pk > 0 ? 100 * (y / pk - 1) : 0; }); };
    chart(q('bt-dd'), (node, w) => lineChart(node, w, { height: 170, label: 'Drawdown', x, series: [{ name: 'Strategy', v: dd(R.eq), color: 'var(--down)', width: 1.6 }, { name: bhName, v: dd(R.bh), color: 'var(--faint)', width: 1.1 }], yFmt: (v) => v.toFixed(0) + '%', tipFmt: (v) => v.toFixed(1) + '%', ref: 0 }));
    chart(q('bt-price'), drawPrice);
    paintYears(); paintTrades();
    [q('bt-eq'), q('bt-dd'), q('bt-price')].forEach(redraw);
  }
  // log scale: lineChart draws linear, so redraw the paths in log space using the same data (cheap and keeps one chart helper)
  function relog(node) {
    const { R, S: s } = last; const w = node.clientWidth; const H = 320;
    const svg = svgFor(node, w, H, 'Equity curve, log scale');
    const vals = R.eq.concat(R.bh).filter((v) => v > 0);
    const y = d3.scaleLog().domain(d3.extent(vals)).nice().range([H - 26, 10]);
    const ticks = y.ticks(6).filter((t, i, a) => a.length < 8 || [1, 2, 5].includes(+String(t)[0]));
    const m = { l: measure(svg, ticks.map(rupees)) + 14, r: 14 };
    const xd = R.dates.map(parseDay); const x = d3.scaleUtc().domain(d3.extent(xd)).range([m.l, w - m.r]);
    yAxisLeft(svg, y, ticks, rupees, m.l, w - m.r);
    svg.append('g').attr('class', 'axis').attr('transform', `translate(0,${H - 26})`).call(d3.axisBottom(x).ticks(Math.max(2, Math.floor((w - m.l) / 95))).tickSizeOuter(0));
    const line = (v) => d3.line().defined((d) => d > 0).x((d, i) => x(xd[i])).y(y)(v);
    svg.append('path').attr('d', line(R.bh)).style('fill', 'none').style('stroke', 'var(--faint)').style('stroke-width', 1.4);
    svg.append('path').attr('d', line(R.eq)).style('fill', 'none').style('stroke', 'var(--s1)').style('stroke-width', 2);
    hover(svg, x, xd, m, H, (i) => [['Strategy', rupees(R.eq[i])], [last.opt ? last.it.name : 'Buy & hold', rupees(R.bh[i])]]);
    void s;
  }
  function hover(svg, x, xd, m, H, rows) {
    const xs = xd.map(Number); const rule = svg.append('line').attr('y1', 10).attr('y2', H - 26).style('stroke', 'var(--faint)').attr('opacity', 0);
    svg.append('rect').attr('x', m.l).attr('y', 0).attr('width', Math.max(0, x.range()[1] - m.l)).attr('height', H - 26).style('fill', 'transparent')
      .on('pointermove', (ev) => { const [px] = d3.pointer(ev); const i = d3.bisectCenter(xs, +x.invert(px)); rule.attr('x1', x(xd[i])).attr('x2', x(xd[i])).attr('opacity', 1); tipShow(ev, d3.utcFormat('%-d %b %Y')(xd[i]), rows(i)); })
      .on('pointerleave', () => { rule.attr('opacity', 0); tipHide(); });
  }
  // price with the indicators used by the rules (those that sit on the price scale) and trade markers
  function drawPrice(node, w) {
    const { R, B, S: s, it } = last; const H = 340;
    const a = R.i0, b = R.i1, xd = R.dates.map(parseDay), c = B.c.slice(a, b + 1);
    const ov = []; const seen = new Set();
    s.entry.conds.concat(s.exit.conds).forEach((k) => [k.a, k.b].forEach((o) => { if (OP[o.t] && OP[o.t].overlay) { const key = JSON.stringify(o); if (!seen.has(key)) { seen.add(key); ov.push(o); } } }));
    const lab = (o) => `${OP[o.t].label}${OP[o.t].p.length ? ' (' + OP[o.t].p.map(([k]) => o[k]).join(', ') + ')' : ''}`;
    const cols = ['var(--s2)', 'var(--s3)', 'var(--s4)', 'var(--s5)', 'var(--s6)'];
    const lines = ov.slice(0, 5).map((o, k) => ({ name: lab(o), v: R.cache.get(JSON.stringify(o)).slice(a, b + 1), color: cols[k] }));
    const svg = svgFor(node, w, H, `${it.name} price with trades`);
    const vals = c.concat(...lines.map((l) => l.v.filter(ok)));
    const y = d3.scaleLinear().domain(d3.extent(vals)).nice().range([H - 26, 10]);
    const ticks = y.ticks(6); const yf = d3.format(',.0f');
    const m = { l: measure(svg, ticks.map(yf)) + 14, r: 14 };
    const x = d3.scaleUtc().domain(d3.extent(xd)).range([m.l, w - m.r]);
    yAxisLeft(svg, y, ticks, yf, m.l, w - m.r);
    svg.append('g').attr('class', 'axis').attr('transform', `translate(0,${H - 26})`).call(d3.axisBottom(x).ticks(Math.max(2, Math.floor((w - m.l) / 95))).tickSizeOuter(0));
    // shade time in market
    const g0 = svg.append('g'); let st = null;
    R.inMkt.forEach((v, i) => { if (v && st == null) st = i; if ((!v || i === R.inMkt.length - 1) && st != null) { const e = v ? i : i - 1; g0.append('rect').attr('x', x(xd[st])).attr('width', Math.max(1, x(xd[e]) - x(xd[st]))).attr('y', 10).attr('height', H - 36).style('fill', s.dir === 'short' ? 'var(--down)' : 'var(--up)').style('opacity', 0.08); st = null; } });
    const line = d3.line().defined(ok).x((d, i) => x(xd[i])).y(y);
    svg.append('path').attr('d', line(c)).style('fill', 'none').style('stroke', 'var(--ink)').style('stroke-width', 1.2).style('opacity', 0.85);
    lines.forEach((l) => svg.append('path').attr('d', line(l.v)).style('fill', 'none').style('stroke', l.color).style('stroke-width', 1.4));
    const di = new Map(R.dates.map((d, i) => [d, i]));
    const mk = svg.append('g');
    R.trades.forEach((t) => {
      const i = di.get(t.in), j = di.get(t.out);
      if (i != null) mk.append('path').attr('d', d3.symbol(d3.symbolTriangle, 34)()).attr('transform', `translate(${x(xd[i])},${y(c[i]) + (s.dir === 'short' ? -9 : 9)}) rotate(${s.dir === 'short' ? 180 : 0})`).style('fill', 'var(--up)');
      if (j != null) mk.append('path').attr('d', d3.symbol(d3.symbolTriangle, 34)()).attr('transform', `translate(${x(xd[j])},${y(c[j]) + (s.dir === 'short' ? 9 : -9)}) rotate(${s.dir === 'short' ? 0 : 180})`).style('fill', 'var(--down)');
    });
    hover(svg, x, xd, m, H, (i) => [['Close', F.inr(c[i])]].concat(lines.filter((l) => ok(l.v[i])).map((l) => [l.name, F.inr(l.v[i])])).concat([['Position', R.inMkt[i] ? (s.dir === 'short' ? 'Short' : 'Long') : 'Flat']]));
    const lg = q('bt-price-legend'); lg.replaceChildren();
    const sw = (t, col) => { const sp = el('span'); const i = el('i'); i.style.background = col; sp.append(i, t); lg.append(sp); };
    sw(it.kind === 'mcx' && s.adjust ? 'Close (roll-adjusted)' : 'Close', 'var(--ink)'); lines.forEach((l) => sw(l.name, l.color)); sw('Entry ▲', 'var(--up)'); sw('Exit ▼', 'var(--down)');
  }
  function paintYears() {
    const { R } = last; const by = new Map();
    R.dates.forEach((d, i) => { const yv = d.slice(0, 4), mo = +d.slice(5, 7); if (!by.has(yv)) by.set(yv, { y: yv, start: i ? R.eq[i - 1] : R.eq[0], bs: i ? R.bh[i - 1] : R.bh[0], m: {} }); const r = by.get(yv); r.end = R.eq[i]; r.be = R.bh[i]; if (!r.m[mo]) r.m[mo] = { s: i ? R.eq[i - 1] : R.eq[0] }; r.m[mo].e = R.eq[i]; });
    const first = R.dates[0];
    by.forEach((r) => { if (r.y === first.slice(0, 4)) { r.start = +last.S.capital; r.bs = +last.S.capital; const m1 = +first.slice(5, 7); r.m[m1].s = +last.S.capital; } });
    const rows = [...by.values()].map((r) => { const o = { y: r.y, s: 100 * (r.end / r.start - 1), b: 100 * (r.be / r.bs - 1) }; for (let k = 1; k <= 12; k++) o['m' + k] = r.m[k] ? 100 * (r.m[k].e / r.m[k].s - 1) : null; return o; }).reverse();
    const heat = (v) => (ok(v) ? (v > 0 ? 'hm-up' : v < 0 ? 'hm-dn' : '') : '');
    const mn = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    makeTable(q('bt-years'), [{ key: 'y', label: 'Year' }, { key: 's', label: 'Strategy', num: true, fmt: (v) => F.pct(v), cls: signCls }, { key: 'b', label: last.opt ? last.it.name : 'Buy & hold', num: true, fmt: (v) => F.pct(v), cls: signCls }]
      .concat(mn.map((t, k) => ({ key: 'm' + (k + 1), label: t, num: true, sort: false, fmt: (v) => (ok(v) ? v.toFixed(1) : ''), cls: (v) => (ok(v) && Math.abs(v) >= 5 ? heat(v) + '-s' : heat(v)) })))).set(rows);
  }
  function paintTrades() {
    const { R } = last;
    if (last.opt) {
      makeTable(q('bt-trades'), [
        { key: 'n', label: '#', num: true }, { key: 'in', label: 'Entry', fmt: F.day }, { key: 'exp', label: 'Expiry', fmt: F.day },
        { key: 'legs', label: 'Legs (price per unit)', wrap: true, sort: false }, { key: 'lot', label: 'Lot', num: true },
        { key: 'prem', label: 'Net premium', num: true, fmt: (v) => rupees(v) }, { key: 'out', label: 'Exit', fmt: F.day },
        { key: 'pnl', label: 'P&L', num: true, fmt: (v) => rupees(v), cls: signCls }, { key: 'ret', label: '% of capital', num: true, fmt: (v) => F.pct(v, 2), cls: signCls }, { key: 'why', label: 'Exit reason' },
      ], { empty: 'No trades in this period.' }).set(R.trades.slice().reverse());
      q('bt-trades-note').textContent = `${R.trades.length} trades, newest first. Net premium: + received, − paid.`;
      return;
    }
    makeTable(q('bt-trades'), [
      { key: 'n', label: '#', num: true }, { key: 'side', label: 'Side' },
      { key: 'in', label: 'Entry', fmt: F.day }, { key: 'inPx', label: 'Entry price', num: true, fmt: (v) => F.inr(v) },
      { key: 'out', label: 'Exit', fmt: F.day }, { key: 'outPx', label: 'Exit price', num: true, fmt: (v) => F.inr(v) },
      { key: 'bars', label: 'Bars', num: true }, { key: 'ret', label: 'Return', num: true, fmt: (v) => F.pct(v, 2), cls: signCls },
      { key: 'pnl', label: 'P&L', num: true, fmt: (v) => rupees(v), cls: signCls }, { key: 'why', label: 'Exit reason' },
    ], { empty: 'No trades in this period.' }).set(R.trades.slice().reverse());
    q('bt-trades-note').textContent = `${R.trades.length} trades, newest first`;
  }
  function csv() {
    if (!last) return;
    if (last.opt) {
      const rows = [['trade', 'entry_date', 'expiry', 'exit_date', 'legs', 'lot_size', 'net_premium_inr', 'pnl_inr', 'pct_of_capital', 'exit_reason'].join(',')]
        .concat(last.R.trades.map((t) => [t.n, t.in, t.exp, t.out, `"${t.legs}"`, t.lot, t.prem.toFixed(0), t.pnl.toFixed(0), t.ret.toFixed(3), `"${t.why}"`].join(',')));
      const a = el('a'); a.href = URL.createObjectURL(new Blob([rows.join('\n')], { type: 'text/csv' })); a.download = `backtest-${last.it.id}-trades.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      return;
    }
    const h = ['trade', 'side', 'entry_date', 'entry_price', 'exit_date', 'exit_price', 'bars', 'return_pct', 'pnl_inr', 'exit_reason'];
    const lines = [h.join(',')].concat(last.R.trades.map((t) => [t.n, t.side, t.in, t.inPx.toFixed(2), t.out, t.outPx.toFixed(2), t.bars, t.ret.toFixed(3), t.pnl.toFixed(0), `"${t.why}"`].join(',')));
    const a = el('a'); a.href = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' })); a.download = `backtest-${last.it.id}-trades.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  // ---------------------------------------------------------------- boot (on first visit to the page)
  let started = false;
  async function start() {
    if (started) return; started = true;
    try { IDX = await getJ('index'); } catch (e) { q('bt-status').textContent = 'Backtest data is not available right now.'; started = false; return; }
    const inst = q('bt-inst'); inst.replaceChildren();
    [['index', 'Indices'], ['mcx', 'MCX futures (front month)']].forEach(([k, lab]) => {
      const g = el('optgroup'); g.label = lab;
      IDX.items.filter((x) => x.kind === k).forEach((x) => { const o = el('option', '', x.name); o.value = x.id; g.append(o); });
      if (g.children.length) inst.append(g);
    });
    const ps = q('bt-preset'); ps.replaceChildren(el('option', '', 'Custom rules'));
    ps.firstChild.value = '';
    PRESETS.forEach((p) => { const o = el('option', '', p.name); o.value = p.id; ps.append(o); });
    S = stateFromUrl() || fromPreset('gx');
    if (!S.o) S.o = oFromPreset('ss');
    const ops = q('bt-opreset'); ops.replaceChildren(el('option', '', 'Custom legs')); ops.firstChild.value = '';
    OPRESETS.forEach((p) => { const o = el('option', '', p.name); o.value = p.id; ops.append(o); });
    ops.addEventListener('change', () => { if (!ops.value) return; S.o = oFromPreset(ops.value, S.o); paintForm(); schedule(); });
    document.querySelectorAll('#bt-mode button').forEach((b) => b.addEventListener('click', () => {
      S.mode = b.dataset.v; if (S.mode === 'opt' && (!S.from || S.from < '2021-01-01')) S.from = '2021-01-01';
      paintForm(); schedule();
    }));
    document.querySelectorAll('#bt-ou button').forEach((b) => b.addEventListener('click', () => { S.o.u = b.dataset.v; S.o.slip = S.o.u === 'BANKNIFTY' ? Math.max(S.o.slip, 1) : S.o.slip; paintForm(); schedule(); }));
    document.querySelectorAll('#bt-oexp button').forEach((b) => b.addEventListener('click', () => { S.o.exp = b.dataset.v; setSeg('bt-oexp', b.dataset.v); oChanged(); }));
    ['entry', 'exitDays', 'tp', 'sl', 'lots', 'fee', 'slip'].forEach((k) => q('bt-o' + k).addEventListener('change', (e) => { S.o[k] = Math.max(0, +e.target.value || 0); oChanged(); }));
    q('bt-ofilter-mode').addEventListener('change', (e) => { S.o.filter.mode = e.target.value; paintRules(); oChanged(); });
    q('bt-ofilter-add').addEventListener('click', () => { S.o.filter.conds.push(C({ t: 'close' }, 'gt', { t: 'sma', n: 50 })); paintRules(); oChanged(); });
    q('bt-leg-add').addEventListener('click', () => { if (S.o.legs.length < 4) S.o.legs.push({ side: 'sell', type: 'CE', m: 'steps', v: 0, lots: 1 }); legsUI(); oChanged(); });
    inst.addEventListener('change', () => { S.inst = inst.value; paintForm(); schedule(); });
    ps.addEventListener('change', () => { if (!ps.value) return; S = fromPreset(ps.value, S); paintForm(); schedule(); });
    bindSeg('bt-bar', 'bar'); bindSeg('bt-dir', 'dir'); bindSeg('bt-fill', 'fill'); bindSeg('bt-size', 'size', paintForm);
    ['from', 'to'].forEach((k) => q('bt-' + k).addEventListener('change', (e) => { S[k] = e.target.value; schedule(); }));
    ['capital', 'alloc', 'lev', 'lots', 'cost', 'slip'].forEach((k) => q('bt-' + k).addEventListener('change', (e) => { S[k] = +e.target.value || 0; schedule(); }));
    ['sl', 'tp', 'trail', 'atrStop', 'maxBars'].forEach((k) => q('bt-' + k).addEventListener('change', (e) => { S[k] = Math.max(0, +e.target.value || 0); changed(); }));
    q('bt-adjust').addEventListener('change', (e) => { S.adjust = e.target.checked; schedule(); });
    q('bt-entry-mode').addEventListener('change', (e) => { S.entry.mode = e.target.value; paintRules(); changed(); });
    q('bt-exit-mode').addEventListener('change', (e) => { S.exit.mode = e.target.value; paintRules(); changed(); });
    const add = (R) => { R.conds.push(C({ t: 'close' }, 'gt', { t: 'sma', n: 50 })); paintRules(); changed(); };
    q('bt-entry-add').addEventListener('click', () => add(S.entry)); q('bt-exit-add').addEventListener('click', () => add(S.exit));
    q('bt-log').addEventListener('change', () => redraw(q('bt-eq')));
    q('bt-csv').addEventListener('click', csv);
    q('bt-share').addEventListener('click', async () => {
      writeUrl(); const b = q('bt-share');
      try { await navigator.clipboard.writeText(location.href); b.textContent = 'Link copied'; } catch (e) { b.textContent = 'Copy the address bar'; }
      setTimeout(() => { b.textContent = 'Copy link to this test'; }, 2200);
    });
    q('bt-reset').addEventListener('click', () => { const m = S.mode; S = fromPreset('gx'); S.o = oFromPreset('ss'); S.mode = m; if (m === 'opt') S.from = '2021-01-01'; paintForm(); schedule(); });
    paintForm(); go();
  }
  const check = () => { if (location.hash.split('/')[0] === '#backtest') start(); };
  addEventListener('hashchange', check);
  document.addEventListener('mp:ready', check);
  check();

  // exposed for testing in the console / headless checks
  window.MPBacktest = { run, runOpt, stats, bars, I, series, pickStrike, deltaOf };
})();
