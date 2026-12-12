/* MarketPulse — static dashboard. Reads data/*.json (written by the publishing job) and draws every page. */
(function () {
  'use strict';

  // ---------------------------------------------------------------- helpers
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const ok = (v) => v != null && v !== '' && isFinite(v);
  const parseDay = d3.utcParse('%Y-%m-%d');
  const parseMonth = d3.utcParse('%Y-%m');
  const F = {
    inr: (v, d = 2) => (ok(v) ? Number(v).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d }) : '—'),
    int: (v) => (ok(v) ? Math.round(v).toLocaleString('en-IN') : '—'),
    pct: (v, d = 1) => { if (!ok(v)) return '—'; const r = Number(Number(v).toFixed(d)); return (r > 0 ? '+' : r < 0 ? '−' : '') + Math.abs(r).toFixed(d) + '%'; },
    plain: (v, d = 1) => (ok(v) ? Number(v).toFixed(d) : '—'),
    day: (s) => { const d = parseDay(String(s).slice(0, 10)); return d ? d3.utcFormat('%-d %b %Y')(d) : (s || '—'); },
    dayShort: (s) => { const d = parseDay(String(s).slice(0, 10)); return d ? d3.utcFormat('%-d %b')(d) : (s || '—'); },
    month: (s) => { const d = parseMonth(s); return d ? d3.utcFormat('%b %Y')(d) : s; },
    lakh: (cr, d = 2) => (ok(cr) ? (cr / 1e5).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d }) : '—'),
  };
  const signCls = (v) => (ok(v) ? (v > 0 ? 'up' : v < 0 ? 'down' : '') : '');
  const signed = (v, f = F.pct) => { const s = el('span', 'num ' + signCls(v), f(v)); return s; };
  const PALETTE = ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--s4)', 'var(--s5)', 'var(--s6)', 'var(--s7)', 'var(--s8)'];
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const errMsg = (node, msg) => { node.replaceChildren(el('p', 'err', msg)); };

  // ---------------------------------------------------------------- tooltip
  const tip = $('#tip');
  function tipShow(ev, title, rows) {
    tip.replaceChildren();
    if (title) tip.append(el('b', '', title));
    (rows || []).forEach(([a, b, cls]) => {
      const r = el('div', 'row'); r.append(el('span', '', a), el('span', cls || '', b)); tip.append(r);
    });
    tip.hidden = false;
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    let x = ev.clientX + 14, y = ev.clientY + 14;
    if (x + tw > innerWidth - 8) x = Math.max(8, ev.clientX - tw - 14);
    if (y + th > innerHeight - 8) y = Math.max(8, ev.clientY - th - 14);
    tip.style.left = x + 'px'; tip.style.top = y + 'px';
  }
  const tipHide = () => { tip.hidden = true; };
  addEventListener('scroll', tipHide, { passive: true });

  // ---------------------------------------------------------------- chart registry (draw when visible, redraw on resize)
  const charts = new Map();
  const ro = new ResizeObserver((entries) => {
    for (const e of entries) {
      const c = charts.get(e.target); const w = Math.round(e.contentRect.width);
      if (c && w > 0 && w !== c.w) { c.w = w; safeDraw(e.target, c.fn, w); }
    }
  });
  function safeDraw(node, fn, w) { try { fn(node, w); } catch (err) { console.error(err); errMsg(node, 'This chart could not be drawn.'); } }
  function chart(node, fn) { if (!node) return; charts.set(node, { fn, w: 0 }); ro.observe(node); }
  function redraw(node) { const c = charts.get(node); if (c && node.clientWidth) { c.w = node.clientWidth; safeDraw(node, c.fn, c.w); } }

  function measure(svg, texts, cls) {
    const g = svg.append('g'); let w = 0;
    texts.forEach((t) => { const n = g.append('text').attr('class', cls || '').text(t).node(); w = Math.max(w, n.getComputedTextLength()); });
    g.remove(); return w;
  }
  function svgFor(node, w, h, label) {
    node.replaceChildren();
    return d3.select(node).append('svg').attr('viewBox', `0 0 ${w} ${h}`).attr('height', h).attr('role', 'img').attr('aria-label', label);
  }
  function yAxisLeft(svg, y, ticks, fmt, x0, x1) {
    svg.append('g').selectAll('line').data(ticks).join('line').attr('class', 'gridline').attr('x1', x0).attr('x2', x1).attr('y1', y).attr('y2', y);
    svg.append('g').selectAll('text').data(ticks).join('text').attr('x', x0 - 8).attr('y', y).attr('dy', '0.32em').attr('text-anchor', 'end').text(fmt);
  }

  // ---------------------------------------------------------------- charts
  // multi-line time series with a hover rule
  function lineChart(node, w, o) {
    const H = o.height || 320;
    const svg = svgFor(node, w, H, o.label);
    const vals = o.series.flatMap((s) => s.v.filter(ok));
    if (vals.length && o.refInDomain && ok(o.ref)) vals.push(o.ref);
    if (!vals.length) { node.replaceChildren(el('p', 'empty', 'No data for this period.')); return; }
    const y = d3.scaleLinear().domain(d3.extent(vals)).nice().range([H - 26, 10]);
    const ticks = y.ticks(Math.max(3, Math.floor(H / 60)));
    const yf = o.yFmt || d3.format(',');
    const m = { l: measure(svg, ticks.map(yf)) + 14, r: o.right || 14 };
    const x = d3.scaleUtc().domain(d3.extent(o.x)).range([m.l, w - m.r]);
    yAxisLeft(svg, y, ticks, yf, m.l, w - m.r);
    if (ok(o.ref)) svg.append('line').attr('x1', m.l).attr('x2', w - m.r).attr('y1', y(o.ref)).attr('y2', y(o.ref)).style('stroke', 'var(--faint)').style('stroke-dasharray', '3 3');
    (o.refs || []).filter((r) => ok(r.v)).forEach((r) => {
      svg.append('line').attr('x1', m.l).attr('x2', w - m.r).attr('y1', y(r.v)).attr('y2', y(r.v)).style('stroke', r.color).style('stroke-width', 1.5).style('stroke-dasharray', r.dash || '6 4');
      if (r.label) svg.append('text').attr('x', w - m.r - 4).attr('y', y(r.v) + (r.below ? 13 : -5)).attr('text-anchor', 'end').style('font-size', '11px').style('font-weight', 600).style('fill', r.color)
        .style('paint-order', 'stroke').style('stroke', 'var(--surface)').style('stroke-width', 3).text(r.label);
    });
    svg.append('g').attr('class', 'axis').attr('transform', `translate(0,${H - 26})`)
      .call((o.xTicks ? d3.axisBottom(x).tickValues(o.xTicks(Math.max(2, Math.floor((w - m.l) / 95)))) : d3.axisBottom(x).ticks(Math.max(2, Math.floor((w - m.l) / 95)))).tickFormat(o.xFmt || null).tickSizeOuter(0));
    const line = d3.line().defined(ok).x((v, i) => x(o.x[i])).y((v) => y(v));
    o.series.forEach((s) => {
      svg.append('path').attr('d', line(s.v)).style('fill', 'none').style('stroke', s.color).style('stroke-width', s.width || 1.8).style('stroke-linejoin', 'round');
      let li = s.v.length - 1; while (li >= 0 && !ok(s.v[li])) li--;
      if (li >= 0) svg.append('circle').attr('cx', x(o.x[li])).attr('cy', y(s.v[li])).attr('r', 3).style('fill', s.color);
    });
    const rule = svg.append('line').attr('y1', 10).attr('y2', H - 26).style('stroke', 'var(--faint)').attr('opacity', 0);
    const dots = svg.append('g');
    const xs = o.x.map(Number);
    svg.append('rect').attr('x', m.l).attr('y', 0).attr('width', Math.max(0, w - m.l - m.r)).attr('height', H - 26).style('fill', 'transparent')
      .on('pointermove', (ev) => {
        const [px] = d3.pointer(ev); const i = d3.bisectCenter(xs, +x.invert(px));
        rule.attr('x1', x(o.x[i])).attr('x2', x(o.x[i])).attr('opacity', 1);
        dots.selectAll('circle').data(o.series.filter((s) => ok(s.v[i]))).join('circle').attr('r', 4).attr('cx', x(o.x[i])).attr('cy', (s) => y(s.v[i])).style('fill', (s) => s.color).style('stroke', 'var(--surface)').style('stroke-width', 2);
        const rows = o.series.filter((s) => ok(s.v[i])).sort((a, b) => b.v[i] - a.v[i]).map((s) => [s.name, (o.tipFmt || yf)(s.v[i])]).concat(o.tipExtra ? o.tipExtra(i) : []);
        tipShow(ev, (o.tipX || d3.utcFormat('%-d %b %Y'))(o.x[i]), rows);
      })
      .on('pointerleave', () => { rule.attr('opacity', 0); dots.selectAll('*').remove(); tipHide(); });
  }

  // horizontal diverging bars (positive right, negative left)
  function divBars(node, w, rows, o) {
    const bar = o.bar || 20, gap = 6;
    const H = 34 + Math.max(1, rows.length) * (bar + gap);
    const svg = svgFor(node, w, H, o.label);
    if (!rows.length) { node.replaceChildren(el('p', 'empty', o.empty || 'Nothing to show.')); return; }
    const m = { t: 6, l: measure(svg, rows.map(o.name)) + 14, r: 16, b: 26 };
    const lim = d3.max(rows, (d) => Math.abs(o.value(d))) || 1;
    const x = d3.scaleLinear().domain([-lim, lim]).range([m.l, w - m.r]).nice();
    const y = (i) => m.t + i * (bar + gap);
    svg.append('g').attr('class', 'axis').attr('transform', `translate(0,${H - m.b})`)
      .call(d3.axisBottom(x).ticks(Math.max(2, Math.floor((w - m.l) / 80))).tickFormat(o.tick || d3.format(',')).tickSizeOuter(0));
    svg.append('line').attr('x1', x(0)).attr('x2', x(0)).attr('y1', 0).attr('y2', H - m.b).style('stroke', 'var(--faint)');
    const g = svg.append('g');
    g.selectAll('rect.b').data(rows).join('rect').attr('class', 'b')
      .attr('x', (d) => Math.min(x(0), x(o.value(d)))).attr('y', (d, i) => y(i))
      .attr('width', (d) => Math.max(1, Math.abs(x(o.value(d)) - x(0)))).attr('height', bar).attr('rx', 3)
      .style('fill', (d) => (o.value(d) < 0 ? 'var(--down)' : 'var(--up)'))
      .style('opacity', (d) => (!o.selected || o.key(d) === o.selected ? 0.9 : 0.3));
    g.selectAll('text.nm').data(rows).join('text').attr('class', 'nm').attr('x', m.l - 8).attr('y', (d, i) => y(i) + bar / 2).attr('dy', '0.32em').attr('text-anchor', 'end')
      .style('font-weight', (d) => (o.key(d) === o.selected ? 600 : 400)).style('fill', 'var(--ink)').text(o.name);
    g.selectAll('text.v').data(rows).join('text').attr('class', 'v').attr('y', (d, i) => y(i) + bar / 2).attr('dy', '0.32em')
      .style('font-family', 'var(--f-mono)').text((d) => o.fmt(o.value(d)))
      .each(function (d) {
        const v = o.value(d), tw = this.getComputedTextLength() + 8, room = v < 0 ? x(v) - m.l : w - m.r - x(v);
        const inside = room < tw && Math.abs(x(v) - x(0)) > tw; const s = d3.select(this);
        if (v < 0) s.attr('x', inside ? x(v) + 4 : x(v) - 4).attr('text-anchor', inside ? 'start' : 'end');
        else s.attr('x', inside ? x(v) - 4 : x(v) + 4).attr('text-anchor', inside ? 'end' : 'start');
        if (inside) s.style('fill', 'var(--surface)');
      });
    g.selectAll('rect.hit').data(rows).join('rect').attr('class', 'hit').attr('x', 0).attr('y', (d, i) => y(i) - gap / 2).attr('width', w).attr('height', bar + gap).style('fill', 'transparent')
      .on('pointermove', (ev, d) => tipShow(ev, o.tipTitle(d), o.tipRows(d))).on('pointerleave', tipHide)
      .on('click', (ev, d) => o.onClick && o.onClick(d));
  }

  // vertical stacked bars over categories
  function stackBars(node, w, o) {
    const H = o.height || 300;
    const svg = svgFor(node, w, H, o.label);
    const rows = o.rows; if (!rows.length) { node.replaceChildren(el('p', 'empty', 'No data.')); return; }
    const keys = o.keys.map((k) => k.key);
    const st = d3.stack().keys(keys).value((r, k) => (ok(r[k]) ? r[k] : 0))(rows);
    const y = d3.scaleLinear().domain([0, d3.max(rows, (r) => d3.sum(keys, (k) => (ok(r[k]) ? r[k] : 0))) || 1]).nice().range([H - 26, 8]);
    const ticks = y.ticks(5), yf = o.yFmt || d3.format(',');
    const m = { l: measure(svg, ticks.map(yf)) + 14, r: 6 };
    const x = d3.scaleBand().domain(rows.map((r, i) => i)).range([m.l, w - m.r]).padding(0.2);
    yAxisLeft(svg, y, ticks, yf, m.l, w - m.r);
    const every = Math.max(1, Math.ceil(rows.length / Math.max(2, Math.floor((w - m.l) / 58))));
    svg.append('g').selectAll('text').data(rows.map((r, i) => i).filter((i) => (rows.length - 1 - i) % every === 0)).join('text')
      .attr('x', (i) => x(i) + x.bandwidth() / 2).attr('y', H - 8).attr('text-anchor', 'middle').text((i) => o.xLabel(rows[i]))
      .each(function () { const t = this.getComputedTextLength(), cx = +this.getAttribute('x'); if (cx - t / 2 < m.l - 10) this.setAttribute('x', m.l - 10 + t / 2); if (cx + t / 2 > w) this.setAttribute('x', w - t / 2); });
    svg.append('g').selectAll('g').data(st).join('g').style('fill', (s, i) => o.keys[i].color)
      .selectAll('rect').data((s) => s.map((p, i) => [p, i])).join('rect')
      .attr('x', ([, i]) => x(i)).attr('width', x.bandwidth()).attr('y', ([p]) => y(p[1])).attr('height', ([p]) => Math.max(0, y(p[0]) - y(p[1])))
      .style('opacity', ([, i]) => (o.faded && o.faded(rows[i]) ? 0.4 : 1));
    svg.append('g').selectAll('rect').data(rows.map((r, i) => i)).join('rect').attr('class', 'hit')
      .attr('x', (i) => x(i) - (x.step() - x.bandwidth()) / 2).attr('width', x.step()).attr('y', 0).attr('height', H - 26).style('fill', 'transparent')
      .on('pointermove', (ev, i) => tipShow(ev, o.tipTitle(rows[i]), o.tipRows(rows[i]))).on('pointerleave', tipHide);
  }

  // vertical grouped bars
  function groupBars(node, w, o) {
    const H = o.height || 240;
    const svg = svgFor(node, w, H, o.label);
    if (!o.cats.length) { node.replaceChildren(el('p', 'empty', 'No data.')); return; }
    const all = o.cats.flatMap((c) => o.groups.map((g) => o.value(c, g))).filter(ok);
    const y = d3.scaleLinear().domain(o.yDomain || [0, d3.max(all) || 1]).nice().range([H - 26, 10]);
    const ticks = y.ticks(5), yf = o.yFmt || d3.format(',');
    const m = { l: measure(svg, ticks.map(yf)) + 14, r: 6 };
    const x0 = d3.scaleBand().domain(o.cats.map((c, i) => i)).range([m.l, w - m.r]).padding(0.25);
    const x1 = d3.scaleBand().domain(o.groups.map((g, i) => i)).range([0, x0.bandwidth()]).padding(0.08);
    yAxisLeft(svg, y, ticks, yf, m.l, w - m.r);
    if (ok(o.ref)) svg.append('line').attr('x1', m.l).attr('x2', w - m.r).attr('y1', y(o.ref)).attr('y2', y(o.ref)).style('stroke', 'var(--faint)').style('stroke-dasharray', '3 3');
    const every = Math.max(1, Math.ceil(o.cats.length / Math.max(2, Math.floor((w - m.l) / 56))));
    svg.append('g').selectAll('text').data(o.cats.map((c, i) => i).filter((i) => (o.cats.length - 1 - i) % every === 0)).join('text')
      .attr('x', (i) => x0(i) + x0.bandwidth() / 2).attr('y', H - 8).attr('text-anchor', 'middle').text((i) => o.catLabel(o.cats[i]));
    const g = svg.append('g');
    o.cats.forEach((c, ci) => o.groups.forEach((gr, gi) => {
      const v = o.value(c, gr); if (!ok(v)) return;
      const color = typeof gr.color === 'function' ? gr.color(v, c) : gr.color;
      g.append('rect').attr('x', x0(ci) + x1(gi)).attr('width', x1.bandwidth()).attr('y', Math.min(y(v), y(0))).attr('height', Math.max(1, Math.abs(y(0) - y(v)))).attr('rx', 2).style('fill', color);
      if (o.showValues && x1.bandwidth() > 26) g.append('text').attr('x', x0(ci) + x1(gi) + x1.bandwidth() / 2).attr('y', y(v) - 5).attr('text-anchor', 'middle').style('font-family', 'var(--f-mono)').text(o.valFmt(v));
    }));
    svg.append('g').selectAll('rect').data(o.cats.map((c, i) => i)).join('rect').attr('class', 'hit')
      .attr('x', (i) => x0(i) - (x0.step() - x0.bandwidth()) / 2).attr('width', x0.step()).attr('y', 0).attr('height', H - 26).style('fill', 'transparent')
      .on('pointermove', (ev, i) => tipShow(ev, o.tipTitle(o.cats[i]), o.groups.map((gr) => [gr.label, (o.valFmt || yf)(o.value(o.cats[i], gr))]))).on('pointerleave', tipHide);
  }

  // ---------------------------------------------------------------- sortable table
  function makeTable(tableEl, cols, opts = {}) {
    const st = { sort: opts.sort || null, rows: [] };
    tableEl.replaceChildren();
    const hr = tableEl.createTHead().insertRow();
    cols.forEach((c) => {
      const th = el('th', c.num ? 'n' : '', c.label); c.th = th;
      if (c.sort !== false) {
        th.classList.add('sort'); th.tabIndex = 0;
        const go = () => { st.sort = st.sort && st.sort.key === c.key ? { key: c.key, dir: -st.sort.dir } : { key: c.key, dir: c.num ? -1 : 1 }; paint(); };
        th.addEventListener('click', go);
        th.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
      }
      hr.append(th);
    });
    const tb = tableEl.createTBody();
    const get = (c, r) => (c.get ? c.get(r) : r[c.key]);
    function paint() {
      cols.forEach((c) => { if (c.sort !== false) c.th.setAttribute('aria-sort', st.sort && st.sort.key === c.key ? (st.sort.dir > 0 ? 'ascending' : 'descending') : 'none'); });
      let rows = st.rows;
      if (st.sort) {
        const c = cols.find((k) => k.key === st.sort.key);
        rows = rows.slice().sort((a, b) => {
          const x = get(c, a), y = get(c, b);
          if (!ok(x) && !ok(y) && (x == null || y == null)) return (x == null) - (y == null);
          const cmp = ok(x) && ok(y) ? x - y : String(x ?? '').localeCompare(String(y ?? ''));
          return cmp * st.sort.dir;
        });
      }
      if (opts.limit) rows = rows.slice(0, opts.limit());
      if (!rows.length) { const tr = tb.insertRow(); tb.replaceChildren(tr); const td = tr.insertCell(); td.colSpan = cols.length; td.className = 'empty'; td.textContent = opts.empty || 'Nothing matches.'; return; }
      tb.replaceChildren(...rows.map((r) => {
        const tr = el('tr');
        const sym = typeof r.symbol === 'string' ? r.symbol : typeof r.s === 'string' ? r.s : null; if (sym) { tr.dataset.sym = sym.trim(); const nm = r.name || r.n; if (typeof nm === 'string') tr.dataset.nm = nm.trim(); }   // assets/chart.js makes it a chart link
        cols.forEach((c) => {
          const v = get(c, r); const td = el('td', [c.num ? 'n' : '', c.wrap ? 'w' : ''].join(' ').trim());
          const out = c.fmt ? c.fmt(v, r) : (v == null || v === '' ? '—' : v);
          if (out instanceof Node) td.append(out); else td.textContent = out;
          if (c.cls) { const k = c.cls(v, r); if (k) td.classList.add(k); }
          tr.append(td);
        });
        return tr;
      }));
    }
    return { set(rows) { st.rows = rows || []; paint(); }, repaint: paint };
  }

  // segmented controls: buttons with data-v inside a .seg
  function seg(id, onChange) {
    const g = document.getElementById(id); if (!g) return () => null;
    const btns = $$('button', g);
    if (!btns.some((b) => b.getAttribute('aria-pressed') === 'true')) btns[0].setAttribute('aria-pressed', 'true');
    btns.forEach((b) => { if (!b.hasAttribute('aria-pressed')) b.setAttribute('aria-pressed', 'false'); });
    btns.forEach((b) => b.addEventListener('click', () => { btns.forEach((x) => x.setAttribute('aria-pressed', x === b ? 'true' : 'false')); onChange(b.dataset.v); }));
    return () => (btns.find((b) => b.getAttribute('aria-pressed') === 'true') || btns[0]).dataset.v;
  }
  function kpis(container, items) {
    container.replaceChildren(...items.map((it) => {
      const k = el(it.href ? 'a' : 'div', 'kpi'); if (it.href) k.href = it.href;
      const v = el('span', 'v ' + (it.cls || ''), it.v);
      k.append(el('span', 'k', it.k), v, el('span', 's', it.s || ''));
      return k;
    }));
  }

  // ---------------------------------------------------------------- theme
  $('#theme-btn').addEventListener('click', () => {
    const cur = document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    const next = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('mp-theme', next); } catch (e) { /* storage blocked */ }
  });

  // ---------------------------------------------------------------- router
  const PAGES = { overview: 'Overview', live: 'Live today', markets: 'Indices', rotation: 'Sector rotation', highs: 'Highs', dma: '200-DMA', results: 'Results calendar', concalls: 'Concalls', guidance: 'Guidance changes', cash: 'Cash market volumes', deals: 'Bulk & block deals', fno: 'F&O positioning', skew: 'Volatility skew', mcx: 'MCX commodities', ipo: 'IPOs & GMP', backtest: 'Backtest', about: 'About' };
  let current = null;
  function route() {
    let p = location.hash.replace('#', '').split(/[/?]/)[0];   // #backtest/<state> carries a shared strategy; #page?chart=SYM opens a stock chart
    if (!PAGES[p]) p = 'overview';
    $$('.page').forEach((s) => { s.hidden = s.dataset.page !== p; });
    $$('.nav a').forEach((a) => { if (a.getAttribute('href') === '#' + p) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    document.title = p === 'overview' ? 'MarketPulse — Indian markets in one place' : `${PAGES[p]} · MarketPulse`;
    if (current && current !== p) scrollTo({ top: 0 });
    current = p; tipHide();
    if (p === 'concalls' && D.meta) renderConcalls();
    if (p === 'guidance' && D.meta) renderGuidance();
    if (p === 'skew' && D.meta) renderSkew();
    if (p === 'cash' && D.meta) renderCash();
    const active = $('.nav a[aria-current="page"]'); if (active) active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  addEventListener('hashchange', route);

  // ---------------------------------------------------------------- data
  const D = {};
  const BASE = window.MP_BASE || '';   // design previews in v2/<name>/ read the main site's data
  async function getJSON(name, v) {
    const r = await fetch(`${BASE}data/${name}.json` + (v ? `?v=${encodeURIComponent(v)}` : ''));   // browser cache OK: Pages sends max-age=600
    if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
    return r.json();
  }

  // ================================================================ PAGES
  function renderOverview() {
    const M = D.market;
    if (!M) { errMsg($('#ov-summary'), 'Market data is not available right now.'); return; }
    const wk = M.week || {};
    const n50 = (M.broad || []).find((r) => r.name === 'Nifty 50') || {};
    $('#ov-week').textContent = `Week to date · ${F.dayShort(wk.start)} – ${F.day(wk.end)} · ${(wk.trading_days || []).length} session${(wk.trading_days || []).length === 1 ? '' : 's'}`;
    $('#ov-nifty').textContent = F.inr(n50.close);
    const chg = $('#ov-nifty-chg'); chg.textContent = F.pct(n50.week_pct, 2); chg.className = 'chg ' + signCls(n50.week_pct);

    // summary sentence built from the numbers
    const sum = $('#ov-summary'); sum.replaceChildren();
    const find = (n) => (M.broad || []).find((r) => r.name === n);
    const sc = find('Nifty Smallcap 250') || find('Smallcap 250'), mc = find('Nifty Midcap 150') || find('Midcap 150');
    const add = (t) => sum.append(t); const strong = (t, cls) => { const s = el('strong', cls || '', t); sum.append(s); };
    if (sc && mc) { add('Midcaps '); strong(F.pct(mc.week_pct), signCls(mc.week_pct)); add(' and smallcaps '); strong(F.pct(sc.week_pct), signCls(sc.week_pct)); add(`, against ${F.pct(n50.week_pct)} for the Nifty 50. `); }
    if (ok(M.indices_up)) { strong(`${M.indices_up} of ${M.indices_total}`); add(' NSE indices are up for the week. '); }
    const secs = (M.sectors || []).filter((s) => ok(s.week_pct));
    if (secs.length) { const b = secs[0], w = secs[secs.length - 1]; add('Best sector: '); strong(`${b.name.replace(/^Nifty /, '')} ${F.pct(b.week_pct)}`, 'up'); add('; weakest: '); strong(`${w.name.replace(/^Nifty /, '')} ${F.pct(w.week_pct)}`, 'down'); add('.'); }

    // pulse line: Nifty 50, last 6 months
    chart($('#ov-pulse'), (node, w) => {
      const H = node.clientHeight || 190; const ih = D.indexhist; if (!ih || !ih.series['Nifty 50']) return;
      const n = 126, dates = ih.dates.slice(-n).map(parseDay), v = ih.series['Nifty 50'].slice(-n);
      const svg = svgFor(node, w, 190, 'Nifty 50, last six months');
      const vals = v.filter(ok); const y = d3.scaleLinear().domain(d3.extent(vals)).range([158, 16]);
      const lastTxt = d3.format(',.0f')(vals[vals.length - 1]);
      const x = d3.scaleUtc().domain(d3.extent(dates)).range([6, w - 16 - measure(svg, [lastTxt]) - 12]);
      const line = d3.line().defined(ok).x((d, i) => x(dates[i])).y((d) => y(d));
      const defs = svg.append('defs'); const gid = 'pg' + Math.random().toString(36).slice(2, 7);
      const grad = defs.append('linearGradient').attr('id', gid).attr('x1', 0).attr('x2', 0).attr('y1', 0).attr('y2', 1);
      grad.append('stop').attr('offset', '0%').style('stop-color', 'var(--accent)').style('stop-opacity', 0.22);
      grad.append('stop').attr('offset', '100%').style('stop-color', 'var(--accent)').style('stop-opacity', 0);
      const area = d3.area().defined(ok).x((d, i) => x(dates[i])).y0(166).y1((d) => y(d));
      svg.append('path').attr('d', area(v)).style('fill', `url(#${gid})`);
      const p = svg.append('path').attr('d', line(v)).style('fill', 'none').style('stroke', 'var(--accent)').style('stroke-width', 2.4).style('stroke-linejoin', 'round');
      if (!reduceMotion && !node.dataset.animated) {
        const L = p.node().getTotalLength(); node.dataset.animated = '1';
        p.attr('stroke-dasharray', `${L} ${L}`).attr('stroke-dashoffset', L).transition().duration(1400).ease(d3.easeCubicOut).attr('stroke-dashoffset', 0).on('end', () => p.attr('stroke-dasharray', null));
      }
      let li = v.length - 1; while (li > 0 && !ok(v[li])) li--;
      svg.append('circle').attr('cx', x(dates[li])).attr('cy', y(v[li])).attr('r', 4.5).style('fill', 'var(--accent)').style('stroke', 'var(--surface)').style('stroke-width', 2);
      svg.append('text').attr('x', x(dates[li]) + 10).attr('y', y(v[li])).attr('dy', '0.32em').style('font-family', 'var(--f-mono)').style('fill', 'var(--ink)').text(d3.format(',.0f')(v[li]));
      svg.append('text').attr('x', 6).attr('y', 188).text(`Nifty 50 · ${d3.utcFormat('%b %Y')(dates[0])} – ${d3.utcFormat('%b %Y')(dates[li])}`);
      const xs = dates.map(Number);
      const dot = svg.append('circle').attr('r', 4).style('fill', 'var(--ink)').attr('opacity', 0);
      svg.append('rect').attr('width', w).attr('height', 170).style('fill', 'transparent')
        .on('pointermove', (ev) => { const i = d3.bisectCenter(xs, +x.invert(d3.pointer(ev)[0])); if (!ok(v[i])) return; dot.attr('cx', x(dates[i])).attr('cy', y(v[i])).attr('opacity', 1); tipShow(ev, d3.utcFormat('%-d %b %Y')(dates[i]), [['Nifty 50', F.inr(v[i])]]); })
        .on('pointerleave', () => { dot.attr('opacity', 0); tipHide(); });
    });

    // KPIs
    const sb = M.stock_breadth_1d || {}, vix = M.vix || {}, fii = (M.fii_oi || {}).FII || {};
    const hh = (D.highs && D.highs.history) || []; const hl = hh[hh.length - 1], hp = hh[hh.length - 2];
    const dl = D.deals || {}; const dv = d3.sum(dl.rows || [], (r) => r.value_cr);
    const mm = mcxSummary();
    kpis($('#ov-kpis'), [
      { k: 'Stocks advancing, latest session', v: ok(sb.up_pct) ? sb.up_pct.toFixed(0) + '%' : '—', cls: sb.up_pct >= 50 ? 'up' : 'down', s: ok(sb.up) ? `${F.int(sb.up)} up · ${F.int(sb.down)} down` : '', href: '#markets' },
      { k: 'India VIX', v: F.plain(vix.level, 2), s: vix.range ? `Higher than ${Math.round(vix.range.percentile)}% of the past year` : '', href: '#fno' },
      { k: 'FII index futures, long share', v: ok(fii.end && fii.end.long_pct) ? fii.end.long_pct.toFixed(1) + '%' : '—', s: fii.prev ? `${fii.prev.long_pct.toFixed(1)}% a week earlier` : '', href: '#fno' },
      { k: 'Stocks near all-time highs', v: hl ? F.int(hl.near_ath) : '—', s: hl && hp ? `${hl.near_ath - hp.near_ath >= 0 ? '+' : '−'}${Math.abs(hl.near_ath - hp.near_ath)} vs previous scan` : '', href: '#highs' },
      (() => { const m = D.dma200; if (!m || !m.covered) return { k: 'Nifty 500 above 200-DMA', v: '—', href: '#dma' }; const pc = (100 * m.above) / m.covered; return { k: 'Nifty 500 above 200-DMA', v: pc.toFixed(0) + '%', cls: pc >= 50 ? 'up' : 'down', s: `${F.int(m.above)} above · ${F.int(m.covered - m.above)} below`, href: '#dma' }; })(),
      { k: `Bulk + block deals, ${F.dayShort(dl.date)}`, v: ok(dv) ? '₹' + F.int(dv) + ' cr' : '—', s: `${(dl.rows || []).length} trades`, href: '#deals' },
      { k: mm ? `MCX turnover, ${F.month(mm.month)}` : 'MCX turnover', v: mm ? '₹' + F.lakh(mm.total, 1) + ' L cr' : '—', s: mm && ok(mm.mom) ? `${F.pct(mm.mom)} vs previous month` : '', href: '#mcx' },
    ]);

    // broad table
    makeTable($('#ov-broad'), [
      { key: 'name', label: 'Index' },
      { key: 'close', label: 'Close', num: true, fmt: (v) => F.inr(v) },
      { key: 'week_pct', label: 'Week', num: true, fmt: (v) => signed(v) },
      { key: 'pe', label: 'P/E', num: true, fmt: (v) => F.plain(v, 1) },
      { key: 'pb', label: 'P/B', num: true, fmt: (v) => F.plain(v, 2) },
    ]).set(M.broad || []);

    // valuation gauges
    const gz = $('#ov-gauges'); gz.replaceChildren();
    Object.entries(M.valuation || {}).forEach(([name, v]) => {
      if (!v || !ok(v.current)) return;
      const pos = (x) => Math.max(0, Math.min(100, ((x - v.min) / (v.max - v.min || 1)) * 100));
      const g = el('div', 'gauge');
      const top = el('div', 'gauge-top'); top.append(el('strong', '', name), el('span', 'num', `P/E ${F.plain(v.current, 1)}`));
      const tr = el('div', 'gauge-track'); const md = el('span', 'gauge-med'); md.style.left = pos(v.median) + '%'; const cu = el('span', 'gauge-cur'); cu.style.left = pos(v.current) + '%';
      tr.append(md, cu);
      const sc2 = el('div', 'gauge-scale'); sc2.append(el('span', '', F.plain(v.min, 1)), el('span', '', 'median ' + F.plain(v.median, 1)), el('span', '', F.plain(v.max, 1)));
      const p = Math.round(v.percentile);
      g.append(top, tr, sc2, el('p', 'note', p < 50 ? `Cheaper than on ${100 - p}% of days in the last 5 years.` : `More expensive than on ${p}% of days in the last 5 years.`));
      gz.append(g);
    });

    // sector heatmap
    const heat = $('#ov-heat'); heat.replaceChildren();
    $('#ov-sector-note').textContent = `${secs.length} sectoral and thematic indices, week to date`;
    const lim = Math.max(2, d3.max(secs, (s) => Math.abs(s.week_pct)) || 2);
    secs.forEach((s) => {
      const t = el('div'); const k = Math.min(1, Math.abs(s.week_pct) / lim);
      t.style.background = `color-mix(in srgb, ${s.week_pct >= 0 ? 'var(--up)' : 'var(--down)'} ${Math.round(8 + 52 * k)}%, var(--surface))`;
      t.append(el('span', 'hn', s.name.replace(/^Nifty /i, '')), el('span', 'hv', F.pct(s.week_pct)));
      t.addEventListener('pointermove', (ev) => tipShow(ev, s.name, [['Close', F.inr(s.close)], ['Week', F.pct(s.week_pct, 2)], ['P/E', F.plain(s.pe, 1)], ['P/B', F.plain(s.pb, 2)]]));
      t.addEventListener('pointerleave', tipHide);
      heat.append(t);
    });

    // breadth
    chart($('#ov-breadth'), (node, w) => {
      const days = (M.breadth && M.breadth.daily) || [];
      groupBars(node, w, {
        height: 200, label: 'Advancing and declining stocks each session', cats: days, catLabel: (d) => d3.utcFormat('%a %-d')(parseDay(d.date)),
        groups: [{ key: 'adv', label: 'Advancing', color: 'var(--up)' }, { key: 'dec', label: 'Declining', color: 'var(--down)' }],
        value: (d, g) => d[g.key], valFmt: F.int, yFmt: (v) => F.int(v), showValues: true, tipTitle: (d) => F.day(d.date),
      });
    });

    // movers
    const ml = (list, ul) => { ul.replaceChildren(...(list || []).slice(0, 8).map((r) => { const li = el('li'); const nm = el('span', 'nm', r.name || r.symbol); nm.append(el('small', '', r.symbol)); li.append(nm, signed(r.week_pct)); li.title = `${r.name} · close ₹${F.inr(r.close)} · mcap ₹${F.int(r.mcap_cr)} cr`; return li; })); };
    ml((M.movers || {}).gainers, $('#ov-gainers')); ml((M.movers || {}).losers, $('#ov-losers'));

    // block deals teaser
    makeTable($('#ov-blocks'), [
      { key: 'dates', label: 'Date', get: (r) => (r.dates || []).slice().sort().pop() || '', fmt: (v, r) => (r && r.dates && r.dates.length ? r.dates.slice().sort().map((d) => F.dayShort(d)).join(', ') : (v ? F.dayShort(v) : '—')) },
      { key: 'name', label: 'Company', get: (r) => r.name || r.symbol },
      { key: 'client', label: 'Client', wrap: true },
      { key: 'side', label: 'Side', fmt: (v) => { const s = String(v || '').toLowerCase(); return el('span', s === 'buy' ? 'up' : 'down', s === 'buy' ? 'Buy' : 'Sell'); } },
      { key: 'value_cr', label: '₹ cr', num: true, fmt: (v) => F.inr(v, 1) },
    ], { sort: { key: 'value_cr', dir: -1 }, limit: () => 8, empty: 'No block deals this week.' }).set((((D.deals || {}).week || {}).block || {}).top || []);
  }

  // ---------------------------------------------------------------- Indices
  function renderMarkets() {
    const ih = D.indexhist; const R = D.rotation;
    if (ih && ih.dates && ih.dates.length) {
      const names = Object.keys(ih.series);
      const on = new Set(['Nifty 50', 'Midcap 150', 'Smallcap 250', 'Bank', 'Gold'].filter((n) => names.includes(n)));
      const box = $('#mk-series');
      const paintChips = () => {
        const sel = names.filter((n) => on.has(n));
        $$('.chip', box).forEach((c) => { const i = sel.indexOf(c.dataset.n); c.setAttribute('aria-pressed', i >= 0 ? 'true' : 'false'); c.querySelector('i').style.background = i >= 0 ? PALETTE[i % PALETTE.length] : 'var(--faint)'; });
      };
      box.replaceChildren(...names.map((n) => { const b = el('button', 'chip'); b.type = 'button'; b.dataset.n = n; b.append(el('i'), n); b.addEventListener('click', () => { if (on.has(n)) { if (on.size > 1) on.delete(n); } else on.add(n); paintChips(); redraw($('#mk-chart')); }); return b; }));
      paintChips();
      const range = seg('mk-range', () => redraw($('#mk-chart')));
      chart($('#mk-chart'), (node, w) => {
        const n = Number(range()); const dates = ih.dates.slice(-n).map(parseDay);
        const sel = names.filter((k) => on.has(k));
        const series = sel.map((k, i) => {
          const raw = ih.series[k].slice(-n); const base = raw.find(ok);
          return { name: k, color: PALETTE[i % PALETTE.length], v: raw.map((v) => (ok(v) && base ? (v / base) * 100 : null)) };
        });
        lineChart(node, w, { x: dates, series, height: 340, ref: 100, yFmt: d3.format(',.0f'), tipFmt: (v) => F.plain(v, 1), label: 'Selected indices rebased to 100' });
      });
    } else errMsg($('#mk-chart'), 'Index history is not available right now.');

    if (R && R.returns && R.returns.length) {
      const mode = seg('mk-mode', () => paint());
      const grp = $('#mk-group');
      const per = ['1W', '1M', '3M', '6M', '1Y', 'YTD'];
      const groupName = { bench: 'Benchmark', sector: 'Sector', factor: 'Factor', asset: 'Asset' };
      let t = null;
      const paint = () => {
        const m = mode();
        t = makeTable($('#mk-returns'), [
          { key: 'name', label: 'Name' },
          { key: 'group', label: 'Group', fmt: (v) => groupName[v] || v || '—' },
          { key: 'last', label: 'Last', num: true, fmt: (v) => F.inr(v) },
          ...per.map((p) => ({ key: m + p, label: m === 'x' ? `${p} vs N50` : p, num: true, fmt: (v) => signed(v) })),
        ], { sort: { key: m + '1M', dir: -1 } });
        t.set(R.returns.filter((r) => !grp.value || r.group === grp.value));
      };
      grp.addEventListener('change', paint); paint();
      $('#mk-ret-note').textContent = R.asof ? `Daily closes, ${R.asof.replace(/^.*to /, 'to ')}` : '';
    } else errMsg($('#mk-returns'), 'Returns are not available right now.');

    const ratios = D.ratios || [];
    const pairs = [...new Set(ratios.map((r) => r.pair))];
    const sel = $('#mk-ratio');
    sel.replaceChildren(...pairs.map((p) => new Option(p, p)));
    sel.addEventListener('change', () => redraw($('#mk-ratio-chart')));
    chart($('#mk-ratio-chart'), (node, w) => {
      const rows = ratios.filter((r) => r.pair === sel.value);
      if (!rows.length) { node.replaceChildren(el('p', 'empty', 'No ratio data.')); return; }
      lineChart(node, w, { x: rows.map((r) => parseDay(r.date)), series: [{ name: sel.value, color: 'var(--s1)', v: rows.map((r) => r.value), width: 2 }], height: 280, ref: 100, yFmt: d3.format(',.0f'), tipFmt: (v) => F.plain(v, 1), label: 'Ratio of two indices, rebased to 100' });
    });
  }

  // ---------------------------------------------------------------- Rotation
  const QCOL = { Leading: 'var(--up)', Improving: 'var(--s1)', Weakening: 'var(--warn)', Lagging: 'var(--down)' };
  function renderRotation() {
    const R = D.rotation;
    if (!R || !R.tails || !R.tails.length) { errMsg($('#rt-chart'), 'Rotation data is not available right now.'); return; }
    const rowsBy = new Map((R.rows || []).map((r) => [r.name, r]));
    const group = seg('rt-group', () => redraw($('#rt-chart')));
    $('#rt-tail').addEventListener('change', () => redraw($('#rt-chart')));
    const last = R.tails[R.tails.length - 1];
    $('#rt-asof').textContent = `Weekly data to ${F.day(last.date)}, against the Nifty 500. Hover a dot for details.`;
    const byName = d3.group(R.tails, (t) => t.name);

    chart($('#rt-chart'), (node, w) => {
      const g0 = group(), tailN = Number($('#rt-tail').value);
      const names = [...byName.keys()].filter((n) => n !== 'Nifty 500' && (!g0 || byName.get(n)[0].group === g0));
      const series = names.map((n) => ({ name: n, pts: byName.get(n).slice(-tailN) }));
      const H = Math.max(380, Math.min(560, w * 0.7));
      const svg = svgFor(node, w, H, 'Relative rotation graph');
      const pts = series.flatMap((s) => s.pts);
      if (!pts.length) { node.replaceChildren(el('p', 'empty', 'No series in this group.')); return; }
      const dx = Math.max(1.5, d3.max(pts, (p) => Math.abs(p.rs_ratio - 100)) * 1.15);
      const dy = Math.max(1, d3.max(pts, (p) => Math.abs(p.rs_mom - 100)) * 1.2);
      const m = { l: 40, r: 16, t: 12, b: 34 };
      const x = d3.scaleLinear().domain([100 - dx, 100 + dx]).range([m.l, w - m.r]);
      const y = d3.scaleLinear().domain([100 - dy, 100 + dy]).range([H - m.b, m.t]);
      const quads = [['Improving', 100 - dx, 100 + dy], ['Leading', 100, 100 + dy], ['Lagging', 100 - dx, 100], ['Weakening', 100, 100]];
      quads.forEach(([q, qx, qy]) => {
        svg.append('rect').attr('x', x(qx)).attr('y', y(qy)).attr('width', x(qx + dx) - x(qx)).attr('height', y(qy - dy) - y(qy)).style('fill', QCOL[q]).style('fill-opacity', 0.06);
        const left = qx < 100, topq = qy > 100;
        svg.append('text').attr('x', left ? x(qx) + 8 : x(qx + dx) - 8).attr('y', topq ? y(qy) + 16 : y(qy - dy) - 8).attr('text-anchor', left ? 'start' : 'end')
          .style('fill', QCOL[q]).style('font-weight', 600).style('font-size', '12px').text(q.toUpperCase());
      });
      svg.append('line').attr('x1', x(100)).attr('x2', x(100)).attr('y1', m.t).attr('y2', H - m.b).style('stroke', 'var(--faint)');
      svg.append('line').attr('x1', m.l).attr('x2', w - m.r).attr('y1', y(100)).attr('y2', y(100)).style('stroke', 'var(--faint)');
      svg.append('g').attr('class', 'axis').attr('transform', `translate(0,${H - m.b})`).call(d3.axisBottom(x).ticks(Math.max(3, Math.floor(w / 110))).tickSizeOuter(0));
      svg.append('g').attr('class', 'axis').attr('transform', `translate(${m.l},0)`).call(d3.axisLeft(y).ticks(6).tickSizeOuter(0));
      svg.append('text').attr('x', w - m.r).attr('y', H - 4).attr('text-anchor', 'end').text('RS-ratio (relative strength) →');
      svg.append('text').attr('x', m.l + 8).attr('y', m.t + 32).text('↑ RS-momentum');
      const line = d3.line().x((p) => x(p.rs_ratio)).y((p) => y(p.rs_mom)).curve(d3.curveCatmullRom.alpha(0.5));
      const placed = [];
      series.forEach((s) => {
        const head = s.pts[s.pts.length - 1]; const col = QCOL[head.quadrant] || 'var(--s1)';
        if (s.pts.length > 1) {
          svg.append('path').attr('d', line(s.pts)).style('fill', 'none').style('stroke', col).style('stroke-width', 1.5).style('stroke-opacity', 0.45);
          svg.append('g').selectAll('circle').data(s.pts.slice(0, -1)).join('circle').attr('cx', (p) => x(p.rs_ratio)).attr('cy', (p) => y(p.rs_mom)).attr('r', 2).style('fill', col).style('fill-opacity', 0.45);
        }
        const hx = x(head.rs_ratio), hy = y(head.rs_mom);
        // label placement: try right, left, above, below; skip if all collide
        const tw = s.name.length * 6.4 + 4, th = 13;
        const cands = [[hx + 8, hy - th / 2, 'start'], [hx - 8 - tw, hy - th / 2, 'end'], [hx - tw / 2, hy - 8 - th, 'middle'], [hx - tw / 2, hy + 8, 'middle']];
        const fit = cands.find(([bx, by]) => bx >= m.l && bx + tw <= w - m.r && by >= m.t && by + th <= H - m.b && !placed.some((b) => bx < b[0] + b[2] && bx + tw > b[0] && by < b[1] + b[3] && by + th > b[1]));
        if (fit) {
          placed.push([fit[0], fit[1], tw, th]);
          const tx = fit[2] === 'start' ? fit[0] : fit[2] === 'end' ? fit[0] + tw : fit[0] + tw / 2;
          svg.append('text').attr('x', tx).attr('y', fit[1] + th / 2).attr('dy', '0.32em').attr('text-anchor', fit[2]).style('fill', 'var(--ink)').style('font-size', '11.5px').text(s.name);
        }
        svg.append('circle').attr('class', 'hit').attr('cx', hx).attr('cy', hy).attr('r', 6).style('fill', col).style('stroke', 'var(--surface)').style('stroke-width', 2)
          .on('pointermove', (ev) => {
            const r = rowsBy.get(s.name) || {};
            tipShow(ev, s.name, [['Quadrant', head.quadrant], ['Last week', r.prev_quadrant || '—'], ['RS-ratio', F.plain(head.rs_ratio, 2)], ['RS-momentum', F.plain(head.rs_mom, 2)], ['vs Nifty 50, 1W', F.pct(r.x1W)], ['vs Nifty 50, 1M', F.pct(r.x1M)], ['vs Nifty 50, 3M', F.pct(r.x3M)]]);
          }).on('pointerleave', tipHide);
      });
    });

    const qs = $('#rt-quads'); qs.replaceChildren();
    [['Leading', R.leading], ['Improving', R.improving], ['Weakening', R.weakening], ['Lagging', R.lagging]].forEach(([q, list]) => {
      const c = el('div', 'quad'); const h = el('h3', 'q-' + q); h.append(el('span', '', q), el('span', 'num', String((list || []).length)));
      const tags = el('div', 'tags'); (list || []).forEach((n) => tags.append(el('span', 'tag', n)));
      if (!(list || []).length) tags.append(el('span', 'muted', 'None'));
      c.append(h, tags); qs.append(c);
    });
    const ch = $('#rt-changed'); ch.replaceChildren(...(R.changed || []).map((c) => { const li = el('li'); const a = el('span', 'nm', c.name); const b = el('span'); b.append(el('span', 'q-' + c.frm, c.frm), ' → ', el('span', 'q-' + c.to, c.to)); li.append(a, b); return li; }));
    if (!(R.changed || []).length) ch.append(el('li', 'muted', 'No quadrant changes this week.'));
    const rs = $('#rt-rising'); rs.replaceChildren(...(R.rising || []).map((r) => { const li = el('li'); li.append(el('span', 'nm', r.name), el('span', 'num up', '+' + F.plain(r.mom_change_4w, 2))); return li; }));

    makeTable($('#rt-table'), [
      { key: 'name', label: 'Name' },
      { key: 'group', label: 'Group' },
      { key: 'quadrant', label: 'Quadrant', fmt: (v) => el('span', 'pill q-' + v, v || '—') },
      { key: 'prev_quadrant', label: 'Last week', fmt: (v) => el('span', 'q-' + v, v || '—') },
      { key: 'rs_ratio', label: 'RS-ratio', num: true, fmt: (v) => F.plain(v, 2) },
      { key: 'rs_mom', label: 'RS-mom', num: true, fmt: (v) => F.plain(v, 2) },
      { key: 'mom_change_4w', label: 'Mom Δ 4W', num: true, fmt: (v) => signed(v, (x) => (x > 0 ? '+' : '') + F.plain(x, 2)) },
      { key: 'x1W', label: 'vs N50 1W', num: true, fmt: (v) => signed(v) },
      { key: 'x1M', label: '1M', num: true, fmt: (v) => signed(v) },
      { key: 'x3M', label: '3M', num: true, fmt: (v) => signed(v) },
    ], { sort: { key: 'rs_ratio', dir: -1 } }).set(R.rows || []);
  }

  // ---------------------------------------------------------------- Highs
  function renderHighs() {
    const H = D.highs;
    if (!H || !H.rows) { errMsg($('#hi-table'), 'Highs data is not available right now.'); return; }
    const hist = H.history || []; const l = hist[hist.length - 1] || {}, p = hist[hist.length - 2];
    const diff = (a, b) => (ok(a) && ok(b) ? `${a - b >= 0 ? '+' : '−'}${Math.abs(a - b)} vs previous scan` : '');
    kpis($('#hi-kpis'), [
      { k: 'Near all-time high', v: F.int(l.near_ath), s: p ? diff(l.near_ath, p.near_ath) : '' },
      { k: 'Closed at a new all-time high', v: F.int(l.new_ath), cls: 'up', s: `on ${F.dayShort(l.date)}` },
      { k: 'Near 52-week high', v: F.int(l.near_52w), s: p ? diff(l.near_52w, p.near_52w) : '' },
      { k: 'New to the ATH list this week', v: F.int(((D.market || {}).highs || {}).new_count), s: 'not on the list last week' },
    ]);
    chart($('#hi-hist'), (node, w) => groupBars(node, w, {
      height: 230, label: 'Number of stocks near all-time and 52-week highs by day', cats: hist, catLabel: (d) => d3.utcFormat('%-d %b')(parseDay(d.date)),
      groups: [{ key: 'near_ath', label: 'Near all-time high', color: 'var(--s1)' }, { key: 'near_52w', label: 'Near 52-week high', color: 'var(--s2)' }],
      value: (d, g) => d[g.key], valFmt: F.int, tipTitle: (d) => F.day(d.date),
    }));
    const nl = ((D.market || {}).highs || {}).new_list || [];
    const box = $('#hi-new'); box.replaceChildren(...nl.map((r) => { const t = el('span', 'tag', r.symbol); t.title = `${r.name} · ₹${F.int(+r.mcap_cr)} cr · ${F.pct(+r.pct_from_ath)} from ATH`; return t; }));
    $('#hi-new-note').textContent = nl.length ? `${nl.length} shown, largest first` : '';
    $('#hi-new-card').hidden = !nl.length;
    $('#hi-asof').textContent = `Scan of ${F.day(H.asof)}`;

    const list = seg('hi-list', () => paint());
    const t = makeTable($('#hi-table'), [
      { key: 'symbol', label: 'Symbol' },
      { key: 'name', label: 'Company', wrap: true },
      { key: 'close', label: 'Close', num: true, fmt: (v) => F.inr(v) },
      { key: 'mcap_cr', label: 'Mcap ₹ cr', num: true, fmt: (v) => F.int(v) },
      { key: 'pct_from_high', label: 'vs high', num: true, fmt: (v) => signed(v, (x) => F.pct(x, 2)) },
      { key: 'high_date', label: 'Previous high on', fmt: (v) => F.day(v) },
    ], { sort: { key: 'pct_from_high', dir: -1 }, empty: 'No stocks match these filters.' });
    const paint = () => {
      const L = list(), min = Number($('#hi-mcap').value), q = $('#hi-q').value.trim().toLowerCase(), nw = $('#hi-newonly').checked;
      const all = H.rows.filter((r) => r.list === L);
      const rows = all.filter((r) => (r.mcap_cr || 0) >= min && (!nw || r.pct_from_high > 0) && (!q || r.symbol.toLowerCase().includes(q) || String(r.name).toLowerCase().includes(q)));
      $('#hi-count').textContent = `${F.int(rows.length)} of ${F.int(all.length)}`;
      t.set(rows);
    };
    ['hi-mcap', 'hi-newonly'].forEach((id) => $('#' + id).addEventListener('change', paint));
    $('#hi-q').addEventListener('input', paint);
    paint();
  }

  // ---------------------------------------------------------------- 200-DMA
  const DMA_G = { n500: { name: 'Nifty 500', color: 'var(--s1)' }, mid: { name: 'Midcap 150', color: 'var(--s4)' }, small: { name: 'Smallcap 250', color: 'var(--s3)' } };
  function renderDma() {
    const M = D.dma200;
    if (!M || !M.rows) { errMsg($('#dm-table'), '200-DMA data is not available right now.'); return; }
    // history: columnar {date:[], n500:{pct,above,total,idx}, mid:{...}, small:{...}}; older files were flat (Nifty 500 only)
    const Hc = M.history || {};
    const dates = Hc.date || (Array.isArray(Hc) ? Hc.map((h) => h.date) : []);
    const col = (g, f) => (Hc[g] ? Hc[g][f] : g === 'n500' && Hc[f === 'idx' ? 'n500' : f]) || [];
    const allX = dates.map(parseDay);
    const G = M.groups || { n500: { universe: M.universe, covered: M.covered, above: M.above } };
    const last = (g) => { const v = col(g, 'pct'); return v[v.length - 1]; };
    const prev = (g, n) => { const v = col(g, 'pct'); return v[v.length - 1 - n]; };
    const chg = (g, n) => { const a = last(g), b = prev(g, n); return ok(a) && ok(b) ? a - b : null; };
    const pts = (v) => (ok(v) ? (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(1) + ' pts' : '—');
    const up = M.rows.filter((r) => r.crossed && r.above), dn = M.rows.filter((r) => r.crossed && !r.above);
    kpis($('#dm-kpis'), [
      ...Object.keys(DMA_G).filter((g) => G[g]).map((g) => {
        const s = G[g], pc = s.covered ? (100 * s.above) / s.covered : null;
        return { k: `${DMA_G[g].name} above 200-DMA`, v: ok(pc) ? pc.toFixed(1) + '%' : '—', cls: pc >= 50 ? 'up' : 'down',
          s: `${F.int(s.above)} above · ${F.int(s.covered - s.above)} below · ${pts(chg(g, 1))} on the day` };
      }),
      { k: 'Crossed today (Nifty 500)', v: `${up.length} ↑ · ${dn.length} ↓`, s: `moved above · fell below on ${F.dayShort(M.asof)}` },
    ]);

    // ---- history chart: one group with mean/median, or all three compared
    const grpSel = seg('dm-grp', () => drawHist(rangeSel()));
    const rangeSel = seg('dm-range', (v) => drawHist(v));
    const periodName = (months) => ({ 3: '3 months', 12: '1 year', 36: '3 years', 60: '5 years', 0: 'since ' + (dates[0] || '').slice(0, 4) }[months] || 'period');
    const statTxt = (pv) => { const mn = d3.mean(pv), md = d3.median(pv); return [mn, md]; };
    function drawHist(months) {
      let i0 = 0;
      if (+months) { const from = d3.utcMonth.offset(allX[allX.length - 1], -months); i0 = Math.max(0, d3.bisectLeft(allX.map(Number), +from)); }
      const xs = allX.slice(i0);
      const xf = +months && +months <= 12 ? d3.utcFormat('%-d %b') : d3.utcFormat('%b %Y');
      const g = grpSel(), lbl = periodName(months), over = +months ? 'over ' : '';
      const legend = $('#dm-legend');
      if (g !== 'all') {
        const pv = col(g, 'pct').slice(i0), [mean, med] = statTxt(pv.filter(ok)), mb = mean >= med, C = DMA_G[g];
        legend.innerHTML = `<span><i style="background:${C.color}"></i>${C.name} share above 200-DMA</span><span><i class="dash" style="border-color:var(--s2)"></i>Mean for period</span><span><i class="dash dot" style="border-color:var(--s6)"></i>Median for period</span><span><i class="dash" style="border-color:var(--faint)"></i>50%</span>`;
        const vals = pv.filter(ok);
        $('#dm-stats').replaceChildren(
          el('span', 'stat-mean', `Mean ${ok(mean) ? mean.toFixed(1) + '%' : '—'}`), ' · ', el('span', 'stat-med', `Median ${ok(med) ? med.toFixed(1) + '%' : '—'}`),
          ` ${over}${lbl} (${F.int(vals.length)} sessions) · range ${vals.length ? d3.min(vals).toFixed(0) + '–' + d3.max(vals).toFixed(0) + '%' : '—'}`);
        chart($('#dm-hist'), (node, w) => lineChart(node, w, {
          height: 260, label: `Percentage of ${C.name} stocks above their 200-day moving average, with mean and median for the period`,
          x: xs, series: [{ name: C.name, v: pv, color: C.color, width: 1.6 }],
          ref: 50, refInDomain: true, yFmt: (v) => v + '%', tipFmt: (v) => v.toFixed(1) + '%', xFmt: xf,
          refs: [{ v: mean, label: `Mean ${ok(mean) ? mean.toFixed(1) : ''}%`, color: 'var(--s2)', below: !mb },
                 { v: med, label: `Median ${ok(med) ? med.toFixed(1) : ''}%`, color: 'var(--s6)', dash: '2 3', below: mb }],
        }));
        $('#dm-idx-title').textContent = `${C.name} index`;
        const iv = col(g, 'idx').slice(i0);
        chart($('#dm-idx'), (node, w) => lineChart(node, w, {
          height: 150, label: `${C.name} index level, same period`, x: xs, series: [{ name: C.name, v: iv, color: 'var(--s2)', width: 1.4 }], yFmt: d3.format(',.0f'), xFmt: xf,
        }));
      } else {
        const keys = Object.keys(DMA_G).filter((k) => Hc[k] || k === 'n500');
        legend.innerHTML = keys.map((k) => `<span><i style="background:${DMA_G[k].color}"></i>${DMA_G[k].name}</span>`).join('') + '<span><i class="dash" style="border-color:var(--faint)"></i>50%</span>';
        const parts = [];
        keys.forEach((k, n) => {
          const [mn, md] = statTxt(col(k, 'pct').slice(i0).filter(ok));
          if (n) parts.push(' · ');
          const s = el('span', null, `${DMA_G[k].name}: mean ${ok(mn) ? mn.toFixed(1) + '%' : '—'}, median ${ok(md) ? md.toFixed(1) + '%' : '—'}`); s.style.color = DMA_G[k].color; s.style.fontWeight = 600;
          parts.push(s);
        });
        $('#dm-stats').replaceChildren(...parts, ` ${over}${lbl}`);
        chart($('#dm-hist'), (node, w) => lineChart(node, w, {
          height: 260, label: 'Percentage of stocks above their 200-day moving average: Nifty 500, Midcap 150 and Smallcap 250',
          x: xs, series: keys.map((k) => ({ name: DMA_G[k].name, v: col(k, 'pct').slice(i0), color: DMA_G[k].color, width: 1.4 })),
          ref: 50, refInDomain: true, yFmt: (v) => v + '%', tipFmt: (v) => v.toFixed(1) + '%', xFmt: xf,
        }));
        $('#dm-idx-title').textContent = 'Index levels, rebased to 100 at the start of the period';
        const rebased = keys.map((k) => { const v = col(k, 'idx').slice(i0); const b = v.find(ok); return { name: DMA_G[k].name, v: v.map((x) => (ok(x) && b ? (100 * x) / b : null)), color: DMA_G[k].color, width: 1.4 }; });
        chart($('#dm-idx'), (node, w) => lineChart(node, w, {
          height: 170, label: 'Nifty 500, Midcap 150 and Smallcap 250 index levels rebased to 100', x: xs, series: rebased, ref: 100, yFmt: d3.format(',.0f'), tipFmt: (v) => v.toFixed(1), xFmt: xf,
        }));
      }
      [$('#dm-hist'), $('#dm-idx')].forEach(redraw);
    }
    drawHist(rangeSel());
    const n5 = col('n500', 'pct'), lp = n5[n5.length - 1];
    if (ok(lp) && n5.length > 250) {
      const below = n5.filter((v) => ok(v) && v < lp).length, tot = n5.filter(ok).length;
      $('#dm-pctl').textContent = `Nifty 500 today: ${lp.toFixed(1)}%, higher than ${Math.round((100 * below) / tot)}% of days since ${(dates[0] || '').slice(0, 4)}`;
    }
    $('#dm-hist-note').textContent = `Daily since ${F.day(dates[0])}. Uses today's index members for every past date, so older readings leave out companies that have since dropped out`
      + (M.nightly_from ? `; values before ${F.day(M.nightly_from)} were rebuilt from Yahoo Finance adjusted closes and can differ from the nightly scan by about 1 point.` : '.')
      + ' The Midcap 150 index line starts later because older index data is not available.';

    // ---- crossings and sectors (Nifty 500)
    const tag = (r) => { const t = el('span', 'tag', r.symbol); t.title = `${r.name}${r.seg ? ' · ' + r.seg + 'cap' : ''} · ₹${F.inr(r.close)} · ${F.pct(r.pct, 2)} vs 200-DMA ₹${F.inr(r.dma)}`; return t; };
    $('#dm-cross-up').replaceChildren(...(up.length ? up.sort((a, b) => b.pct - a.pct).map(tag) : [el('span', 'note', 'None')]));
    $('#dm-cross-down').replaceChildren(...(dn.length ? dn.sort((a, b) => a.pct - b.pct).map(tag) : [el('span', 'note', 'None')]));
    $('#dm-cross-note').textContent = `Session of ${F.day(M.asof)}`;
    const sec = (M.sectors || []).filter((s) => s.total >= 3);
    chart($('#dm-sec'), (node, w) => {
      const rowH = 22, H = sec.length * rowH + 24;
      const svg = svgFor(node, w, H, 'Share of stocks above their 200-day moving average by sector');
      const lw = Math.min(170, measure(svg, sec.map((s) => s.industry)) + 10), rw = 64;
      const x = d3.scaleLinear().domain([0, 100]).range([lw, w - rw]);
      svg.append('line').attr('x1', x(50)).attr('x2', x(50)).attr('y1', 0).attr('y2', H - 20).style('stroke', 'var(--faint)').style('stroke-dasharray', '3 3');
      svg.append('text').attr('x', x(50)).attr('y', H - 6).attr('text-anchor', 'middle').style('font-size', '11px').style('fill', 'var(--muted)').text('50%');
      const gg = svg.selectAll('g.r').data(sec).join('g').attr('class', 'r').attr('transform', (d, i) => `translate(0,${i * rowH})`);
      gg.append('text').attr('x', lw - 8).attr('y', rowH / 2).attr('dy', '0.35em').attr('text-anchor', 'end').style('font-size', '12px').style('fill', 'var(--ink)')
        .text((d) => (d.industry.length > 24 ? d.industry.slice(0, 23) + '…' : d.industry));
      gg.append('rect').attr('x', x(0)).attr('y', 4).attr('height', rowH - 8).attr('width', Math.max(0, x(100) - x(0))).attr('rx', 3).style('fill', 'var(--surface-2)');
      gg.append('rect').attr('x', x(0)).attr('y', 4).attr('height', rowH - 8).attr('width', (d) => Math.max(0, x(d.pct) - x(0))).attr('rx', 3)
        .style('fill', (d) => (d.pct >= 50 ? 'var(--up)' : 'var(--down)'));
      gg.append('text').attr('x', w - rw + 6).attr('y', rowH / 2).attr('dy', '0.35em').style('font-size', '12px').style('fill', 'var(--muted)').style('font-variant-numeric', 'tabular-nums')
        .text((d) => `${Math.round(d.pct)}% (${d.above}/${d.total})`);
      gg.append('rect').attr('x', 0).attr('y', 0).attr('width', w).attr('height', rowH).style('fill', 'transparent')
        .on('pointermove', (ev, d) => tipShow(ev, d.industry, [['Above 200-DMA', `${d.above} of ${d.total}`], ['Share', d.pct.toFixed(1) + '%']]))
        .on('pointerleave', tipHide);
    });

    // ---- full table
    const sel = $('#dm-sector');
    [...new Set(M.rows.map((r) => r.industry))].sort().forEach((s) => { const o = el('option', null, s); o.value = s; sel.append(o); });
    $('#dm-asof').textContent = `Closes of ${F.day(M.asof)} · ${F.int(M.covered)} of ${F.int(M.universe)} Nifty 500 stocks`;
    const list = seg('dm-list', () => paint());
    const t = makeTable($('#dm-table'), [
      { key: 'symbol', label: 'Symbol' },
      { key: 'name', label: 'Company', wrap: true },
      { key: 'seg', label: 'Size', fmt: (v) => ({ Large: 'Large (Nifty 100)', Mid: 'Midcap 150', Small: 'Smallcap 250' }[v] || '—') },
      { key: 'industry', label: 'Sector', wrap: true },
      { key: 'close', label: 'Close', num: true, fmt: (v) => F.inr(v) },
      { key: 'dma', label: '200-DMA', num: true, fmt: (v) => F.inr(v) },
      { key: 'pct', label: 'vs 200-DMA', num: true, fmt: (v) => signed(v, (x) => F.pct(x, 2)) },
      { key: 'days', label: 'Sessions on this side', num: true, fmt: (v, r) => (r.crossed ? 'Crossed today' : F.int(v) + (r.capped ? '+' : '')) },
    ], { sort: { key: 'pct', dir: -1 }, empty: 'No stocks match these filters.' });
    const paint = () => {
      const L = list() === 'above', s = sel.value, z = $('#dm-size').value, q = $('#dm-q').value.trim().toLowerCase(), co = $('#dm-crossonly').checked;
      const inSize = (r) => !z || r.seg === z;
      const all = M.rows.filter((r) => r.above === L && inSize(r));
      const rows = all.filter((r) => (!s || r.industry === s) && (!co || r.crossed) && (!q || r.symbol.toLowerCase().includes(q) || String(r.name).toLowerCase().includes(q)));
      $('#dm-count').textContent = `${F.int(rows.length)} of ${F.int(all.length)}`;
      t.set(rows);
    };
    [sel, $('#dm-size'), $('#dm-crossonly')].forEach((e) => e.addEventListener('change', paint)); $('#dm-q').addEventListener('input', paint);
    paint();
    const ms = M.missing || [];
    $('#dm-missing').textContent = ms.length ? `Not included (${ms.length}): ` + ms.map((m) => `${m.symbol} (${m.reason})`).join(', ') + '.' : '';
  }

  // ---------------------------------------------------------------- Results calendar
  const SIZE = { Large: 'Large', Mid: 'Mid', Small: 'Small', Other: 'Other' };
  const sizeBadge = (v) => (v ? el('span', 'badge sz-' + v.toLowerCase(), SIZE[v] || v) : el('span', 'note', '—'));
  const extLink = (href, text) => { if (!href) return el('span', 'note', '—'); const a = el('a', 'ext', text || 'Open'); a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; return a; };
  const dayLong = (s) => { const d = parseDay(s); return d ? d3.utcFormat('%a, %-d %b %Y')(d) : s; };
  function renderResults() {
    const R = D.calendar;
    if (!R) { errMsg($('#rc-days'), 'The results calendar is not available right now.'); return; }
    const today = R.asof, add = (n) => d3.utcFormat('%Y-%m-%d')(d3.utcDay.offset(parseDay(today), n));
    const up = R.upcoming || [], dec = R.declared || [];
    const when = (r) => r.date || r.call;
    const in7 = up.filter((r) => when(r) <= add(7)).length, in30 = up.filter((r) => when(r) <= add(30)).length;
    const qs = [...new Set(dec.map((r) => r.q))].sort((a, b) => (b.slice(4) + b[1]).localeCompare(a.slice(4) + a[1]));
    const curQ = qs[0];
    kpis($('#rc-kpis'), [
      { k: 'Results meetings, next 7 days', v: F.int(in7), s: `by ${F.dayShort(add(7))}` },
      { k: 'Results meetings, next 30 days', v: F.int(in30), s: `by ${F.dayShort(add(30))}` },
      { k: 'Declared in the last 7 days', v: F.int(dec.filter((r) => r.date >= add(-7)).length), s: 'Nifty 500 companies' },
      { k: curQ ? `${curQ} results declared` : 'Results declared', v: curQ ? F.int(dec.filter((r) => r.q === curQ).length) : '—', s: `of ${F.int(R.universe)} · seen since ${F.dayShort(R.tracking_since)}` },
    ]);
    const paintUp = () => {
      const z = $('#rc-size').value, q = $('#rc-q').value.trim().toLowerCase();
      const rows = up.filter((r) => (!z || r.seg === z) && (!q || r.s.toLowerCase().includes(q) || r.n.toLowerCase().includes(q)));
      $('#rc-up-count').textContent = `${F.int(rows.length)} of ${F.int(up.length)}`;
      const box = $('#rc-days');
      if (!rows.length) {
        box.replaceChildren(el('p', 'empty', up.length ? 'No companies match these filters.' : 'No upcoming result dates have been announced yet. Companies usually give 1–3 weeks’ notice, so the next season’s dates appear from late in the quarter’s last month.'));
        return;
      }
      const byDay = d3.groups(rows, when);
      box.replaceChildren(...byDay.map(([d, rs]) => {
        const g = el('div', 'day');
        const hd = el('div', 'day-head'); hd.append(el('h3', null, dayLong(d)), el('span', 'note', `${rs.length} ${rs.length === 1 ? 'company' : 'companies'}`));
        const ul = el('ul', 'evlist');
        rs.forEach((r) => {
          const li = el('li');
          const who = el('div', 'who'); who.append(el('strong', null, r.s), el('span', 'nm', r.n));
          const meta = el('div', 'meta');
          meta.append(sizeBadge(r.seg), el('span', 'note', r.sec), el('span', 'q', r.q));
          if (r.date && r.call) meta.append(el('span', 'call', `Call ${F.dayShort(r.call)}`));
          if (!r.date) meta.append(el('span', 'call', 'Earnings call'));
          meta.append(extLink(r.link, 'Notice'));
          li.append(who, meta); if (r.text) li.title = r.text;
          ul.append(li);
        });
        g.append(hd, ul); return g;
      }));
    };
    $('#rc-up-note').textContent = `${F.int(up.length)} ${up.length === 1 ? 'company has' : 'companies have'} announced a date · checked ${F.day(R.asof)}`;
    ['rc-size'].forEach((id) => $('#' + id).addEventListener('change', paintUp)); $('#rc-q').addEventListener('input', paintUp);
    paintUp();
    const dq = $('#rc-dq'); dq.replaceChildren(...[['', 'All quarters'], ...qs.map((q) => [q, q])].map(([v, t]) => { const o = el('option', null, t); o.value = v; return o; }));
    if (curQ) dq.value = curQ;
    const t = makeTable($('#rc-decl'), [
      { key: 'date', label: 'Declared', fmt: (v) => F.day(v) },
      { key: 's', label: 'Symbol' },
      { key: 'n', label: 'Company', wrap: true },
      { key: 'seg', label: 'Size', fmt: (v) => sizeBadge(v) },
      { key: 'sec', label: 'Sector', wrap: true },
      { key: 'q', label: 'Quarter' },
      { key: 'link', label: 'Filing', sort: false, fmt: (v) => extLink(v, 'Results') },
    ], { sort: { key: 'date', dir: -1 }, empty: 'No results declared since tracking began.' });
    const paintDec = () => { const rows = dec.filter((r) => !dq.value || r.q === dq.value); $('#rc-decl-count').textContent = `${F.int(rows.length)} companies`; t.set(rows); };
    dq.addEventListener('change', paintDec); paintDec();
    $('#rc-decl-note').textContent = 'From the results filings each company sent to the exchange';
    $('#rc-foot').textContent = `Dates come from each company’s board-meeting and earnings-call notices to BSE/NSE as listed on Screener.in, read automatically every evening; ${F.int(R.checked)} of ${F.int(R.universe)} companies were checked in the last 3 days. Companies sometimes reschedule, so confirm with the filing (“Notice” link) before relying on a date. Tracking began on ${F.day(R.tracking_since)}, so earlier seasons are incomplete.`;
  }

  // ---------------------------------------------------------------- Concalls
  let ccDone = false;
  async function renderConcalls() {
    if (ccDone) return; ccDone = true;
    let C;   // small index; a quarter's transcripts and a company's calls load when picked
    try { C = await getJSON('cc_index', D.meta && D.meta.generated); } catch (e) { errMsg($('#cc-company'), 'Concall data could not be loaded.'); return; }
    const v = D.meta && D.meta.generated;
    const url = (t) => (!t ? null : /^https?:/.test(t) ? t : C.bse + t);
    // management interviews (YouTube, refreshed every 15 minutes): symbol -> newest-first list
    const ivP = getJSON('interviews', Math.floor(Date.now() / 9e5)).catch(() => null).then((J) => {
      const by = new Map(); if (!J) return { by, J: { items: [], channels: {} } };
      J.items.forEach(([s, t, vid, ch, title]) => { if (!by.has(s)) by.set(s, []); by.get(s).push({ s, t: new Date(t), vid, ch: J.channels[ch] || ch, title }); });
      return { by, J };
    });
    const ytUrl = (vid) => 'https://www.youtube.com/watch?v=' + vid;
    const ivDay = (d) => d3.timeFormat('%-d %b %Y')(d);
    const ivLink = (r, short) => { const a = extLink(ytUrl(r.vid), short ? `${d3.timeFormat('%-d %b')(r.t)} · ${r.ch}` : r.title); a.title = r.title; return a; };
    const comps = C.companies.map(([s, n, sec, seg, refreshed, nt]) => ({ s, n, sec, seg, refreshed, nt }));
    const bySym = new Map(comps.map((c) => [c.s, c]));
    const parseM = (date) => (date ? d3.utcParse('%b %Y')(date) : null);
    kpis($('#cc-kpis'), [
      { k: 'Companies covered', v: F.int(comps.length), s: 'listed companies with at least one call listed' },
      { k: 'Transcripts linked', v: F.int(C.transcripts), s: `${F.int(C.calls)} calls listed in all` },
      (() => { const f = C.years.find(([, n]) => n >= 50); return { k: 'Coverage starts', v: f ? f[0] : '—', s: 'first financial year with 50+ transcripts' }; })(),
      { k: 'Latest quarter', v: (C.quarters[0] || ['—'])[0], s: `refreshed up to ${F.dayShort(C.refreshed)}` },
    ]);
    chart($('#cc-years'), (node, w) => groupBars(node, w, {
      height: 220, label: 'Number of earnings-call transcripts by financial year, all listed companies', cats: C.years.map(([fy, n]) => ({ fy, n })), catLabel: (d) => d.fy,
      groups: [{ key: 'n', label: 'Transcripts', color: 'var(--s1)' }], value: (d) => d.n, valFmt: F.int, tipTitle: (d) => d.fy,
    }));
    // company picker (calls come from a small per-letter file)
    const buckets = new Map();
    const callsOf = async (s) => { const b = s[0].toUpperCase(); if (!buckets.has(b)) buckets.set(b, getJSON('cc/c-' + b, v)); return ((await buckets.get(b)) || {})[s] || []; };
    const dl = $('#cc-list'); dl.replaceChildren(...comps.map((c) => { const o = el('option'); o.value = `${c.s} — ${c.n}`; return o; }));
    const box = $('#cc-company');
    const showCo = async () => {
      const q = $('#cc-q').value.trim().toLowerCase(); if (!q) { box.replaceChildren(el('p', 'empty', 'Pick a company to see all its calls.')); return; }
      const sym = q.split(' — ')[0];
      const c = comps.find((x) => x.s.toLowerCase() === sym) || comps.find((x) => x.n.toLowerCase().includes(q) || x.s.toLowerCase().startsWith(q));
      if (!c) { box.replaceChildren(el('p', 'empty', 'No listed company with earnings calls matches.')); return; }
      box.replaceChildren(el('p', 'empty', 'Loading…'));
      let calls; try { calls = await callsOf(c.s); } catch (e) { errMsg(box, 'Could not load this company’s calls.'); return; }
      const head = el('div', 'co-head'); head.append(el('h3', null, `${c.n} (${c.s})`), sizeBadge(c.seg), el('span', 'note', `${c.sec} · ${c.nt} transcripts · list refreshed ${F.dayShort(c.refreshed)}`));
      const tb = el('table'); const wrap = el('div', 'tbl-wrap'); wrap.append(tb);
      makeTable(tb, [
        { key: 'date', label: 'Call', get: (r) => r.m, fmt: (x, r) => r.date || '—' },
        { key: 'q', label: 'Results for' },
        { key: 't', label: 'Transcript', sort: false, fmt: (x) => extLink(x, 'Transcript') },
        { key: 'rec', label: 'Recording', fmt: (x) => (x ? 'Yes' : '—') },
        { key: 'ppt', label: 'Presentation', fmt: (x) => (x ? 'Yes' : '—') },
      ], { sort: { key: 'date', dir: -1 }, empty: 'No calls listed.' }).set(calls.map(([date, q2, t, rec, ppt]) => ({ date, q: q2, t: url(t), rec, ppt, m: parseM(date) })));
      const ivs = (await ivP).by.get(c.s) || [];
      const ivBox = el('div'); ivBox.append(el('h4', 'iv-h', ivs.length ? `Management interviews (${ivs.length})` : 'Management interviews'));
      if (!ivs.length) ivBox.append(el('p', 'empty', 'No TV interview with this company’s management found in the last 12 months.'));
      else {
        const it = el('table'); const iw = el('div', 'tbl-wrap'); iw.append(it);
        makeTable(it, [
          { key: 't', label: 'Date', fmt: (x) => ivDay(x) },
          { key: 'ch', label: 'Channel' },
          { key: 'title', label: 'Interview', sort: false, wrap: true, fmt: (x, r) => ivLink(r) },
        ], { sort: { key: 't', dir: -1 } }).set(ivs.slice(0, 5));
        ivBox.append(iw);
      }
      box.replaceChildren(head, ivBox, el('h4', 'iv-h', 'Earnings calls'), wrap);
    };
    $('#cc-q').addEventListener('change', showCo); $('#cc-q').addEventListener('input', () => { if ($('#cc-q').value.includes(' — ')) showCo(); });
    showCo();
    $('#cc-note').textContent = `${F.int(comps.length)} companies`;
    // latest transcripts (one small file per quarter)
    const qsel = $('#cc-qtr'); qsel.replaceChildren(...C.quarters.map(([q]) => { const o = el('option', null, q); o.value = q; return o; }));
    const lt = makeTable($('#cc-latest'), [
      { key: 'date', label: 'Call', get: (r) => r.m, fmt: (x, r) => r.date || '—' },
      { key: 's', label: 'Symbol' },
      { key: 'n', label: 'Company', wrap: true },
      { key: 'seg', label: 'Size', fmt: (x) => sizeBadge(x) },
      { key: 'sec', label: 'Sector', wrap: true },
      { key: 't', label: 'Transcript', sort: false, fmt: (x) => extLink(x, 'Transcript') },
      { key: 'iv', label: 'Latest interview', get: (r) => (r.iv ? r.iv.t : null), fmt: (x, r) => (r.iv ? ivLink(r.iv, true) : el('span', 'note', '—')) },
    ], { sort: { key: 'date', dir: -1 }, empty: 'No transcripts for this quarter yet.' });
    const qfiles = new Map();
    const paintL = async () => {
      const q = qsel.value, z = $('#cc-size').value;
      if (!qfiles.has(q)) qfiles.set(q, getJSON('cc/q-' + q, v).then((rows) => rows.map(([s2, date, t]) => { const c = bySym.get(s2) || { n: s2 }; return { s: s2, n: c.n, seg: c.seg, sec: c.sec, date, t: url(t), m: parseM(date) }; })));
      let rows; try { rows = await qfiles.get(q); } catch (e) { rows = []; }
      const { by } = await ivP;
      if (qsel.value !== q) return;
      const since = Date.now() - 30 * 864e5, only30 = $('#cc-iv30').checked;
      rows = rows.map((r) => ({ ...r, iv: (by.get(r.s) || [])[0] || null }))
        .filter((r) => (!z || r.seg === z) && (!only30 || (r.iv && +r.iv.t >= since)));
      $('#cc-count').textContent = `${F.int(rows.length)} transcripts`; lt.set(rows);
    };
    qsel.addEventListener('change', paintL); $('#cc-size').addEventListener('change', paintL); $('#cc-iv30').addEventListener('change', paintL); paintL();
    // latest interviews across the universe
    const ivt = makeTable($('#iv-list'), [
      { key: 't', label: 'Date', fmt: (x) => ivDay(x) },
      { key: 's', label: 'Symbol' },
      { key: 'n', label: 'Company', wrap: true },
      { key: 'seg', label: 'Size', fmt: (x) => sizeBadge(x) },
      { key: 'ch', label: 'Channel' },
      { key: 'title', label: 'Interview', sort: false, wrap: true, fmt: (x, r) => ivLink(r) },
    ], { sort: { key: 't', dir: -1 }, empty: 'No interviews found for this period yet.' });
    const paintI = async () => {
      const { J } = await ivP;
      const z = $('#iv-size').value, since = Date.now() - +$('#iv-days').value * 864e5;
      const rows = J.items.map(([s, t, vid, ch, title]) => { const c = bySym.get(s) || { n: s }; return { s, n: c.n, seg: c.seg, t: new Date(t), vid, ch: J.channels[ch] || ch, title }; })
        .filter((r) => +r.t >= since && (!z || r.seg === z));
      ivt.set(rows.slice(0, 500));
      $('#iv-count').textContent = `${F.int(rows.length)} interviews · ${F.int(new Set(rows.map((r) => r.s)).size)} companies`;
      $('#iv-note').textContent = J.asof ? `checked ${istFmt(new Date(J.asof), { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })} IST${J.src === 'rss' ? ' · collecting from 8 Dec 2026' : ''}` : '';
    };
    $('#iv-size').addEventListener('change', paintI); $('#iv-days').addEventListener('change', paintI); paintI();
  }


  // ---------------------------------------------------------------- Guidance changes
  const GV = { up: 'Upgrade', down: 'Downgrade', held: 'Status quo', mixed: 'Mixed', new: 'New guidance' };
  const qSort = (a, b) => (a.slice(4) + a[1]).localeCompare(b.slice(4) + b[1]);
  let gdDone = false;
  async function renderGuidance() {
    if (gdDone) return; gdDone = true;
    let G;   // small index with per-quarter counts; each quarter's calls load when picked
    try { G = await getJSON('gd_index', D.meta && D.meta.generated); } catch (e) { errMsg($('#gd-list'), 'Guidance data could not be loaded.'); return; }
    const quarters = Object.keys(G.quarters).sort(qSort);
    const recent = quarters.slice(-14);
    const total = (q) => (G.quarters[q] || {}).total || 0;
    const cnt = (q, v) => (G.quarters[q] || {})[v] || 0;
    const qcache = new Map();
    const loadQ = (q) => { if (!qcache.has(q)) qcache.set(q, getJSON('gd/' + q, D.meta && D.meta.generated).catch(() => [])); return qcache.get(q); };
    const latest = [...quarters].reverse().find((q) => total(q) >= 20) || quarters[quarters.length - 1];
    const fyTxt = (fy) => 'FY' + String(fy).slice(2);
    const val = (it, v) => {
      if (v == null) return '';
      const n = Math.abs(v) >= 100 ? F.int(v) : String(+v.toFixed(2));
      if (it.m === 'revenue_abs' || it.m === 'pat_abs') return it.cur === 'USD' ? `$${n} mn` : `₹${n} cr`;
      return n + (G.units[it.m] === 'bps' ? ' bps' : '%');
    };
    const rng = (it, lo, hi) => {
      if (lo != null && hi == null) return val(it, lo) + '+';
      if (lo == null) return 'up to ' + val(it, hi);
      if (lo === hi) return val(it, lo);
      const u = val(it, hi), unitless = u.replace(/^[₹$]/, '');
      return (it.m.endsWith('_abs') ? val(it, lo) + '–' + unitless : String(+lo.toFixed(2)) + '–' + u);
    };
    const label = (it) => {
      let t = it.m === 'ebitda_margin' && it.ebit ? 'EBIT margin' : G.labels[it.m] || it.m;
      t += it.m === 'revenue_cagr' && it.sfy ? ` ${fyTxt(it.sfy)}–${String(it.fy).slice(2)}` : ' ' + fyTxt(it.fy);
      if (it.basis === 'cc') t += ' (constant currency)'; else if (it.basis === 'organic') t += ' (organic)';
      return t;
    };
    // KPIs for the latest full quarter
    const tot = total(latest), read = (G.checked || {})[latest];
    kpis($('#gd-kpis'), [
      { k: `Upgrades, ${latest}`, v: F.int(cnt(latest, 'up')), cls: 'up', s: 'raised guidance on at least one number' },
      { k: `Downgrades, ${latest}`, v: F.int(cnt(latest, 'down')), cls: 'down', s: 'cut guidance on at least one number' },
      { k: `Status quo, ${latest}`, v: F.int(cnt(latest, 'held')), s: `kept guidance unchanged · ${F.int(cnt(latest, 'mixed'))} mixed` },
      { k: 'Calls with number guidance', v: F.int(tot), s: read ? `of ${F.int(read)} ${latest} transcripts read · ${F.int(cnt(latest, 'new'))} first-time` : '' },
    ]);
    // trend
    const groups = [{ key: 'up', label: 'Upgrades', color: 'var(--up)' }, { key: 'down', label: 'Downgrades', color: 'var(--down)' }, { key: 'held', label: 'Status quo', color: 'var(--faint)' }];
    $('#gd-legend').replaceChildren(...groups.map((g) => { const s = el('span'); const i = el('i'); i.style.background = g.color; s.append(i, g.label); return s; }));
    chart($('#gd-trend'), (node, w) => groupBars(node, w, {
      height: 240, label: 'Number of calls with guidance upgrades, downgrades and status quo, by quarter, all listed companies', cats: recent, catLabel: (q) => q.replace('FY', ' FY'),
      groups, value: (q, g) => cnt(q, g.key), valFmt: F.int, tipTitle: (q) => `${q} · ${F.int(total(q))} calls with guidance`,
    }));
    // list
    const qsel = $('#gd-q');
    qsel.replaceChildren(...[...quarters].reverse().map((q) => { const o = el('option', null, `${q} (${F.int(total(q))})`); o.value = q; return o; }));
    qsel.value = latest;
    const order = { down: 0, up: 1, mixed: 2, held: 3, new: 4 }, sz = { Large: 0, Mid: 1, Small: 2, Other: 3 };
    const verdict = seg('gd-v', () => paint());
    const line = (it) => {
      const li = el('li', 'gd-line');
      const lab = el('span', 'gd-m', label(it));
      const now = el('span', 'gd-now ' + (it.move === 'up' ? 'up' : it.move === 'down' ? 'down' : ''), rng(it, it.lo, it.hi));
      const tag = el('span', 'gd-tag mv-' + it.move, it.move === 'held' ? 'Unchanged' : it.move === 'new' ? 'New' : it.move === 'up' ? '▲ Raised' : '▼ Cut');
      li.append(lab);
      if (it.prev) li.append(el('span', 'gd-prev', `${rng(it, it.prev[0], it.prev[1])} (${it.prev[2]})`), el('span', 'gd-arrow', '→'));
      li.append(now, tag);
      if (it.check) li.append(el('span', 'gd-check', 'big change: check quote'));
      if (it.quote) {
        const d = el('details', 'gd-quote'); d.append(el('summary', null, 'What management said'));
        d.append(el('blockquote', null, `“${it.quote}”`));
        if (it.prev && it.prev[3]) d.append(el('p', 'note', `Earlier (${it.prev[2]}): “${it.prev[3]}”`));
        li.append(d);
      }
      return li;
    };
    const paint = async () => {
      const q = qsel.value, z = $('#gd-size').value, v = verdict(), s = $('#gd-s').value.trim().toLowerCase();
      const all = await loadQ(q);
      if (qsel.value !== q) return;
      const rows = all.filter((k) => (!z || k.seg === z) && (!v || k.verdict === v) && (!s || k.s.toLowerCase().includes(s) || k.n.toLowerCase().includes(s)))
        .sort((a, b) => order[a.verdict] - order[b.verdict] || (sz[a.seg] ?? 3) - (sz[b.seg] ?? 3) || a.s.localeCompare(b.s));
      $('#gd-count').textContent = `${F.int(rows.length)} of ${F.int(all.length)} companies`;
      $('#gd-list-title').textContent = `Guidance changes, ${q}`;
      const r = (G.checked || {})[q];
      $('#gd-list-note').textContent = `${F.int(cnt(q, 'up'))} up · ${F.int(cnt(q, 'down'))} down · ${F.int(cnt(q, 'held'))} unchanged · ${F.int(cnt(q, 'mixed'))} mixed · ${F.int(cnt(q, 'new'))} new` + (r ? ` · ${F.int(r)} transcripts read` : '');
      const ul = $('#gd-list');
      if (!rows.length) { ul.replaceChildren(el('li', 'empty', 'No companies match these filters.')); return; }
      ul.replaceChildren(...rows.map((k) => {
        const li = el('li', 'gd-co');
        const head = el('div', 'gd-head');
        const who = el('div', 'who'); who.append(el('strong', null, k.s), el('span', 'nm', k.n));
        const meta = el('div', 'meta'); meta.append(sizeBadge(k.seg), el('span', 'note', k.sec), el('span', 'gd-verdict v-' + k.verdict, GV[k.verdict]), el('span', 'note', k.date || ''), extLink(k.url, 'Transcript'));
        head.append(who, meta);
        const items = el('ul', 'gd-items'); items.append(...k.items.map(line));
        li.append(head, items); return li;
      }));
    };
    [qsel, $('#gd-size')].forEach((x) => x.addEventListener('change', paint)); $('#gd-s').addEventListener('input', paint);
    paint();
    $('#gd-foot').textContent = `How this works: an AI model reads each earnings-call transcript and picks out numeric guidance management gives for the whole company (revenue growth, revenue, EBITDA margin, profit). Each number is compared with the last earlier call that guided the same thing for the same year: higher is an upgrade, lower is a downgrade, the same (within 0.25 points) is status quo; a first mention is “New”. A company is “Mixed” when it raised one number and cut another. Most companies don’t give numeric guidance, so they don’t appear. Extraction is automatic and can misread a sentence, so open “What management said” or the transcript before relying on a number. Updated ${F.day(G.asof)}.`;
  }


  // ---------------------------------------------------------------- Volatility skew
  const SK_M = {
    rr25: { name: 'Skew (25Δ put − 25Δ call)', unit: ' pts', bin: 0.25, title: 'Skew history: 25-delta put minus 25-delta call' },
    pskew: { name: 'Put skew (25Δ put − ATM)', unit: ' pts', bin: 0.25, title: 'Put skew history: 25-delta put minus at-the-money' },
    atm: { name: 'ATM implied vol', unit: '%', bin: 0.5, title: 'At-the-money implied volatility, 30 days' },
  };
  let skDone = false;
  async function renderSkew() {
    if (skDone) return; skDone = true;
    let K;
    try { K = await getJSON('skew', (D.meta && D.meta.generated) || Date.now()); } catch (e) { errMsg($('#sk-chart'), 'Skew data could not be loaded.'); return; }
    const X = K.date.map(parseDay), n = X.length;
    const S = { rr25: K.rr25, atm: K.atm, pskew: K.put25.map((p, i) => (ok(p) && ok(K.atm[i]) ? +(p - K.atm[i]).toFixed(2) : null)) };
    const f2 = (v, u) => (ok(v) ? (v >= 0 || u === '%' ? '' : '−') + Math.abs(v).toFixed(2) + u : '—');
    const pctl = (arr, v) => { const a = arr.filter(ok); return a.length ? Math.round((100 * a.filter((x) => x < v).length) / a.length) : null; };
    const L = n - 1, yr = d3.utcYear.offset(X[L], -1), i1y = d3.bisectLeft(X.map(Number), +yr);
    kpis($('#sk-kpis'), [
      { k: `Skew, ${F.dayShort(K.date[L])}`, v: f2(K.rr25[L], ' pts'), cls: K.rr25[L] > d3.median(K.rr25.filter(ok)) ? 'down' : 'up', s: `higher than ${pctl(K.rr25, K.rr25[L])}% of days since ${K.date[0].slice(0, 4)}` },
      { k: 'ATM implied vol, 30 days', v: f2(K.atm[L], '%'), s: `1-year range ${d3.min(K.atm.slice(i1y).filter(ok)).toFixed(1)}–${d3.max(K.atm.slice(i1y).filter(ok)).toFixed(1)}%` },
      { k: '25-delta put vol', v: f2(K.put25[L], '%'), s: 'cost of downside protection' },
      { k: '25-delta call vol', v: f2(K.call25[L], '%'), s: 'cost of upside calls' },
    ]);
    const metric = seg('sk-metric', () => draw());
    let custom = null;      // {from, to} when the date inputs are used
    const range = seg('sk-range', () => { custom = null; draw(); });
    const freq = seg('sk-freq', () => draw());
    const fromI = $('#sk-from'), toI = $('#sk-to');
    fromI.min = toI.min = K.date[0]; fromI.max = toI.max = K.date[L];
    const onDate = () => {
      custom = { from: fromI.value || K.date[0], to: toI.value || K.date[L] };
      $$('#sk-range button').forEach((b) => b.setAttribute('aria-pressed', 'false'));
      draw();
    };
    fromI.addEventListener('change', onDate); toI.addEventListener('change', onDate);
    // mode = middle of the most common band; the same bands as the histogram, so the purple bar is the tallest
    const binW = (M, n) => M.bin * (n > 400 ? 2 : 1);
    const modeOf = (vals, bw) => {
      const c = d3.rollups(vals, (v) => v.length, (v) => Math.floor(v / bw)); if (!c.length) return null;
      const top = d3.greatest(c, (d) => d[1]); return (top[0] + 0.5) * bw;
    };
    function draw() {
      const mk = metric(), M = SK_M[mk], src = S[mk];
      let i0 = 0, i1 = L;
      if (custom) { i0 = d3.bisectLeft(K.date, custom.from); i1 = Math.max(i0, d3.bisectRight(K.date, custom.to) - 1); }
      else if (+range()) i0 = d3.bisectLeft(X.map(Number), +d3.utcMonth.offset(X[L], -range()));
      fromI.value = K.date[i0]; toI.value = K.date[i1];
      // aggregate to weekly / monthly averages if asked
      let xs = X.slice(i0, i1 + 1), ys = src.slice(i0, i1 + 1), fs = K.fut.slice(i0, i1 + 1);
      const fq = freq();
      if (fq !== 'd') {
        const key = fq === 'w' ? d3.utcMonday.floor : d3.utcMonth.floor;
        const g = d3.groups(xs.map((x, i) => i), (i) => +key(xs[i]));
        const avg = (arr, idx) => { const v = idx.map((i) => arr[i]).filter(ok); return v.length ? d3.mean(v) : null; };
        const nx = g.map(([k]) => new Date(k)); ys = g.map(([, idx]) => avg(ys, idx)); fs = g.map(([, idx]) => fs[idx[idx.length - 1]]); xs = nx;
      }
      const vals = ys.filter(ok), bw = binW(M, vals.length), mean = d3.mean(vals), med = d3.median(vals), mode = modeOf(vals, bw);
      const u = M.unit, fmt = (v) => f2(v, u);
      $('#sk-title').textContent = M.title;
      $('#sk-pctl').textContent = `${F.day(K.date[i0])} – ${F.day(K.date[i1])}`;
      $('#sk-legend').innerHTML = `<span><i style="background:var(--s1)"></i>${M.name}</span><span><i class="dash" style="border-color:var(--s2)"></i>Mean</span><span><i class="dash dot" style="border-color:var(--s6)"></i>Median</span><span><i class="dash" style="border-color:var(--s4)"></i>Mode</span>`;
      const per = { d: 'days', w: 'weeks', m: 'months' }[fq];
      $('#sk-stats').replaceChildren(
        el('span', 'stat-mean', `Mean ${fmt(mean)}`), ' · ', el('span', 'stat-med', `Median ${fmt(med)}`), ' · ', el('span', 'stat-mode', `Mode ${fmt(mode)}`), ok(mode) ? ` (${(mode - bw / 2).toFixed(2)}–${(mode + bw / 2).toFixed(2)} band)` : '',
        ` · range ${fmt(d3.min(vals))} to ${fmt(d3.max(vals))} · ${F.int(vals.length)} ${per}`);
      const xf = (K.date[i1].slice(0, 4) - K.date[i0].slice(0, 4)) < 2 ? d3.utcFormat('%-d %b %y') : d3.utcFormat('%b %Y');
      const order = [[mean, 'Mean', 'var(--s2)', '6 4'], [med, 'Median', 'var(--s6)', '2 3'], [mode, 'Mode', 'var(--s4)', '8 3 2 3']].filter((r) => ok(r[0])).sort((a, b) => b[0] - a[0]);
      chart($('#sk-chart'), (node, w) => lineChart(node, w, {
        height: 280, label: `${M.name} for Nifty 50 options with mean, median and mode for the period`, x: xs,
        series: [{ name: M.name, v: ys, color: 'var(--s1)', width: fq === 'd' ? 1.2 : 1.7 }],
        ref: mk === 'atm' ? null : 0, yFmt: (v) => v + (u === '%' ? '%' : ''), tipFmt: fmt, xFmt: xf,
        refs: order.map(([v, , c, dash]) => ({ v, label: '', color: c, dash })),
      }));
      chart($('#sk-nifty'), (node, w) => lineChart(node, w, {
        height: 150, label: 'Nifty near-month futures price, same period', x: xs, series: [{ name: 'Nifty futures', v: fs, color: 'var(--s2)', width: 1.3 }], yFmt: d3.format(',.0f'), xFmt: xf,
      }));
      // distribution
      const sv = vals.slice().sort(d3.ascending);
      const lo = Math.floor(d3.quantileSorted(sv, 0.005) / bw), hi = Math.floor(d3.quantileSorted(sv, 0.995) / bw);
      const m = d3.rollup(vals, (v) => v.length, (v) => Math.min(hi, Math.max(lo, Math.floor(v / bw))));
      const cats = vals.length ? d3.range(lo, hi + 1).map((b) => ({ b, n: m.get(b) || 0 })) : [];
      const modeB = ok(mode) ? Math.min(hi, Math.max(lo, Math.floor(mode / bw))) : null;
      const dg = bw < 1 ? (bw * 4 % 2 ? 2 : 1) : 0;
      $('#sk-dist-note').textContent = `${per[0].toUpperCase() + per.slice(1)} in each ${bw}-point band · purple bar holds the mode · rare extremes grouped into the end bars`;
      chart($('#sk-dist'), (node, w) => groupBars(node, w, {
        height: 220, label: `Distribution of ${M.name} over the period`, cats,
        catLabel: (d) => (d.b === lo && lo > Math.floor(sv[0] / bw) ? '≤' : d.b === hi && hi < Math.floor(sv[sv.length - 1] / bw) ? '≥' : '') + (d.b * bw).toFixed(dg),
        groups: [{ key: 'n', label: per, color: (v, c) => (c.b === modeB ? 'var(--s4)' : 'var(--s1)') }], value: (d) => d.n, valFmt: F.int,
        tipTitle: (d) => (d.b === hi && hi < Math.floor(sv[sv.length - 1] / bw) ? `${fmt(d.b * bw)} or more` : d.b === lo && lo > Math.floor(sv[0] / bw) ? `below ${fmt((d.b + 1) * bw)}` : `${fmt(d.b * bw)} to ${fmt((d.b + 1) * bw)}`),
      }));
      [$('#sk-chart'), $('#sk-nifty'), $('#sk-dist')].forEach(redraw);
    }
    draw();
    $('#sk-foot').textContent = `How it’s calculated: from NSE’s end-of-day F&O bhavcopy, the closing price of every out-of-the-money Nifty option that traded that day is turned into an implied volatility (Black-76, using the futures price of the same expiry as the forward and a 6.5% rate). The 25-delta put, 25-delta call and at-the-money volatilities are read off each monthly expiry’s curve and interpolated to a constant 30 days. Mode is the middle of the most common band (the purple bar): bands are ${SK_M.rr25.bin} points for skew and ${SK_M.atm.bin} points for implied vol, doubled when there are more than 400 data points. Data from ${F.day(K.date[0])}; NSE’s archive does not serve files before 2016 to automated downloads. Weekly and monthly views are averages.`;
  }

  // ---------------------------------------------------------------- Cash market volumes
  const CV_M = {
    turnover_cr: { name: 'Turnover', title: 'Turnover', unit: '₹ crore', fmt: (v) => '₹' + F.int(v) + ' cr', y: (v) => '₹' + F.int(v / 1000) + 'k cr', },
    volume: { name: 'Shares traded', title: 'Shares traded', unit: 'crore shares', fmt: (v) => F.plain(v, 1) + ' cr shares', y: (v) => F.int(v) + ' cr' },
    trades: { name: 'Trades', title: 'Number of trades', unit: 'lakh trades', fmt: (v) => F.plain(v, 1) + ' lakh', y: (v) => F.int(v) + ' L' },
    deliv_pct: { name: 'Delivery %', title: 'Delivery share of equity turnover', unit: '%', fmt: (v) => F.plain(v, 1) + '%', y: (v) => v + '%' },
  };
  let cvDone = false;
  async function renderCash() {
    if (cvDone) return; cvDone = true;
    let C;
    try { C = await getJSON('cash', D.meta && D.meta.generated); } catch (e) { errMsg($('#cv-chart'), 'Cash market data could not be loaded.'); return; }
    const X = C.date.map(parseDay), n = X.length, L = n - 1, XN = X.map(Number);
    const avgN = (arr, i, k) => { const v = arr.slice(Math.max(0, i - k + 1), i + 1).filter(ok); return v.length ? d3.mean(v) : null; };
    const T = C.turnover_cr, a20 = avgN(T, L - 1, 20);
    const ym = (i) => C.date[i].slice(0, 7);
    const thisM = ym(L), idxM = d3.range(n).filter((i) => ym(i) === thisM);
    const lastM = C.date.filter((d) => d.slice(0, 7) < thisM).pop();
    const idxP = lastM ? d3.range(n).filter((i) => ym(i) === lastM.slice(0, 7)) : [];
    const mAvg = (idx) => (idx.length ? d3.mean(idx.map((i) => T[i]).filter(ok)) : null);
    const i1y = d3.bisectLeft(XN, +d3.utcYear.offset(X[L], -1));
    const dl1y = d3.mean(C.deliv_pct.slice(i1y).filter(ok));
    const chg = (a, b) => (ok(a) && ok(b) && b ? (a / b - 1) * 100 : null);
    const c1 = chg(T[L], a20), c2 = chg(mAvg(idxM), mAvg(idxP));
    kpis($('#cv-kpis'), [
      { k: `Turnover, ${F.dayShort(C.date[L])}`, v: '₹' + F.int(T[L]) + ' cr', cls: signCls(c1), s: ok(c1) ? `${F.pct(c1)} vs 20-session average` : '' },
      { k: `Average a day, ${d3.utcFormat('%b %Y')(X[L])}`, v: '₹' + F.int(mAvg(idxM)) + ' cr', cls: signCls(c2), s: (ok(c2) ? `${F.pct(c2)} vs ${d3.utcFormat('%b')(parseDay(lastM))} · ` : '') + `${idxM.length} sessions` },
      { k: 'Delivery share', v: ok(C.deliv_pct[L]) ? F.plain(C.deliv_pct[L], 1) + '%' : '—', s: ok(dl1y) ? `1-year average ${F.plain(dl1y, 1)}%` : '' },
      { k: 'Trades', v: F.plain(C.trades[L], 1) + ' lakh', s: `${F.plain(C.volume[L], 0)} crore shares` },
    ]);
    const metric = seg('cv-metric', () => draw()), range = seg('cv-range', () => draw()), freq = seg('cv-freq', () => draw());
    function draw() {
      const mk = metric(), M = CV_M[mk], src = C[mk], fq = freq();
      const i0 = +range() ? d3.bisectLeft(XN, +d3.utcMonth.offset(X[L], -range())) : 0;
      let xs = X.slice(i0), ys = src.slice(i0), ma = null;
      if (fq === 'd') ma = ys.map((v, i) => avgN(src, i0 + i, 50));
      else {
        const key = fq === 'w' ? d3.utcMonday.floor : d3.utcMonth.floor;
        const g = d3.groups(d3.range(xs.length), (i) => +key(xs[i]));
        const yy = g.map(([, idx]) => { const v = idx.map((i) => ys[i]).filter(ok); return v.length ? d3.mean(v) : null; });
        xs = g.map(([k]) => new Date(k)); ys = yy;
      }
      const vals = ys.filter(ok), per = { d: 'sessions', w: 'weeks', m: 'months' }[fq];
      const hiI = d3.maxIndex(ys), loI = d3.minIndex(ys);
      const lab = fq === 'd' ? d3.utcFormat('%-d %b %Y') : fq === 'w' ? (d) => 'week of ' + d3.utcFormat('%-d %b %Y')(d) : d3.utcFormat('%b %Y');
      $('#cv-title').textContent = M.title + (fq === 'd' ? ', daily' : fq === 'w' ? ', weekly average per session' : ', monthly average per session');
      $('#cv-period').textContent = `${F.day(C.date[i0])} – ${F.day(C.date[L])} · ${M.unit}`;
      $('#cv-legend').innerHTML = `<span><i style="background:var(--s1)"></i>${M.name}</span>` + (ma ? '<span><i class="dash" style="border-color:var(--s2)"></i>50-session average</span>' : '');
      $('#cv-stats').textContent = vals.length ? `Average ${M.fmt(d3.mean(vals))} · highest ${M.fmt(ys[hiI])} (${lab(xs[hiI])}) · lowest ${M.fmt(ys[loI])} (${lab(xs[loI])}) · ${F.int(vals.length)} ${per}` : '';
      const xf = (C.date[L].slice(0, 4) - C.date[i0].slice(0, 4)) < 2 ? d3.utcFormat('%-d %b %y') : d3.utcFormat('%b %Y');
      const series = [{ name: M.name, v: ys, color: 'var(--s1)', width: fq === 'd' && xs.length > 300 ? 1 : 1.6 }];
      if (ma) series.push({ name: '50-session average', v: ma, color: 'var(--s2)', width: 1.8 });
      chart($('#cv-chart'), (node, w) => lineChart(node, w, { height: 300, label: `${M.title} on NSE's cash market`, x: xs, series, yFmt: M.y, tipFmt: M.fmt, xFmt: xf }));
      redraw($('#cv-chart'));
    }
    draw();
    // years
    const yrs = d3.rollups(d3.range(n), (idx) => ({ avg: d3.mean(idx, (i) => T[i]), days: idx.length, dl: d3.mean(idx.map((i) => C.deliv_pct[i]).filter(ok)) }), (i) => C.date[i].slice(0, 4));
    chart($('#cv-years'), (node, w) => groupBars(node, w, {
      height: 240, label: 'Average daily NSE cash turnover by calendar year', cats: yrs.map(([y, v]) => ({ y, ...v })), catLabel: (d) => (d.y === C.date[L].slice(0, 4) ? d.y + '*' : d.y),
      groups: [{ key: 'avg', label: '₹ cr a day', color: 'var(--s1)' }], value: (d) => d.avg, valFmt: (v) => F.int(v / 1000) + 'k', showValues: true,
      tipTitle: (d) => `${d.y} · ${d.days} sessions · delivery ${ok(d.dl) ? F.plain(d.dl, 1) + '%' : '—'}`,
    }));
    // months
    const months = d3.rollups(d3.range(n), (idx) => ({ days: idx.length, total: d3.sum(idx, (i) => T[i]), avg: d3.mean(idx, (i) => T[i]), dl: d3.mean(idx.map((i) => C.deliv_pct[i]).filter(ok)) }), ym)
      .map(([m, v]) => ({ m, md: parseMonth(m), ...v }));
    months.forEach((r, i) => { r.chg = i ? chg(r.avg, months[i - 1].avg) : null; });
    $('#cv-mnote').textContent = `${months.length} months · click a heading to sort`;
    makeTable($('#cv-months'), [
      { key: 'm', label: 'Month', get: (r) => r.md, fmt: (v, r) => d3.utcFormat('%b %Y')(r.md) },
      { key: 'days', label: 'Sessions', num: true, fmt: F.int },
      { key: 'avg', label: 'Avg a day, ₹ cr', num: true, fmt: F.int },
      { key: 'chg', label: 'vs prev month', num: true, fmt: (v) => (ok(v) ? F.pct(v) : '—'), cls: signCls },
      { key: 'total', label: 'Month total, ₹ cr', num: true, fmt: F.int },
      { key: 'dl', label: 'Delivery', num: true, fmt: (v) => (ok(v) ? F.plain(v, 1) + '%' : '—') },
    ], { sort: { key: 'm', dir: -1 } }).set(months);
    $('#cv-foot').textContent = `How it’s calculated: NSE publishes an end-of-day “bhavcopy” for the cash segment listing every security that traded. Turnover, shares traded and trades are summed across all of them (shares, ETFs, bonds, gold bonds and others; equity shares are about 99% of turnover), block and bulk deals included. Delivery share = value of shares delivered (NSE’s delivery-position file: delivered quantity × average price) ÷ turnover of EQ-series shares; the rest was squared off intraday. Weekly and monthly views are averages per session; * marks the year so far. Data from ${F.day(C.date[0])}; NSE’s archive does not serve files before 2016 to automated downloads. Updated every evening after NSE publishes the files.`;
  }

  // ---------------------------------------------------------------- Deals
  function renderDeals() {
    const DL = D.deals;
    if (!DL || !DL.rows) { errMsg($('#dl-table'), 'Deals data is not available right now.'); return; }
    const rows = DL.rows.map((r, i) => ({ date: DL.date, ...r, id: i }));
    const total = d3.sum(rows, (r) => r.value_cr); const big = d3.greatest(rows, (r) => r.value_cr);
    kpis($('#dl-kpis'), [
      { k: `Total value, ${F.dayShort(DL.date)}`, v: '₹' + F.int(total) + ' cr', s: `${rows.length} trades` },
      { k: 'Block deals', v: F.int(rows.filter((r) => r.kind === 'block').length), s: '₹' + F.int(d3.sum(rows.filter((r) => r.kind === 'block'), (r) => r.value_cr)) + ' cr' },
      { k: 'Bulk deals', v: F.int(rows.filter((r) => r.kind === 'bulk').length), s: '₹' + F.int(d3.sum(rows.filter((r) => r.kind === 'bulk'), (r) => r.value_cr)) + ' cr' },
      { k: 'Largest single trade', v: big ? '₹' + F.int(big.value_cr) + ' cr' : '—', s: big ? `${big.symbol} · ${big.side}` : '' },
    ]);
    $('#dl-date').textContent = `Trades reported on ${F.day(DL.date)}`;
    const net = [...d3.rollup(rows, (v) => ({ buy: d3.sum(v.filter((r) => r.side === 'Buy'), (r) => r.value_cr), sell: d3.sum(v.filter((r) => r.side !== 'Buy'), (r) => r.value_cr), n: v.length, name: v[0].name }), (r) => r.symbol)]
      .map(([symbol, o]) => ({ symbol, ...o, net: o.buy - o.sell })).sort((a, b) => Math.abs(b.net) - Math.abs(a.net)).slice(0, 12);
    $('#dl-net-note').textContent = `Top 12 by size of net value, ${F.day(DL.date)}, ₹ crore`;
    const kind = seg('dl-kind', () => paint()), side = seg('dl-side', () => paint());
    const q = $('#dl-q');
    chart($('#dl-net'), (node, w) => divBars(node, w, net, {
      label: 'Net bulk and block deal value by stock', name: (d) => d.symbol, key: (d) => d.symbol, value: (d) => d.net,
      fmt: (v) => (v > 0 ? '+' : '−') + F.int(Math.abs(v)), selected: net.some((d) => d.symbol === q.value.trim().toUpperCase()) ? q.value.trim().toUpperCase() : null,
      tipTitle: (d) => d.name || d.symbol, tipRows: (d) => [['Bought', '₹' + F.inr(d.buy, 1) + ' cr'], ['Sold', '₹' + F.inr(d.sell, 1) + ' cr'], ['Net', '₹' + F.inr(d.net, 1) + ' cr'], ['Trades', String(d.n)]],
      onClick: (d) => { q.value = q.value.trim().toUpperCase() === d.symbol ? '' : d.symbol; paint(); },
    }));
    const t = makeTable($('#dl-table'), [
      { key: 'date', label: 'Date', fmt: (v) => (v ? F.dayShort(v) : '—') },
      { key: 'kind', label: 'Type', fmt: (v) => (v === 'block' ? 'Block' : 'Bulk') },
      { key: 'symbol', label: 'Symbol', fmt: (v) => { const b = el('button', 'linkish', v); b.type = 'button'; b.addEventListener('click', () => { q.value = q.value.trim().toUpperCase() === v ? '' : v; paint(); }); return b; } },
      { key: 'name', label: 'Company', wrap: true },
      { key: 'client', label: 'Client', wrap: true },
      { key: 'side', label: 'Side', fmt: (v) => el('span', v === 'Buy' ? 'up' : 'down', v) },
      { key: 'qty', label: 'Quantity', num: true, fmt: (v) => F.int(v) },
      { key: 'price', label: 'Price ₹', num: true, fmt: (v) => F.inr(v) },
      { key: 'value_cr', label: 'Value ₹ cr', num: true, fmt: (v) => F.inr(v) },
    ], { sort: { key: 'value_cr', dir: -1 }, empty: 'No trades match these filters.' });
    const paint = () => {
      const s = q.value.trim().toLowerCase(), k = kind(), sd = side();
      const f = rows.filter((r) => (!k || r.kind === k) && (!sd || r.side === sd) && (!s || [r.symbol, r.name, r.client].some((x) => String(x || '').toLowerCase().includes(s))));
      $('#dl-count').textContent = `${F.int(f.length)} trades · ₹${F.int(d3.sum(f, (r) => r.value_cr))} cr`;
      t.set(f); redraw($('#dl-net'));
    };
    q.addEventListener('input', paint); paint();
    const wk = DL.week || {};
    const wcols = () => [
      { key: 'dates', label: 'Date', get: (r) => (r.dates || []).slice().sort().pop() || '', fmt: (v, r) => (r && r.dates && r.dates.length ? r.dates.slice().sort().map((d) => F.dayShort(d)).join(', ') : (v ? F.dayShort(v) : '—')) },
      { key: 'name', label: 'Company', get: (r) => r.name || r.symbol, wrap: true },
      { key: 'client', label: 'Client', wrap: true },
      { key: 'side', label: 'Side', fmt: (v) => { const s = String(v || '').toLowerCase(); return el('span', s === 'buy' ? 'up' : 'down', s === 'buy' ? 'Buy' : 'Sell'); } },
      { key: 'value_cr', label: '₹ cr', num: true, fmt: (v) => F.inr(v, 1) },
    ];
    makeTable($('#dl-wk-block'), wcols(), { sort: { key: 'value_cr', dir: -1 }, limit: () => 15, empty: 'No block deals this week.' }).set((wk.block || {}).top || []);
    makeTable($('#dl-wk-bulk'), wcols(), { sort: { key: 'value_cr', dir: -1 }, limit: () => 15, empty: 'No bulk deals this week.' }).set((wk.bulk || {}).top || []);
  }

  // ---------------------------------------------------------------- F&O
  function renderFno() {
    const M = D.market || {}; const oi = M.fii_oi; const vix = M.vix || {};
    if (!oi || !['FII', 'DII', 'Client', 'Pro'].some((k) => oi[k] && oi[k].end)) { errMsg($('#fo-long'), 'Participant data for the latest session is not available yet (NSE publishes it in the evening).'); }
    else {
      const parts = ['FII', 'DII', 'Client', 'Pro'].filter((k) => oi[k] && oi[k].end);
      const label = { FII: 'FIIs', DII: 'DIIs', Client: 'Retail & clients', Pro: 'Proprietary' };
      const f = oi.FII || {};
      kpis($('#fo-kpis'), [
        { k: 'FII long share', v: f.end ? f.end.long_pct.toFixed(1) + '%' : '—', cls: f.end && f.end.long_pct < 50 ? 'down' : 'up', s: f.prev && f.end ? `${F.pct(f.end.long_pct - f.prev.long_pct)} pts vs ${F.dayShort(f.prev.date)}` : '' },
        { k: 'FII net index futures', v: f.end ? F.int(f.end.net) : '—', cls: signCls(f.end && f.end.net), s: 'contracts' },
        { k: 'Client long share', v: oi.Client && oi.Client.end ? oi.Client.end.long_pct.toFixed(1) + '%' : '—', s: oi.Client && oi.Client.prev ? `${oi.Client.prev.long_pct.toFixed(1)}% a week earlier` : '' },
        { k: 'India VIX', v: F.plain(vix.level, 2), s: ok(vix.change_1d_pct) ? `${F.pct(vix.change_1d_pct)} on the day` : '' },
      ]);
      $('#fo-dates').textContent = f.end ? `${F.dayShort(f.prev && f.prev.date)} vs ${F.day(f.end.date)}` : '';
      chart($('#fo-long'), (node, w) => groupBars(node, w, {
        height: 250, label: 'Long share of index futures by participant', cats: parts, catLabel: (k) => label[k],
        groups: [{ key: 'prev', label: 'Previous week', color: 'var(--faint)' }, { key: 'end', label: 'Latest', color: 'var(--s1)' }],
        value: (k, g) => (oi[k][g.key] ? oi[k][g.key].long_pct : null), yDomain: [0, 100], ref: 50, yFmt: (v) => v + '%', valFmt: (v) => F.plain(v, 1) + '%', showValues: true, tipTitle: (k) => label[k],
      }));
      makeTable($('#fo-table'), [
        { key: 'who', label: 'Participant' },
        { key: 'long', label: 'Long', num: true, fmt: F.int },
        { key: 'short', label: 'Short', num: true, fmt: F.int },
        { key: 'net', label: 'Net', num: true, fmt: (v) => signed(v, (x) => (x > 0 ? '+' : x < 0 ? '−' : '') + F.int(Math.abs(x))) },
        { key: 'chg', label: 'Net Δ wk', num: true, fmt: (v) => signed(v, (x) => (x > 0 ? '+' : x < 0 ? '−' : '') + F.int(Math.abs(x))) },
      ], { sort: null }).set(parts.map((k) => ({ who: label[k], long: oi[k].end.index_fut_long, short: oi[k].end.index_fut_short, net: oi[k].end.net, chg: oi[k].prev ? oi[k].end.net - oi[k].prev.net : null })));
    }
    const vz = $('#fo-vix'); vz.replaceChildren();
    if (vix.range && ok(vix.level)) {
      const r = vix.range, pos = (x) => Math.max(0, Math.min(100, ((x - r.min) / (r.max - r.min || 1)) * 100));
      const g = el('div', 'gauge');
      const top = el('div', 'gauge-top'); top.append(el('strong', '', `India VIX ${F.plain(vix.level, 2)}`), el('span', 'muted', `past year, ${F.day(r.window_from)} – ${F.day(r.window_to)}`));
      const tr = el('div', 'gauge-track'); const md = el('span', 'gauge-med'); md.style.left = pos(r.mean) + '%'; const cu = el('span', 'gauge-cur'); cu.style.left = pos(vix.level) + '%'; tr.append(md, cu);
      const sc = el('div', 'gauge-scale'); sc.append(el('span', '', `low ${F.plain(r.min, 1)}`), el('span', '', `average ${F.plain(r.mean, 1)}`), el('span', '', `high ${F.plain(r.max, 1)}`));
      const parts2 = [`Higher than on ${Math.round(r.percentile)}% of trading days in the past year.`];
      if (vix.vs_1w_ago) parts2.push(`${F.pct(vix.vs_1w_ago.change_pct)} vs a week ago (${F.plain(vix.vs_1w_ago.base_level, 2)}).`);
      if (vix.vs_1m_ago) parts2.push(`${F.pct(vix.vs_1m_ago.change_pct)} vs a month ago (${F.plain(vix.vs_1m_ago.base_level, 2)}).`);
      g.append(top, tr, sc, el('p', 'note', parts2.join(' ')));
      vz.append(g);
    } else vz.append(el('p', 'empty', 'VIX data is not available right now.'));
  }

  // ---------------------------------------------------------------- MCX
  const MCX_GROUPS = [{ key: 'bullion_turnover_cr', label: 'Bullion', color: 'var(--s2)' }, { key: 'energy_turnover_cr', label: 'Energy', color: 'var(--s1)' }, { key: 'base_metals_turnover_cr', label: 'Base metals', color: 'var(--s3)' }, { key: 'agri_turnover_cr', label: 'Agri', color: 'var(--s6)' }, { key: 'index_turnover_cr', label: 'Index', color: 'var(--s4)' }];
  const MCX_PRODUCTS = [{ key: 'futures_turnover_cr', label: 'Futures', color: 'var(--s1)' }, { key: 'options_notional_cr', label: 'Options notional', color: 'var(--s2)' }];
  function mcxSummary() {
    const rows = ((D.mcx || {}).monthly || []).filter((r) => r.complete);
    if (!rows.length) return null;
    const l = rows[rows.length - 1], p = rows[rows.length - 2];
    const [yy, mm] = l.month.split('-'); const ly = rows.find((r) => r.month === `${+yy - 1}-${mm}`);
    return { month: l.month, total: l.total_turnover_cr, mom: p ? (l.total_turnover_cr / p.total_turnover_cr - 1) * 100 : null, yoy: ly ? (l.total_turnover_cr / ly.total_turnover_cr - 1) * 100 : null, opt: l.options_notional_cr / l.total_turnover_cr * 100, bull: l.bullion_turnover_cr / l.total_turnover_cr * 100, days: l.trading_days };
  }
  function renderMcx() {
    const X = D.mcx;
    if (!X || !X.monthly || !X.monthly.length) { errMsg($('#mx-chart'), 'MCX data is not available right now.'); return; }
    const s = mcxSummary() || {};
    kpis($('#mx-kpis'), [
      { k: `Total turnover, ${F.month(s.month)}`, v: '₹' + F.lakh(s.total, 1) + ' L cr', s: `${s.days || '—'} trading days` },
      { k: 'vs previous month', v: F.pct(s.mom), cls: signCls(s.mom), s: 'total turnover' },
      { k: 'vs same month last year', v: F.pct(s.yoy), cls: signCls(s.yoy), s: 'total turnover' },
      { k: 'Options share', v: F.plain(s.opt, 1) + '%', s: 'of total turnover' },
      { k: 'Bullion share', v: F.plain(s.bull, 1) + '%', s: 'of total turnover' },
    ]);
    const rows = X.monthly.map((r) => { const o = { ...r }; [...MCX_GROUPS, ...MCX_PRODUCTS, { key: 'total_turnover_cr' }].forEach((k) => { o[k.key] = ok(r[k.key]) ? r[k.key] / 1e5 : 0; }); return o; });
    const view = seg('mx-view', () => { legend(); redraw($('#mx-chart')); }); const range = seg('mx-range', () => redraw($('#mx-chart')));
    const keys = () => (view() === 'group' ? MCX_GROUPS : MCX_PRODUCTS);
    const legend = () => { $('#mx-legend').replaceChildren(...keys().map((k) => { const sp = el('span'); const i = el('i'); i.style.background = k.color; sp.append(i, k.label); return sp; })); };
    legend();
    chart($('#mx-chart'), (node, w) => {
      const n = Number(range()); const r = n ? rows.slice(-(n + 1)) : rows;
      stackBars(node, w, {
        rows: r, keys: keys(), height: 320, label: 'Monthly MCX turnover in lakh crore', yFmt: d3.format(','),
        xLabel: (m) => d3.utcFormat(r.length > 14 ? "%b '%y" : '%b')(parseMonth(m.month)), faded: (m) => !m.complete,
        tipTitle: (m) => F.month(m.month) + (m.complete ? '' : ` (to date, ${m.trading_days} days)`),
        tipRows: (m) => [...keys().filter((k) => m[k.key] > 0).map((k) => [k.label, F.inr(m[k.key], 2)]), ['Total', F.inr(m.total_turnover_cr, 2)]],
      });
    });
    chart($('#mx-daily'), (node, w) => {
      const d = (X.daily || []).map((r) => ({ ...r, futures_turnover_cr: (r.futures_turnover_cr || 0) / 1e5, options_notional_cr: (r.options_notional_cr || 0) / 1e5 }));
      stackBars(node, w, {
        rows: d, keys: MCX_PRODUCTS, height: 240, label: 'Daily MCX turnover', yFmt: d3.format(',.1f'),
        xLabel: (r) => d3.utcFormat('%-d %b')(parseDay(r.date)), tipTitle: (r) => F.day(r.date),
        tipRows: (r) => [['Futures', F.inr(r.futures_turnover_cr, 2)], ['Options notional', F.inr(r.options_notional_cr, 2)], ['Contracts', F.int(r.total_contracts)]],
      });
    });
    makeTable($('#mx-table'), [
      { key: 'month', label: 'Month', fmt: (v, r) => F.month(v) + (r.complete ? '' : ' (to date)') },
      { key: 'trading_days', label: 'Days', num: true, fmt: F.int },
      { key: 'total_turnover_cr', label: 'Total', num: true, fmt: F.int },
      { key: 'futures_turnover_cr', label: 'Futures', num: true, fmt: F.int },
      { key: 'options_notional_cr', label: 'Options notional', num: true, fmt: F.int },
      { key: 'bullion_turnover_cr', label: 'Bullion', num: true, fmt: F.int },
      { key: 'energy_turnover_cr', label: 'Energy', num: true, fmt: F.int },
      { key: 'base_metals_turnover_cr', label: 'Base metals', num: true, fmt: F.int },
      { key: 'total_contracts', label: 'Contracts', num: true, fmt: F.int },
    ], { sort: { key: 'month', dir: -1 } }).set(X.monthly);
  }

  // ---------------------------------------------------------------- LIVE (intraday snapshot, refreshed every 5 minutes)
  const LIVE_URLS = [
    ['https://raw.githubusercontent.com/marketpulse-in/marketpulse-in.github.io/live/live.json', {}],
    [(window.MP_BASE || '') + 'data/live.json', {}],
  ];
  const IST_MS = 5.5 * 36e5;
  const istFmt = (iso, opts) => new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', ...opts });
  async function fetchLive() {
    let best = null;
    for (const [u, o] of LIVE_URLS) {
      try {
        const r = await fetch(u + (u.includes('?') ? '&' : '?') + 't=' + Date.now(), { cache: 'no-store', ...o });
        if (!r.ok) continue;
        const j = await r.json();
        if (j && j.indices && (!best || j.updated > best.updated)) best = j;
        if (best && Date.now() - new Date(best.updated) < 15 * 6e4) break;  // fresh enough, stop
      } catch (e) { /* try the next source */ }
    }
    return best;
  }
  let livePick = 'Nifty 50';
  let stPick = 'NIFTY', stExp = null, stRange = 'all';   // stRange: trading sessions shown on the straddle chart ('all' = whole expiry)
  try { stRange = localStorage.getItem('mp-st-range') || 'all'; } catch (e) { /* storage blocked */ }
  function liveIdx(L, n) { return (L.indices || []).find((i) => i.name === n); }
  function renderLive() {
    const L = D.live; if (!L) { errMsg($('#lv-status'), 'Live prices are not available right now.'); return; }
    const upd = istFmt(L.tick || L.updated, { hour: 'numeric', minute: '2-digit' });
    if (L.market_open) $('#fresh-text').textContent = `Live · ${upd} IST`;
    const sess = L.session ? F.day(L.session) : '';
    const pill = (open) => { const p = el('span', 'live-pill' + (open ? '' : ' closed')); p.append(el('span', 'dot'), open ? 'Market open' : 'Market closed'); return p; };
    $('#lv-status').replaceChildren(pill(L.market_open),
      el('span', '', L.market_open ? (L.tick ? `Prices as of ${istFmt(L.tick, { hour: 'numeric', minute: '2-digit', second: '2-digit' })} IST · refreshing every 30 seconds` : `Updated ${upd} IST · prices refresh every 30 seconds`) : `Last session ${sess}${L.last_trade ? ', last trade ' + istFmt(L.last_trade, { hour: 'numeric', minute: '2-digit' }) + ' IST' : ''} · checked ${istFmt(L.updated, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })} IST`));

    // overview strip
    const bar = $('#ov-live'); bar.hidden = false; bar.replaceChildren(pill(L.market_open));
    ['Nifty 50', 'Sensex', 'Nifty Bank', 'India VIX'].forEach((n) => {
      const q = liveIdx(L, n); if (!q) return;
      const it = el('span', 'lb-item'); it.append(el('b', '', n), el('span', 'num', F.inr(q.last)), signed(q.chg_pct, (v) => F.pct(v, 2))); bar.append(it);
    });
    bar.append(el('span', 'lb-go', (L.market_open ? `Live · ${upd} IST` : `Today · ${sess}`) + ' →'));

    // main intraday chart
    const paintMain = () => {
      const q = liveIdx(L, livePick) || {};
      $('#lv-title').textContent = `${livePick} ${L.market_open ? 'today' : 'on ' + sess}`;
      $('#lv-last').textContent = F.inr(q.last);
      const c = $('#lv-chg'); c.textContent = q.last && q.prev ? `${q.last - q.prev >= 0 ? '+' : '−'}${F.inr(Math.abs(q.last - q.prev))} (${F.pct(q.chg_pct, 2)})` : '—'; c.className = 'chg ' + signCls(q.chg_pct);
      $('#lv-range').textContent = ok(q.low) ? `Day range ${F.inr(q.low)} – ${F.inr(q.high)} · previous close ${F.inr(q.prev)}` : '';
      redraw($('#lv-chart'));
    };
    chart($('#lv-chart'), (node, w) => {
      const q = liveIdx(L, livePick) || {}; const S = q.series || [];
      if (!S.length) { node.replaceChildren(el('p', 'empty', 'No intraday prices yet for this session.')); return; }
      const xs = S.map((p) => new Date(p[0] * 1000 + IST_MS));
      const day = new Date(Math.floor(+xs[0] / 864e5) * 864e5);
      const xEnd = new Date(+day + (15.5 * 36e5)); const xStart = new Date(+day + 9.25 * 36e5);
      const color = (q.chg_pct || 0) >= 0 ? 'var(--up)' : 'var(--down)';
      lineChart(node, w, {
        height: 260, label: `${livePick} intraday, 5-minute prices`, x: [xStart, ...xs, xEnd], ref: q.prev,
        series: [{ name: livePick, color, width: 2.2, v: [null, ...S.map((p) => p[1]), null] }],
        refInDomain: true, yFmt: d3.format(',.0f'), xFmt: d3.utcFormat('%H:%M'), tipX: (d) => d3.utcFormat('%H:%M IST')(d), tipFmt: (v) => F.inr(v),
      });
    });
    if (!$('#lv-pick').dataset.bound) { $('#lv-pick').dataset.bound = '1'; seg('lv-pick', (v) => { livePick = v; paintMain(); }); }
    paintMain();

    // ATM straddles (Angel One): every expiry up to the current monthly, per index
    const SX = L.straddles || (L.straddle ? { NIFTY: L.straddle } : {});
    const exList = (I) => (I.expiries || (I.expiry ? [I] : []));   // older single-expiry format
    $('#lv-st-card').hidden = !Object.keys(SX).length;
    $$('#lv-st-pick button').forEach((b) => { b.hidden = !SX[b.dataset.v]; });
    const exLbl = (x) => `${d3.utcFormat('%-d %b')(new Date(x.expiry + 'T00:00:00Z'))}${x.monthly ? ' (M)' : ''}`;
    const paintStraddle = () => {
      const I = SX[stPick] || SX.NIFTY || Object.values(SX)[0]; if (!I) return;
      const E = exList(I); if (!E.length) return;
      const nm = I.label || 'Nifty';
      if (!E.some((x) => x.expiry === stExp)) stExp = E[0].expiry;
      const X = E.find((x) => x.expiry === stExp);
      const spot = X.spot ?? I.spot; const upd = I.updated || X.updated;
      const mcx = I.exchange === 'MCX'; const ofWhat = mcx ? `${X.underlying || nm + ' future'}` : nm;
      const [o0, c0] = (I.hours || ['09:15', '15:30']).map((h) => { const [a, b] = h.split(':').map(Number); return a * 60 + b; }); const SL = c0 - o0;
      // expiry picker
      const ep = $('#lv-st-exp');
      ep.replaceChildren(...E.map((x) => { const b = el('button', '', exLbl(x)); b.type = 'button'; b.dataset.v = x.expiry; b.setAttribute('aria-pressed', x.expiry === stExp ? 'true' : 'false');
        b.title = x.monthly ? 'Monthly expiry' : 'Weekly expiry'; b.addEventListener('click', () => { stExp = x.expiry; paintStraddle(); }); return b; }));
      $('#lv-st-title').textContent = `${nm} ATM straddle`;
      $('#lv-st-val').textContent = '₹' + F.inr(X.value);
      const c2 = $('#lv-st-chg'); const dX = ok(X.prev_close) ? X.value - X.prev_close : null;
      c2.textContent = dX == null ? '' : `${dX >= 0 ? '+' : '−'}${F.inr(Math.abs(dX))} (${F.pct(dX / X.prev_close * 100, 1)})`;
      c2.className = 'chg ' + signCls(dX);
      $('#lv-st-legs').textContent = `vs previous close ₹${ok(X.prev_close) ? F.inr(X.prev_close) : '—'} · ${F.inr(X.strike, 0)} CE ₹${F.inr(X.ce)} + PE ₹${F.inr(X.pe)} · ${X.pct_spot.toFixed(2)}% of ${ofWhat} ${F.inr(spot)}`;
      $('#lv-st-note').textContent = `Expiry ${F.day(X.expiry)}${X.monthly ? ' (monthly)' : ''} · ${X.dte === 0 ? 'expiry day' : X.dte + (X.dte === 1 ? ' day' : ' days') + ' left'} · ${(X.stale || I.stale) ? 'last good ' : ''}${istFmt(upd, { hour: 'numeric', minute: '2-digit' })} IST`;
      // every expiry side by side
      makeTable($('#lv-st-tbl'), [
        { key: 'expiry', label: 'Expiry', sort: false, fmt: (v, r) => `${F.day(v)}${r.monthly ? ' · monthly' : ''}` },
        { key: 'dte', label: 'Days left', num: true, sort: false },
        { key: 'strike', label: 'ATM strike', num: true, sort: false, fmt: (v) => F.inr(v, 0) },
        { key: 'ce', label: 'CE', num: true, sort: false, fmt: (v) => F.inr(v) },
        { key: 'pe', label: 'PE', num: true, sort: false, fmt: (v) => F.inr(v) },
        { key: 'value', label: 'Straddle', num: true, sort: false, fmt: (v) => '₹' + F.inr(v) },
        { key: 'pct_spot', label: mcx ? '% of future' : `% of ${nm}`, num: true, sort: false, fmt: (v) => (ok(v) ? v.toFixed(2) + '%' : '—') },
        { key: 'chg', label: 'vs prev close', num: true, sort: false, get: (r) => (ok(r.prev_close) ? (r.value / r.prev_close - 1) * 100 : null), fmt: (v) => (ok(v) ? signed(v, (x) => F.pct(x, 1)) : '—') },
      ]).set(E);
      $$('#lv-st-tbl tbody tr').forEach((tr, k) => { tr.style.cursor = 'pointer'; if (E[k].expiry === stExp) tr.style.fontWeight = '600';
        tr.addEventListener('click', () => { stExp = E[k].expiry; paintStraddle(); }); });
      chart($('#lv-st-chart'), (node, w) => {
        let S = X.series || ((D.liveSeries || {})[stPick] || {})[X.expiry] || [];
        if (!S.length) { node.replaceChildren(el('p', 'empty', 'No straddle prices yet for this expiry.')); return; }
        // trading-time axis: each session (NSE 09:15-15:30, MCX 09:00-23:55) laid end to end, nights and weekends squeezed out
        const ist = (t) => new Date(t * 1000 + IST_MS);
        const dkey = (d) => d.toISOString().slice(0, 10);
        let days = [...new Set(S.map((p) => dkey(ist(p[0]))))];
        const zoom = stRange !== 'all';
        if (zoom) {   // last N trading sessions that have prices
          days = days.slice(-Math.max(1, +stRange));
          S = S.filter((p) => days.includes(dkey(ist(p[0]))));
        } else {
          for (let d = new Date(days[days.length - 1] + 'T00:00:00Z'); dkey(d) < X.expiry;) {   // weekdays still to go until expiry
            d = new Date(+d + 864e5); if (d.getUTCDay() % 6) days.push(dkey(d));
          }
        }
        const fine = days.length <= 3;   // hour ticks inside the sessions
        const fake = (t) => { const d = ist(t); const mins = d.getUTCHours() * 60 + d.getUTCMinutes() - o0; return new Date((days.indexOf(dkey(d)) * SL + Math.max(0, Math.min(SL, mins))) * 6e4); };
        const xs = S.map((p) => fake(p[0]));
        const endX = new Date((zoom ? Math.max(1, days.length) : days.length) * SL * 6e4);
        const hh = (m) => { const t = o0 + m; return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0'); };
        const per = { 1: 'today’s session', 2: 'the last 2 sessions', 3: 'the last 3 sessions', 4: 'the last 4 sessions', 5: 'the last week', 10: 'the last 2 weeks', 15: 'the last 3 weeks', 21: 'the last month' }[stRange] || 'the life of this expiry';
        const dayLbl = (k) => d3.utcFormat('%a %-d %b')(new Date(k + 'T00:00:00Z'));
        lineChart(node, w, {
          height: 240, label: `${nm} ATM straddle over ${per}`, x: [...xs, endX],
          series: [{ name: 'ATM straddle', color: 'var(--accent)', width: 2, v: [...S.map((p) => p[1]), null] }],
          yFmt: d3.format(',.0f'), tipFmt: (v) => '₹' + F.inr(v),
          xTicks: (n) => {
            if (!fine) { const step = Math.max(1, Math.ceil(days.length / n)); return days.map((d, k) => new Date(k * SL * 6e4)).filter((d, k) => k % step === 0); }
            const per1 = Math.max(1, Math.floor(n / days.length)), stepM = [30, 60, 120, 180, 240].find((m) => SL / m <= per1) || 360, out = [];
            const m0 = (stepM - (o0 % stepM)) % stepM;   // first tick on a round hour (10:00, not 09:15)
            days.forEach((d, k) => { if (days.length > 1) out.push(new Date(k * SL * 6e4)); for (let m = m0 || (days.length > 1 ? stepM : 0); m < SL; m += stepM) out.push(new Date((k * SL + m) * 6e4)); });
            return out;
          },
          xFmt: (d) => { const mm = Math.round(+d / 6e4), k = Math.floor(mm / SL), m = mm - k * SL;
            return fine ? (m === 0 && days.length > 1 ? d3.utcFormat('%a %-d')(new Date(days[k] + 'T00:00:00Z')) : hh(m)) : dayLbl(days[k] || days[0]); },
          tipX: (d) => { const k = xs.findIndex((x) => +x === +d); return k < 0 ? 'Expiry' : d3.utcFormat('%a %-d %b, %H:%M IST')(ist(S[k][0])); },
          tipExtra: (k) => (S[k] ? [['Strike', F.inr(S[k][2], 0)], [mcx ? 'Future' : nm, F.inr(S[k][3])]] : []),
        });
      });
      redraw($('#lv-st-chart'));
    };
    if (!$('#lv-st-pick').dataset.bound) { $('#lv-st-pick').dataset.bound = '1'; seg('lv-st-pick', (v) => { stPick = v; stExp = null; paintStraddle(); }); }
    if (!$('#lv-st-range').dataset.bound) {
      $('#lv-st-range').dataset.bound = '1';
      $$('#lv-st-range button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.v === stRange ? 'true' : 'false'));
      seg('lv-st-range', (v) => { stRange = v; try { localStorage.setItem('mp-st-range', v); } catch (e) { /* blocked */ } paintStraddle(); });
    }
    paintStraddle();

    // KPI tiles: broad, VIX, global
    const tile = (n, d = 2, href) => { const q = liveIdx(L, n); if (!q) return null; return { k: n, v: F.inr(q.last, d), s: `${F.pct(q.chg_pct, 2)} today`, cls: '', href, sc: q.chg_pct }; };
    const items = ['Nifty Next 50', 'Nifty 500', 'Nifty Midcap 150', 'Nifty Smallcap 250', 'India VIX', 'USD/INR', 'Brent crude ($)', 'Gold ($/oz)'].map((n) => tile(n, n === 'USD/INR' ? 3 : 2)).filter(Boolean);
    kpis($('#lv-kpis'), items);
    $$('#lv-kpis .kpi').forEach((k, i) => { const s = $('.s', k); s.className = 's ' + signCls(items[i].sc); });

    // sectors
    chart($('#lv-sectors'), (node, w) => {
      const rows = (L.indices || []).filter((i) => i.group === 'sector' && ok(i.chg_pct)).sort((a, b) => b.chg_pct - a.chg_pct);
      divBars(node, w, rows, {
        bar: 16, label: 'Sector change today', name: (d) => d.name, value: (d) => d.chg_pct, key: (d) => d.name,
        fmt: (v) => F.pct(v, 2), tick: (v) => v + '%', tipTitle: (d) => d.name,
        tipRows: (d) => [['Last', F.inr(d.last)], ['Change', F.pct(d.chg_pct, 2)], ['Day range', `${F.inr(d.low)} – ${F.inr(d.high)}`]],
      });
    });

    // Nifty 50 stocks
    const st = (L.nifty50 || []).filter((s) => ok(s.chg_pct)).sort((a, b) => b.chg_pct - a.chg_pct);
    const up = st.filter((s) => s.chg_pct > 0).length, dn = st.filter((s) => s.chg_pct < 0).length;
    $('#lv-n50-note').textContent = `${up} up, ${dn} down, ${st.length - up - dn} unchanged`;
    const bb = $('#lv-breadth'); bb.replaceChildren();
    [[up, 'var(--up)'], [st.length - up - dn, 'var(--faint)'], [dn, 'var(--down)']].forEach(([n, c]) => { const s = el('span'); s.style.width = (st.length ? (n / st.length) * 100 : 0) + '%'; s.style.background = c; bb.append(s); });
    bb.title = `${up} advancing, ${dn} declining`;
    const ml = (list, ul) => ul.replaceChildren(...list.map((r) => { const li = el('li'); const nm = el('span', 'nm', r.name.replace(/ (Ltd\.?|Limited)$/i, '')); nm.append(el('small', '', r.symbol)); li.append(nm, signed(r.chg_pct, (v) => F.pct(v, 2))); li.title = `₹${F.inr(r.last)}`; return li; }));
    ml(st.slice(0, 5), $('#lv-gainers')); ml(st.slice(-5).reverse(), $('#lv-losers'));
    const heat = $('#lv-heat'); heat.replaceChildren();
    const lim = Math.max(1.5, d3.max(st, (s) => Math.abs(s.chg_pct)) || 1.5);
    st.forEach((s) => {
      const t = el('div'); const k = Math.min(1, Math.abs(s.chg_pct) / lim);
      t.style.background = `color-mix(in srgb, ${s.chg_pct >= 0 ? 'var(--up)' : 'var(--down)'} ${Math.round(8 + 52 * k)}%, var(--surface))`;
      t.append(el('span', 'hn', s.symbol), el('span', 'hv', F.pct(s.chg_pct, 2)));
      t.addEventListener('pointermove', (ev) => tipShow(ev, s.name, [['Price', '₹' + F.inr(s.last)], ['Today', F.pct(s.chg_pct, 2)], ['Industry', s.industry || '—']]));
      t.addEventListener('pointerleave', tipHide);
      heat.append(t);
    });
  }
  const LIVE_RAW = 'https://raw.githubusercontent.com/marketpulse-in/marketpulse-in.github.io/live/';
  async function refreshLive() {
    const L = await fetchLive();
    if (L && (!D.live || L.updated !== D.live.updated)) {
      if (L.straddles_series) {   // straddle lines live in their own file: fetched only when live.json has changed
        try { const r = await fetch(LIVE_RAW + L.straddles_series + '?t=' + encodeURIComponent(L.updated), { cache: 'no-store' }); if (r.ok) D.liveSeries = await r.json(); } catch (e) { /* keep the last lines */ }
      }
      D.live = L; if (lastTick && lastTick.updated > L.updated) applyTick(lastTick);
      try { renderLive(); } catch (e) { console.error('renderLive', e); }
      document.dispatchEvent(new CustomEvent('mp:live', { detail: L }));   // for design add-ons (ticker etc.)
    }
    else if (!L && !D.live) { try { renderLive(); } catch (e) { /* nothing */ } }
  }
  setInterval(() => { if (!document.hidden) refreshLive(); }, 60 * 1000 * 2.5);

  // ---- 30-second ticks (scripts/tick.py): indices + straddles. GitHub's raw server caches a file for 5 minutes, so each
  // tick is published under its own time-slot name t/<epoch rounded to 30 s>.json; a new name is always fetched fresh.
  let lastTick = null, tickSkew = 0;
  async function fetchTick() {
    const now = Date.now() / 1000 + tickSkew;
    let s = Math.floor(now / 30) * 30; if (now - s < 15) s -= 30;   // the current slot is published ~10 s into it
    for (let k = 0; k < 6; k++, s -= 30) {
      if (lastTick && s <= lastTick.t - (lastTick.t % 30)) return null;   // nothing newer than what we have
      try {
        const r = await fetch(`${LIVE_RAW}t/${s}.json`, { cache: 'no-store' });
        if (r.ok) { const T = await r.json(); if (k === 0) tickSkew = 0; return T; }
      } catch (e) { return null; }
    }
    return null;
  }
  function applyTick(T) {
    const L = D.live; if (!L || !T) return false;
    const tail = T.tail || {};
    Object.entries(T.idx || {}).forEach(([n, v]) => {
      const q = (L.indices || []).find((i) => i.name === n); if (!q) return;
      Object.assign(q, Object.fromEntries(Object.entries(v).filter(([, x]) => ok(x))));
      const S = q.series || (q.series = []); const last = S.length ? S[S.length - 1][0] : 0;
      (tail.idx && tail.idx[n] || []).forEach((p) => { if (p[0] > last) S.push(p); });
    });
    Object.entries(T.st || {}).forEach(([n, ex]) => {
      const I = (L.straddles || {})[n]; if (!I) return;
      Object.entries(ex).forEach(([e, v]) => {
        const X = (I.expiries || []).find((x) => x.expiry === e); if (!X) return;
        Object.assign(X, v);
        const ser = X.series || (((D.liveSeries || (D.liveSeries = {}))[n] || (D.liveSeries[n] = {}))[e] || (D.liveSeries[n][e] = []));
        const last = ser.length ? ser[ser.length - 1][0] : 0;
        (tail.st && tail.st[n] && tail.st[n][e] || []).forEach((p) => { if (p[0] > last) ser.push(p); });
      });
      I.updated = T.updated;
    });
    if (Object.keys(T.idx || {}).length) { L.market_open = true; L.tick = T.updated; }
    return true;
  }
  const marketHours = () => {   // NSE 09:15-15:30 or MCX 09:00-23:55, Monday to Friday (IST)
    const t = new Date(Date.now() + IST_MS), d = t.getUTCDay(), m = t.getUTCHours() * 60 + t.getUTCMinutes();
    return d >= 1 && d <= 5 && m >= 9 * 60 && m <= 23 * 60 + 57;
  };
  let tickMiss = 0;
  async function refreshTick() {
    if (document.hidden || !D.live || !marketHours()) return;
    if (tickMiss >= 4 && tickMiss++ % 5) return;   // no ticks lately (holiday, ticker down): check every 2.5 minutes instead
    const T0 = await fetchTick(); if (!T0) { tickMiss++; return; } tickMiss = 0;
    const T = T0;
    lastTick = T;
    document.dispatchEvent(new CustomEvent('mp:tick', { detail: T }));   // paper trading (assets/paper.js) reads T.pt
    if (applyTick(T)) { try { renderLive(); } catch (e) { console.error('renderLive', e); } document.dispatchEvent(new CustomEvent('mp:live', { detail: D.live })); }
  }
  setInterval(refreshTick, 30 * 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshLive(); });

  // ---------------------------------------------------------------- About / status
  function renderAbout(meta) {
    const a = meta.asof || {};
    const names = { market: 'Indices, breadth, sectors, F&O', rotation: 'Sector rotation', indexhist: 'Index history', highs: 'Highs scan', dma200: '200-DMA scan', calendar: 'Results calendar', concalls: 'Concall lists', guidance: 'Guidance changes', skew: 'Volatility skew', deals: 'Bulk & block deals', mcx: 'MCX volumes' };
    makeTable($('#ab-status'), [{ key: 'name', label: 'Dataset', sort: false }, { key: 'asof', label: 'Data as of', sort: false, fmt: (v) => F.day(v) }])
      .set(Object.keys(names).map((k) => ({ name: names[k], asof: a[k] })));
  }

  // ---------------------------------------------------------------- boot
  async function boot() {
    route();
    let meta;
    const names = ['market', 'rotation', 'ratios', 'indexhist', 'highs', 'dma200', 'calendar', 'deals', 'mcx'];
    const pending = names.map((n) => getJSON(n));   // start every download at once instead of waiting for meta.json
    try { meta = await getJSON('meta', Date.now()); }
    catch (e) { $('#loading').replaceChildren(el('p', 'err', 'Could not load market data. Check your connection and reload the page.')); return; }
    D.meta = meta;
    const gen = new Date(meta.generated);
    const ageH = (Date.now() - gen) / 36e5;
    $('#fresh-text').textContent = `Updated ${gen.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })} IST`;
    if (ageH > 80) $('#fresh-dot').classList.add('stale');
    $('#foot-updated').textContent = `MarketPulse · data published ${gen.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' })} IST`;
    const res = await Promise.allSettled(pending);
    res.forEach((r, i) => { if (r.status === 'fulfilled') D[names[i]] = r.value; else console.warn(r.reason); });
    $('#loading').hidden = true;
    [renderOverview, renderMarkets, renderRotation, renderHighs, renderDma, renderResults, renderDeals, renderFno, renderMcx, () => renderAbout(meta)].forEach((fn) => {
      try { fn(); } catch (e) { console.error(fn.name, e); }
    });
    route();
    document.dispatchEvent(new CustomEvent('mp:ready', { detail: { pages: PAGES } }));
    if (current === 'concalls') renderConcalls();
    if (current === 'guidance') renderGuidance();
    if (current === 'skew') renderSkew();
    if (current === 'cash') renderCash();
    refreshLive().then(refreshTick);
  }
  // shared with assets/backtest.js
  window.MP = { $, $$, el, ok, F, signCls, chart, redraw, svgFor, measure, yAxisLeft, lineChart, makeTable, seg, kpis, tipShow, tipHide, BASE, parseDay };
  boot();
})();
