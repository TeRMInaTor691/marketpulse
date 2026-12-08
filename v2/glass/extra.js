/* Design B add-ons: icons on the nav (tab bar on phones), short labels, numbers count up on first load. */
(function () {
  'use strict';
  const I = {
    overview: 'M3 12l9-8 9 8M5 10v10h14V10',
    live: 'M3 12h4l3-8 4 16 3-8h4',
    markets: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
    rotation: 'M20 12a8 8 0 1 1-3-6.3M20 4v5h-5',
    highs: 'M3 17l6-6 4 4 8-8M15 7h6v6',
    dma: 'M3 17c4-8 8 4 12-4s4-4 6-4M3 21h18',
    results: 'M4 6h16v14H4zM4 10h16M9 3v5M15 3v5',
    concalls: 'M5 4h4l2 5-3 2a11 11 0 0 0 5 5l2-3 5 2v4a2 2 0 0 1-2 2A17 17 0 0 1 3 6a2 2 0 0 1 2-2',
    guidance: 'M7 17V7M7 7l-3 3M7 7l3 3M17 7v10M17 17l-3-3M17 17l3-3',
    cash: 'M4 20h16M6 16V9M10 16V5M14 16v-6M18 16V7',
    deals: 'M7 7h10l-3-3M17 17H7l3 3',
    fno: 'M12 3v18M5 8l7-5 7 5M5 16l7 5 7-5',
    skew: 'M3 20C8 20 9 4 12 4s4 16 9 16',
    mcx: 'M12 3l8 5v8l-8 5-8-5V8z',
    about: 'M12 8h.01M11 12h1v5h1M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18',
  };
  const SHORT = { overview: 'Home', live: 'Live', markets: 'Indices', rotation: 'Rotation', highs: 'Highs', dma: '200-DMA', results: 'Results', concalls: 'Concalls', guidance: 'Guidance', cash: 'Cash', deals: 'Deals', fno: 'F&O', skew: 'Skew', mcx: 'MCX', about: 'About' };
  const wide = matchMedia('(min-width: 721px)');
  document.querySelectorAll('.nav a').forEach((a) => {
    const k = a.getAttribute('href').slice(1), full = a.textContent;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = `<path d="${I[k] || I.about}" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>`;
    const t = document.createElement('span');
    const set = () => { t.textContent = wide.matches ? full : SHORT[k] || full; };
    set(); wide.addEventListener('change', set);
    a.replaceChildren(svg, t); a.setAttribute('aria-label', full);
  });

  // count-up for KPI numbers on first paint of each page
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const done = new WeakSet();
  function countUp(scope) {
    scope.querySelectorAll('.kpi .v, .hero-figure .big').forEach((n) => {
      if (done.has(n)) return; done.add(n);
      const txt = n.textContent, m = txt.match(/^([^\d-]*)(-?[\d,]+(?:\.\d+)?)(.*)$/);
      if (!m) return;
      const end = +m[2].replace(/,/g, ''), dec = (m[2].split('.')[1] || '').length, grp = m[2].includes(',');
      if (!isFinite(end) || Math.abs(end) < 2) return;
      const f = (v) => m[1] + (grp ? v.toLocaleString('en-IN', { minimumFractionDigits: dec, maximumFractionDigits: dec }) : v.toFixed(dec)) + m[3];
      const t0 = performance.now(), dur = 700;
      const step = (t) => { const p = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - p, 3); n.textContent = f(end * e); if (p < 1) requestAnimationFrame(step); else n.textContent = txt; };
      requestAnimationFrame(step);
    });
  }
  const visible = () => document.querySelector('.page:not([hidden])');
  document.addEventListener('mp:ready', () => { const p = visible(); if (p) countUp(p); });
  addEventListener('hashchange', () => setTimeout(() => { const p = visible(); if (p) countUp(p); }, 0));
})();
