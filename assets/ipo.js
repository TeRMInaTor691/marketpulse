// IPO page: open, upcoming and closed-not-yet-listed IPOs with grey market premium (GMP).
// Data: ipo.json + ipo_hist.json on the 'ipo' branch, refreshed hourly by scripts/ipo.sh (source: Investorgain).
(() => {
  'use strict';
  const { $, el, ok, F, signCls, makeTable, seg, kpis } = window.MP;
  const RAW = 'https://raw.githubusercontent.com/TeRMInaTor691/marketpulse/ipo/';
  let P = null, H = {}, started = false, kind = '';
  const tables = {};

  const rs = (v, d = 0) => (ok(v) ? '₹' + Number(v).toLocaleString('en-IN', { maximumFractionDigits: d }) : '—');
  const nf = (v, d = 2) => (ok(v) ? Number(v).toLocaleString('en-IN', { maximumFractionDigits: d }) : '—');
  const dshort = (s) => (s ? F.dayShort(s) : '—');

  function spark(id) {
    const h = (H[String(id)] || []).map((p) => p[1]);
    if (h.length < 2) return el('span', 'note', h.length ? 'new' : '—');
    const w = 72, ht = 22, lo = Math.min(...h), hi = Math.max(...h), sx = (i) => 2 + (i / (h.length - 1)) * (w - 4), sy = (v) => (hi === lo ? ht / 2 : ht - 3 - ((v - lo) / (hi - lo)) * (ht - 6));
    const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('width', w); svg.setAttribute('height', ht); svg.setAttribute('viewBox', `0 0 ${w} ${ht}`); svg.classList.add('ipo-spark');
    const d = h.map((v, i) => `${i ? 'L' : 'M'}${sx(i).toFixed(1)},${sy(v).toFixed(1)}`).join('');
    const p = document.createElementNS(ns, 'path'); p.setAttribute('d', d); p.setAttribute('class', h[h.length - 1] >= h[0] ? 'up' : 'down');
    const c = document.createElementNS(ns, 'circle'); c.setAttribute('cx', sx(h.length - 1)); c.setAttribute('cy', sy(h[h.length - 1])); c.setAttribute('r', 2);
    svg.append(p, c);
    const t = document.createElementNS(ns, 'title'); t.textContent = `GMP since tracking began: ₹${h[0]} → ₹${h[h.length - 1]} (${h.length} changes)`; svg.append(t);
    return svg;
  }

  function cols(which) {
    const c = [
      { key: 'name', label: 'IPO', wrap: true, fmt: (v, r) => {
        const f = document.createDocumentFragment();
        const a = el('a', 'ipo-name', v); a.href = r.url; a.target = '_blank'; a.rel = 'noopener'; a.title = 'Details on Investorgain';
        f.append(a, ' ', el('span', 'badge ' + (r.kind === 'SME' ? 'ipo-sme' : 'ipo-main'), r.exch));
        if (r.status === 'closing') f.append(' ', el('span', 'badge ipo-today', 'Closes today'));
        return f;
      } },
      { key: 'price', label: 'Price', num: true, fmt: (v) => rs(v) },
      { key: 'gmp_pct', label: 'GMP (₹, %)', num: true, get: (r) => (ok(r.gmp_pct) ? r.gmp_pct : null), fmt: (v, r) => {
        if (!ok(r.gmp)) return el('span', 'note', 'none yet');
        const s = el('span', 'num ' + signCls(r.gmp), rs(r.gmp, 2)); const f = document.createDocumentFragment();
        f.append(s); if (ok(r.gmp_pct)) f.append(el('span', 'ipo-pct ' + signCls(r.gmp), ' (' + F.pct(r.gmp_pct, 1) + ')'));
        return f;
      } },
      { key: 'est_listing', label: 'Est. listing', num: true, fmt: (v) => rs(v, 2) },
      { key: 'gmp_hi', label: 'GMP low–high', num: true, sort: false, fmt: (v, r) => (ok(r.gmp_lo) || ok(r.gmp_hi) ? `${nf(r.gmp_lo)} – ${nf(r.gmp_hi)}` : '—') },
      { key: 'trend', label: 'GMP trend', sort: false, fmt: (v, r) => spark(r.id) },
    ];
    if (which !== 'upcoming') c.push({ key: 'sub', label: 'Subscribed', num: true, fmt: (v) => (ok(v) ? nf(v) + '×' : '—') });
    c.push(
      { key: 'size_cr', label: 'Size (₹ cr)', num: true, fmt: (v) => F.int(v) },
      { key: 'min_inv', label: 'Lot · min ₹', num: true, fmt: (v, r) => (r.lot ? `${F.int(r.lot)} · ${F.int(v)}` : '—') },
    );
    if (which !== 'closed') c.push({ key: which === 'upcoming' ? 'open' : 'close', label: which === 'upcoming' ? 'Opens' : 'Closes', fmt: (v) => dshort(v) });
    if (which === 'upcoming') c.push({ key: 'close', label: 'Closes', fmt: (v) => dshort(v) });
    if (which === 'closed') c.push({ key: 'allot', label: 'Allotment', fmt: (v) => dshort(v) });
    c.push({ key: 'listing', label: 'Listing', fmt: (v) => dshort(v) });
    return c;
  }

  function paint() {
    const rows = (P.rows || []).filter((r) => !kind || r.kind === kind);
    const by = (st) => rows.filter((r) => st.includes(r.status));
    const open = by(['closing', 'open']), up = by(['upcoming']), cl = by(['closed']);
    const live = open.concat(up).filter((r) => ok(r.gmp_pct));
    const top = live.slice().sort((a, b) => b.gmp_pct - a.gmp_pct)[0];
    const closing = open.filter((r) => r.status === 'closing').length;
    kpis($('#ipo-kpis'), [
      { k: 'Open now', v: F.int(open.length), s: closing ? `${closing} close${closing === 1 ? 's' : ''} today` : 'for bidding' },
      { k: 'Upcoming', v: F.int(up.length), s: up.length ? 'next opens ' + dshort(up.map((r) => r.open).filter(Boolean).sort()[0]) : '' },
      { k: 'Closed, not listed yet', v: F.int(cl.length), s: cl.length ? 'next lists ' + dshort(cl.map((r) => r.listing).filter(Boolean).sort()[0]) : '' },
      { k: 'Highest GMP (open + upcoming)', v: top ? F.pct(top.gmp_pct, 1) : '—', s: top ? top.name : '', cls: top ? signCls(top.gmp_pct) : '' },
    ]);
    tables.open.set(open); tables.upcoming.set(up); tables.closed.set(cl);
    $('#ipo-n-open').textContent = `${open.length} IPO${open.length === 1 ? '' : 's'}`;
    $('#ipo-n-up').textContent = `${up.length} IPO${up.length === 1 ? '' : 's'}`;
    $('#ipo-n-closed').textContent = `${cl.length} IPO${cl.length === 1 ? '' : 's'}`;
  }

  async function start() {
    if (started) return; started = true;
    const t = Math.floor(Date.now() / 600000);   // new copy every 10 minutes
    try {
      const [a, b] = await Promise.all([fetch(RAW + 'ipo.json?t=' + t, { cache: 'no-store' }), fetch(RAW + 'ipo_hist.json?t=' + t, { cache: 'no-store' })]);
      if (!a.ok) throw new Error('HTTP ' + a.status);
      P = await a.json(); H = b.ok ? await b.json() : {};
    } catch (e) { $('#ipo-updated').textContent = 'IPO data is not available right now. Try again later.'; started = false; return; }
    const sortBy = { open: { key: 'close', dir: 1 }, upcoming: { key: 'open', dir: 1 }, closed: { key: 'listing', dir: 1 } };
    ['open', 'upcoming', 'closed'].forEach((w) => {
      tables[w] = makeTable($('#ipo-t-' + w), cols(w), { sort: sortBy[w], empty: w === 'open' ? 'No IPO is open right now.' : w === 'upcoming' ? 'No upcoming IPO announced yet.' : 'Nothing waiting to list.' });
    });
    seg('ipo-kind', (v) => { kind = v; paint(); });
    const u = new Date(P.updated);
    $('#ipo-updated').textContent = `GMP updated ${u.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' })} IST · refreshed hourly, 8 am – 11 pm`;
    paint();
  }
  const check = () => { if (location.hash.split('/')[0] === '#ipo') start(); };
  addEventListener('hashchange', check);
  document.addEventListener('mp:ready', check);
  check();
})();
