/* MarketPulse — stock chart popup.
   Any stock symbol on the site (tags, tables, lists, heatmap, calendar, guidance, concalls) opens a 5-year daily
   price chart: candles or line, 1M–5Y, volume, 50/200-day averages. Plus a "Find a stock" search in the top bar.
   Data: the `px` branch (scripts/px_data.py, nightly from Yahoo Finance), read from raw.githubusercontent. */
(() => {
  const { el, F } = window.MP;
  const PX = window.MP_PX || 'https://raw.githubusercontent.com/marketpulse-in/marketpulse-in.github.io/px/';
  let IDX = null; let idxP = null;
  const cache = new Map();
  const loadIndex = () => idxP || (idxP = fetch(PX + 'index.json').then((r) => (r.ok ? r.json() : { rows: [] })).then((j) => {
    IDX = new Map(j.rows.map((r) => [r[0], { n: r[1], last: r[2] }])); IDX.asof = j.asof; return IDX;
  }).catch(() => { IDX = new Map(); return IDX; }));
  const loadSym = (s) => {
    if (!cache.has(s)) cache.set(s, fetch(PX + 's/' + encodeURIComponent(s) + '.json').then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then((j) => j.d.map((d, i) => ({ t: new Date(Date.UTC(Math.floor(d / 1e4), Math.floor(d / 100) % 100 - 1, d % 100)), o: j.o[i], h: j.h[i], l: j.l[i], c: j.c[i], v: j.v[i] })))
      .catch((e) => { cache.delete(s); throw e; }));
    return cache.get(s);
  };

  // ------------------------------------------------------------ make symbols clickable
  const SYM_RE = /^[A-Z0-9][A-Z0-9&\-]{0,19}$/;
  function mark(node, sym) {
    if (!sym || node.dataset.chart || !SYM_RE.test(sym) || !IDX || !IDX.has(sym)) return;
    node.dataset.chart = sym; node.classList.add('sym-link');
    if (!/^(BUTTON|A)$/.test(node.tagName)) { node.tabIndex = 0; node.setAttribute('role', 'button'); }
    node.setAttribute('aria-label', `Price chart: ${sym}`);
  }
  function decorate(root) {
    if (!IDX) return;
    root.querySelectorAll('.tag:not([data-chart])').forEach((n) => mark(n, n.textContent.trim()));
    root.querySelectorAll('.who > strong:not([data-chart])').forEach((n) => mark(n, n.textContent.trim()));
    root.querySelectorAll('#lv-heat > div:not([data-chart])').forEach((n) => { const h = n.querySelector('.hn'); if (h) mark(n, h.textContent.trim()); });
    root.querySelectorAll('li > .nm > small').forEach((n) => { const li = n.closest('li'); if (li && !li.dataset.chart) mark(li, n.textContent.trim()); });
    root.querySelectorAll('.co-head > h3:not([data-chart])').forEach((n) => { const m = n.textContent.match(/\(([^()]+)\)\s*$/); if (m) mark(n, m[1].trim()); });
    // sortable tables: makeTable tags each row with its symbol; the symbol (or company) cell becomes the link
    root.querySelectorAll('tr[data-sym]:not([data-charted])').forEach((tr) => {
      tr.dataset.charted = '1'; const s = tr.dataset.sym; if (!IDX.has(s)) return;
      const tds = [...tr.cells];
      const own = tds.find((td) => td.textContent.trim() === s);
      if (own && own.querySelector('button')) {           // cell already has its own action (deals: filter) → add a small chart button
        const b = el('button', 'sym-ico'); b.type = 'button'; b.title = `Price chart: ${s}`; b.setAttribute('aria-label', `Price chart: ${s}`); b.dataset.chart = s;
        b.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 12l4-4 3 2 5-6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
        own.append(b); return;
      }
      const nm = tr.dataset.nm;
      const td = own || (nm && tds.find((x) => x.textContent.trim() === nm && !x.querySelector('a,button')));
      if (td) mark(td, s);
    });
  }
  let pend = false;
  const mo = new MutationObserver(() => { if (pend) return; pend = true; requestAnimationFrame(() => { pend = false; decorate(document.body); }); });
  document.addEventListener('click', (ev) => {
    const n = ev.target.closest('[data-chart]'); if (!n) return;
    ev.preventDefault(); ev.stopPropagation(); open(n.dataset.chart);
  }, true);
  document.addEventListener('keydown', (ev) => {
    if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.dataset && ev.target.dataset.chart && ev.target.getAttribute('role') === 'button') { ev.preventDefault(); open(ev.target.dataset.chart); }
  });

  // ------------------------------------------------------------ search box in the top bar
  function addSearch() {
    const tools = document.querySelector('.bar .tools'); if (!tools || document.getElementById('sym-q')) return;
    const f = el('form', 'sym-find'); f.setAttribute('role', 'search');
    const i = el('input'); i.id = 'sym-q'; i.type = 'search'; i.placeholder = 'Find a stock'; i.setAttribute('list', 'sym-list'); i.autocomplete = 'off'; i.setAttribute('aria-label', 'Find a stock and open its price chart');
    const dl = el('datalist'); dl.id = 'sym-list';
    f.append(i, dl); tools.prepend(f);
    let filled = false;
    const fill = () => loadIndex().then((m) => { if (filled) return; filled = true; dl.replaceChildren(...[...m].map(([s, x]) => { const o = el('option'); o.value = `${s} — ${x.n}`; return o; })); });
    i.addEventListener('focus', fill, { once: true });
    const go = () => {
      const q = i.value.trim(); if (!q || !IDX) return;
      const s = q.split(' — ')[0].toUpperCase();
      let hit = IDX.has(s) ? s : null;
      if (!hit) { const ql = q.toLowerCase(); for (const [k, x] of IDX) if (x.n.toLowerCase().includes(ql) || k.toLowerCase().startsWith(ql)) { hit = k; break; } }
      if (hit) { open(hit); i.value = ''; i.blur(); }
    };
    i.addEventListener('change', () => { if (i.value.includes(' — ')) go(); });
    f.addEventListener('submit', (e) => { e.preventDefault(); go(); });
  }

  // ------------------------------------------------------------ dialog
  const RANGES = [['1M', 31], ['3M', 92], ['6M', 183], ['1Y', 366], ['3Y', 1096], ['5Y', 1830]];
  const st = { sym: null, range: localGet('mp-ch-range', '1Y'), kind: localGet('mp-ch-kind', 'candle'), bars: null };
  function localGet(k, d) { try { return localStorage.getItem(k) || d; } catch (e) { return d; } }
  function localSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } }
  let dlg;
  function build() {
    dlg = el('dialog', 'sym-dlg'); dlg.setAttribute('aria-labelledby', 'sym-title');
    dlg.innerHTML = `
      <div class="sd-head">
        <div class="sd-who"><h2 id="sym-title"></h2><span class="sd-sub note"></span></div>
        <div class="sd-px"><span class="sd-last num"></span><span class="sd-chg num"></span></div>
        <button class="sd-x" type="button" aria-label="Close chart">×</button>
      </div>
      <div class="sd-ctl">
        <div class="seg sd-range" role="group" aria-label="Period">${RANGES.map(([k]) => `<button type="button" data-v="${k}">${k}</button>`).join('')}</div>
        <div class="seg sd-kind" role="group" aria-label="Chart type"><button type="button" data-v="candle">Candles</button><button type="button" data-v="line">Line</button></div>
        <span class="sd-ret note num"></span>
      </div>
      <div class="sd-read num" aria-live="off"></div>
      <div class="sd-plot"></div>
      <p class="note sd-foot"></p>`;
    document.body.append(dlg);
    dlg.querySelector('.sd-x').addEventListener('click', () => dlg.close());
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    dlg.addEventListener('close', () => { st.sym = null; if (location.hash.includes('chart=')) history.replaceState(null, '', location.hash.replace(/[?&]chart=[^&]*/, '')); });
    dlg.querySelectorAll('.sd-range button').forEach((b) => b.addEventListener('click', () => { st.range = b.dataset.v; localSet('mp-ch-range', st.range); paint(); }));
    dlg.querySelectorAll('.sd-kind button').forEach((b) => b.addEventListener('click', () => { st.kind = b.dataset.v; localSet('mp-ch-kind', st.kind); paint(); }));
    addEventListener('resize', () => { if (dlg.open) paint(); });
  }
  async function open(sym) {
    if (!dlg) build();
    await loadIndex();
    st.sym = sym; st.bars = null;
    const info = IDX.get(sym) || { n: sym };
    dlg.querySelector('#sym-title').textContent = info.n;
    dlg.querySelector('.sd-sub').replaceChildren(el('span', 'sd-sym', sym), document.createTextNode(' · NSE · daily'));
    dlg.querySelector('.sd-last').textContent = ''; dlg.querySelector('.sd-chg').textContent = ''; dlg.querySelector('.sd-ret').textContent = ''; dlg.querySelector('.sd-read').textContent = '';
    dlg.querySelector('.sd-plot').replaceChildren(el('p', 'note sd-wait', 'Loading prices…'));
    const nse = `https://www.nseindia.com/get-quotes/equity?symbol=${encodeURIComponent(sym)}`;
    const foot = dlg.querySelector('.sd-foot'); foot.replaceChildren(document.createTextNode('Daily prices from Yahoo Finance, adjusted for splits and bonuses (not dividends), refreshed every trading evening. '));
    const a = el('a', null, 'Open on NSE ↗'); a.href = nse; a.target = '_blank'; a.rel = 'noopener'; foot.append(a);
    if (!dlg.open) dlg.showModal();
    try { st.bars = await loadSym(sym); } catch (e) { if (st.sym === sym) dlg.querySelector('.sd-plot').replaceChildren(el('p', 'err', 'No price history for this stock yet. New listings and renamed symbols appear after the next nightly update.')); return; }
    if (st.sym !== sym) return;
    const B = st.bars; const L = B[B.length - 1], P = B[B.length - 2];
    dlg.querySelector('.sd-last').textContent = '₹' + F.inr(L.c);
    if (P) { const ch = L.c / P.c - 1; const c = dlg.querySelector('.sd-chg'); c.textContent = (ch >= 0 ? '+' : '') + (ch * 100).toFixed(2) + '%'; c.className = 'sd-chg num ' + (ch >= 0 ? 'up' : 'down'); }
    dlg.querySelector('.sd-sub').append(document.createTextNode(` · close ${d3.utcFormat('%-d %b %Y')(L.t)}`));
    paint();
  }

  function sma(B, n) { const out = new Array(B.length).fill(null); let s = 0; for (let i = 0; i < B.length; i++) { s += B[i].c; if (i >= n) s -= B[i - n].c; if (i >= n - 1) out[i] = s / n; } return out; }
  function weekly(B, m50, m200) {
    const out = []; let cur = null;
    B.forEach((b, i) => {
      const wk = d3.utcMonday.floor(b.t).getTime();
      if (!cur || cur.k !== wk) { cur = { k: wk, t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v, m50: m50[i], m200: m200[i] }; out.push(cur); }
      else { cur.h = Math.max(cur.h, b.h); cur.l = Math.min(cur.l, b.l); cur.c = b.c; cur.v += b.v; cur.m50 = m50[i]; cur.m200 = m200[i]; cur.te = b.t; }
    });
    return out;
  }

  function paint() {
    if (!st.bars || !dlg.open) return;
    dlg.querySelectorAll('.sd-range button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.v === st.range ? 'true' : 'false'));
    dlg.querySelectorAll('.sd-kind button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.v === st.kind ? 'true' : 'false'));
    const all = st.bars; const m50 = sma(all, 50), m200 = sma(all, 200);
    const days = RANGES.find((r) => r[0] === st.range)[1];
    const from = new Date(all[all.length - 1].t.getTime() - days * 864e5);
    let i0 = all.findIndex((b) => b.t >= from); if (i0 < 0) i0 = 0;
    const isW = days > 400;
    let bars = all.slice(i0).map((b, k) => ({ ...b, m50: m50[i0 + k], m200: m200[i0 + k] }));
    if (isW) bars = weekly(all.slice(i0), m50.slice(i0), m200.slice(i0));
    const first = all[i0], last = all[all.length - 1];
    const ret = last.c / (i0 > 0 ? all[i0 - 1].c : first.o) - 1;
    const hi = d3.max(bars, (b) => b.h), lo = d3.min(bars, (b) => b.l);
    const rt = dlg.querySelector('.sd-ret'); rt.replaceChildren(el('span', ret >= 0 ? 'up' : 'down', `${st.range} ${(ret >= 0 ? '+' : '') + (ret * 100).toFixed(1)}%`), document.createTextNode(`  ·  high ₹${F.inr(hi)}  ·  low ₹${F.inr(lo)}${isW ? '  ·  weekly bars' : ''}`));

    const box = dlg.querySelector('.sd-plot'); box.replaceChildren();
    const W = Math.min(box.getBoundingClientRect().width || 800, innerWidth - 24); const H = Math.max(260, Math.min(460, Math.round(W * 0.52)));
    const mL = 8, mR = 64, mT = 8, gap = 18, volH = Math.round(H * 0.2), pH = H - volH - gap - 22 - mT;
    const svg = d3.select(box).append('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('width', '100%').attr('height', H).attr('preserveAspectRatio', 'none').attr('role', 'img')
      .attr('aria-label', `${st.sym} price, ${st.range}: from ₹${F.inr(first.o)} to ₹${F.inr(last.c)}`);
    const x = d3.scaleBand().domain(d3.range(bars.length)).range([mL, W - mR]).paddingInner(bars.length > 160 ? 0.15 : 0.3);
    const xc = (i) => x(i) + x.bandwidth() / 2;
    const yMin = d3.min(bars, (b) => Math.min(b.l, b.m50 ?? Infinity, b.m200 ?? Infinity)), yMax = d3.max(bars, (b) => Math.max(b.h, b.m50 ?? -Infinity, b.m200 ?? -Infinity));
    const y = d3.scaleLinear().domain([yMin, yMax]).nice(6).range([mT + pH, mT]);
    const yv = d3.scaleLinear().domain([0, d3.max(bars, (b) => b.v) || 1]).range([H - 22, H - 22 - volH]);
    // grid + right axis
    const ticks = y.ticks(6);
    svg.append('g').selectAll('line').data(ticks).join('line').attr('x1', mL).attr('x2', W - mR).attr('y1', y).attr('y2', y).attr('stroke', 'var(--grid)');
    svg.append('g').selectAll('text').data(ticks).join('text').attr('x', W - mR + 8).attr('y', (d) => y(d) + 4).attr('class', 'sd-ax').text((d) => F.inr(d));
    // time axis labels
    const span = bars[bars.length - 1].t - bars[0].t; const fmt = span > 500 * 864e5 ? d3.utcFormat('%Y') : span > 120 * 864e5 ? d3.utcFormat('%b %y') : d3.utcFormat('%-d %b');
    const nT = Math.max(2, Math.floor((W - mR) / 90)); const step = Math.max(1, Math.ceil(bars.length / nT));
    const tix = []; let prev = '';
    bars.forEach((b, i) => { const s = fmt(b.t); if (i % step === 0 && s !== prev) { tix.push([i, s]); prev = s; } });
    svg.append('g').selectAll('text').data(tix).join('text').attr('x', (d) => Math.max(mL + 24, Math.min(W - mR - 24, xc(d[0])))).attr('y', H - 6).attr('text-anchor', 'middle').attr('class', 'sd-ax').text((d) => d[1]);
    // volume
    svg.append('g').selectAll('rect').data(bars).join('rect').attr('x', (b, i) => x(i)).attr('width', x.bandwidth()).attr('y', (b) => yv(b.v)).attr('height', (b) => H - 22 - yv(b.v))
      .attr('fill', (b) => (b.c >= b.o ? 'var(--up)' : 'var(--down)')).attr('opacity', 0.35);
    svg.append('text').attr('x', mL).attr('y', H - 22 - volH - 4).attr('class', 'sd-ax').text('Volume');
    // price
    if (st.kind === 'candle') {
      const g = svg.append('g');
      g.selectAll('line').data(bars).join('line').attr('x1', (b, i) => xc(i)).attr('x2', (b, i) => xc(i)).attr('y1', (b) => y(b.h)).attr('y2', (b) => y(b.l))
        .attr('stroke', (b) => (b.c >= b.o ? 'var(--up)' : 'var(--down)')).attr('stroke-width', 1);
      g.selectAll('rect').data(bars).join('rect').attr('x', (b, i) => x(i)).attr('width', Math.max(1, x.bandwidth()))
        .attr('y', (b) => y(Math.max(b.o, b.c))).attr('height', (b) => Math.max(1, Math.abs(y(b.o) - y(b.c))))
        .attr('fill', (b) => (b.c >= b.o ? 'var(--up)' : 'var(--down)'));
    } else {
      const area = d3.area().x((b, i) => xc(i)).y0(mT + pH).y1((b) => y(b.c));
      svg.append('path').datum(bars).attr('d', area).attr('fill', ret >= 0 ? 'var(--up)' : 'var(--down)').attr('opacity', 0.08);
      svg.append('path').datum(bars).attr('d', d3.line().x((b, i) => xc(i)).y((b) => y(b.c))).attr('fill', 'none').attr('stroke', 'var(--s1)').attr('stroke-width', 1.8);
    }
    const ma = (k, color, dash) => svg.append('path').datum(bars).attr('d', d3.line().defined((b) => b[k] != null).x((b, i) => xc(i)).y((b) => y(b[k])))
      .attr('fill', 'none').attr('stroke', color).attr('stroke-width', 1.4).attr('stroke-dasharray', dash || null);
    ma('m50', 'var(--s2)'); ma('m200', 'var(--s4)', '5 3');
    // last price marker
    svg.append('line').attr('x1', mL).attr('x2', W - mR).attr('y1', y(last.c)).attr('y2', y(last.c)).attr('stroke', 'var(--faint)').attr('stroke-dasharray', '2 3');
    const lp = svg.append('g').attr('transform', `translate(${W - mR + 2},${y(last.c)})`);
    lp.append('rect').attr('x', 0).attr('y', -9).attr('width', mR - 4).attr('height', 18).attr('rx', 3).attr('fill', 'var(--ink)');
    lp.append('text').attr('x', 6).attr('y', 4).attr('class', 'sd-ax').style('fill', 'var(--surface)').text(F.inr(last.c));
    // crosshair + readout
    const read = dlg.querySelector('.sd-read');
    const legend = `<span class="k k50">50-day avg</span><span class="k k200">200-day avg</span>`;
    const show = (b) => {
      const ch = b.c / b.o - 1; const d = d3.utcFormat('%-d %b %Y')(b.t) + (b.te ? ' – ' + d3.utcFormat('%-d %b')(b.te) : '');
      read.innerHTML = `<b>${d}</b> O ${F.inr(b.o)} H ${F.inr(b.h)} L ${F.inr(b.l)} C <span class="${b.c >= b.o ? 'up' : 'down'}">${F.inr(b.c)} (${(ch >= 0 ? '+' : '') + (ch * 100).toFixed(2)}%)</span> · Vol ${F.int(b.v)}`
        + (b.m50 != null ? ` · <span class="k50">50d ${F.inr(b.m50)}</span>` : '') + (b.m200 != null ? ` · <span class="k200">200d ${F.inr(b.m200)}</span>` : '');
    };
    read.innerHTML = legend;
    const vx = svg.append('line').attr('y1', mT).attr('y2', H - 22).attr('stroke', 'var(--muted)').attr('stroke-dasharray', '3 3').attr('opacity', 0);
    const hy = svg.append('line').attr('x1', mL).attr('x2', W - mR).attr('stroke', 'var(--muted)').attr('stroke-dasharray', '3 3').attr('opacity', 0);
    svg.append('rect').attr('x', mL).attr('y', mT).attr('width', W - mR - mL).attr('height', H - 22 - mT).attr('fill', 'transparent').style('touch-action', 'pan-y')
      .on('pointermove', (ev) => {
        const [px, py] = d3.pointer(ev); const i = Math.max(0, Math.min(bars.length - 1, Math.round((px - mL - x.bandwidth() / 2) / x.step())));
        vx.attr('x1', xc(i)).attr('x2', xc(i)).attr('opacity', 1);
        if (py <= mT + pH) hy.attr('y1', py).attr('y2', py).attr('opacity', 1); else hy.attr('opacity', 0);
        show(bars[i]);
      })
      .on('pointerleave', () => { vx.attr('opacity', 0); hy.attr('opacity', 0); read.innerHTML = legend; });
  }

  // ------------------------------------------------------------ boot
  const start = () => {
    addSearch();
    loadIndex().then(() => { decorate(document.body); mo.observe(document.body, { childList: true, subtree: true }); });
    const m = location.hash.match(/[?&]chart=([^&]+)/); if (m) open(decodeURIComponent(m[1]));
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  window.MPChart = { open };
})();
