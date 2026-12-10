// IPO page: open, upcoming and closed-not-yet-listed IPOs with grey market premium (GMP).
// Data: ipo.json + ipo_hist.json on the 'ipo' branch, refreshed hourly by scripts/ipo.sh (source: Investorgain).
(() => {
  'use strict';
  const { $, el, ok, F, signCls, makeTable, seg, kpis } = window.MP;
  const RAW = window.MP_IPO_RAW || 'https://raw.githubusercontent.com/marketpulse-in/marketpulse-in.github.io/ipo/';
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

  // ---------------------------------------------------------------- details dropdown
  const openIds = new Set();
  const SUBKEY = { qib_ex_anchor: 'qib', nii: 'nii', big_nii: 'bnii', small_nii: 'snii', rii: 'rii', emp: 'emp', shareholders: 'sh', others: 'other' };
  const BIDKEY = { qib_ex_anchor: 'qib', nii: 'nii', big_nii: 'big_nii', small_nii: 'small_nii', rii: 'rii', emp: 'emp', shareholders: 'shareholders', others: 'others' };
  const lakh = (n) => (ok(n) ? (n >= 1e7 ? nf(n / 1e7, 2) + ' cr' : nf(n / 1e5, 2) + ' lakh') : '—');
  const times = (v) => { const s = el('span', 'num ' + (ok(v) && v >= 1 ? 'up' : ''), ok(v) ? nf(v) + '×' : '—'); return s; };
  function tbl(head, rows, cls) {
    const t = el('table', 'ipo-dt ' + (cls || '')); const hr = t.createTHead().insertRow();
    head.forEach((h, i) => hr.append(el('th', i ? 'n' : '', h)));
    const tb = t.createTBody();
    rows.forEach((r) => { const tr = tb.insertRow(); if (r.cls) tr.className = r.cls; r.cells.forEach((c, i) => { const td = el('td', i ? 'n' : ''); if (c instanceof Node) td.append(c); else td.textContent = c ?? '—'; tr.append(td); }); });
    const w = el('div', 'tbl-wrap short'); w.append(t); return w;
  }
  function detailPanel(r) {
    const d = r.d, box = el('div', 'ipo-det');
    if (!d) { box.append(el('p', 'note', 'Details are not available yet for this IPO.')); return box; }
    const last = (d.subs || [])[d.subs.length - 1] || null, px = (d.band || [])[1] || r.price;
    // 1. who gets how much, and how much of it is subscribed
    const a = el('div', 'ipo-sec');
    a.append(el('h3', 'sub', 'Who gets how much' + (last ? ', and how much is subscribed' : '')));
    if (!(d.res || []).length) a.append(el('p', 'note', 'The split between investor categories has not been announced yet.'));
    else {
      const tot = d.shares_total || d.res.filter((x) => !['big_nii', 'small_nii'].includes(x.k)).reduce((s, x) => s + x.shares, 0);
      const rows = d.res.map((x) => {
        const pct = tot ? (x.shares / tot) * 100 : null;
        const bar = el('span', 'ipo-bar'); const fill = el('i'); fill.style.width = Math.min(100, pct || 0) + '%'; bar.append(fill);
        const pc = document.createDocumentFragment(); pc.append(bar, ' ', ok(pct) ? nf(pct, 1) + '%' : '—');
        let sub, bid;
        if (x.k === 'anchor_investor') { sub = el('span', 'note', d.anchor_date ? 'allotted ' + F.dayShort(d.anchor_date) : 'allotted before opening'); bid = '—'; }
        else if (x.k === 'market_maker') { sub = el('span', 'note', 'fixed'); bid = '—'; }
        else { sub = last ? times(last[SUBKEY[x.k]]) : '—'; bid = last ? lakh((last.bid || {})[BIDKEY[x.k]]) : '—'; }
        return { cls: ['big_nii', 'small_nii'].includes(x.k) ? 'ipo-indent' : '', cells: [x.label, lakh(x.shares), pc, px ? nf(x.shares * px / 1e7, 1) : '—', sub, bid] };
      });
      rows.push({ cls: 'ipo-total', cells: ['Total', lakh(tot), '100%', px ? nf(tot * px / 1e7, 1) : '—', last ? times(last.total) : '—', last ? lakh((last.bid || {}).total) : '—'] });
      a.append(tbl(['Category', 'Shares', '% of issue', '₹ cr', 'Subscribed', 'Shares bid for'], rows));
      a.append(el('p', 'note', (last ? `Subscription as of ${last.when}. ` : 'Bidding has not started. ') + 'Total subscription leaves out anchor investors and the market maker. ₹ cr at the upper price.'));
    }
    // 2. day by day
    if ((d.subs || []).length) {
      const hasEmp = d.subs.some((s) => s.emp > 0), hasB = d.subs.some((s) => s.bnii > 0 || s.snii > 0);
      const head = ['Day', 'QIB', 'NII'].concat(hasB ? ['bNII', 'sNII'] : [], ['Retail'], hasEmp ? ['Employees'] : [], ['Total', 'Bids ₹ cr']);
      const rows = d.subs.map((s, i) => ({ cells: [`Day ${i + 1} · ${String(s.when || '').replace(/ \d\d:\d\d$/, '')}`, times(s.qib), times(s.nii)].concat(hasB ? [times(s.bnii), times(s.snii)] : [], [times(s.rii)], hasEmp ? [times(s.emp)] : [], [times(s.total), nf(s.bid_cr, 2)]) }));
      const b = el('div', 'ipo-sec'); b.append(el('h3', 'sub', 'Subscription day by day'), tbl(head, rows)); box.append(a, b);
    } else box.append(a);
    // 3. key facts
    const facts = [
      ['Price band', d.band && d.band[0] && d.band[1] && d.band[0] !== d.band[1] ? `₹${nf(d.band[0])} – ₹${nf(d.band[1])}` : rs(px)],
      ['Issue', [d.fresh_cr ? `Fresh ₹${nf(d.fresh_cr)} cr` : '', d.ofs_cr ? `Sale by existing holders (OFS) ₹${nf(d.ofs_cr)} cr` : ''].filter(Boolean).join(' + ') || '—'],
      ['Retail: min / max', [d.min_retail, d.max_retail].filter(Boolean).join(' / ') || '—'],
      ['sNII / bNII minimum', [d.min_snii, d.min_bnii].filter(Boolean).join(' / ') || '—'],
      ['Min. application', r.min_inv ? `₹${F.int(r.min_inv)}` + (r.min_lots ? ` (${r.min_lots} lot${r.min_lots > 1 ? 's' : ''})` : '') : '—'],
      ['Employee discount', d.emp_discount ? `₹${nf(d.emp_discount)} a share` : null],
      ['Promoter holding', ok(d.promoter_pre) ? `${nf(d.promoter_pre)}% → ${nf(d.promoter_post)}%` : null],
      ['Market cap at upper price', ok(d.mcap_cr) ? `₹${F.int(d.mcap_cr)} cr` : null],
      ['P/E (post issue) · P/B', ok(d.pe_post) || ok(d.pb) ? `${nf(d.pe_post)} · ${nf(d.pb)}` : null],
      ['ROE · debt/equity', ok(d.roe) ? `${nf(d.roe)}% · ${nf(d.debt_equity)}` : null],
      ['Refunds / shares credited', d.refund ? `${F.dayShort(d.refund)} / ${F.dayShort(d.credit)}` : null],
      ['Lists on', d.listing_at || null],
      ['Sector', [d.sector, d.city].filter(Boolean).join(', ') || null],
    ].filter((f) => f[1]);
    const c = el('div', 'ipo-sec'); c.append(el('h3', 'sub', 'Key facts'));
    const dl = el('dl', 'ipo-facts'); facts.forEach(([k, v]) => dl.append(el('dt', '', k), el('dd', '', v))); c.append(dl);
    if (d.rhp) { const l = el('a', '', 'Read the prospectus (RHP) →'); l.href = d.rhp; l.target = '_blank'; l.rel = 'noopener'; c.append(el('p', 'note')); c.lastChild.append(l); }
    box.append(c);
    return box;
  }
  function detailRow(r, ncols) {
    const tr = el('tr', 'ipo-detrow'); tr.dataset.id = r.id; const td = el('td'); td.colSpan = ncols; td.append(detailPanel(r)); tr.append(td); return tr;
  }
  function fitPanels() {   // a panel spans the whole (scrollable) table; keep it to the visible width
    document.querySelectorAll('.ipo-det').forEach((p) => { const w = p.closest('.tbl-wrap'); if (w) p.style.width = Math.max(260, w.clientWidth - 34) + 'px'; });
  }
  addEventListener('resize', fitPanels);
  function syncDetails(tb) {   // after a repaint or sort, put open panels back under their rows
    tb.querySelectorAll('button.ipo-more').forEach((b) => {
      const id = b.dataset.id, tr = b.closest('tr'), nx = tr.nextElementSibling, isOpen = openIds.has(id), has = nx && nx.classList.contains('ipo-detrow') && nx.dataset.id === id;
      b.setAttribute('aria-expanded', isOpen ? 'true' : 'false'); b.textContent = isOpen ? 'Hide details ▴' : 'Details ▾';
      if (isOpen && !has) { const r = (P.rows || []).find((x) => String(x.id) === id); if (r) { tr.after(detailRow(r, tr.children.length)); fitPanels(); } }
      if (!isOpen && has) nx.remove();
    });
  }

  function cols(which) {
    const c = [
      { key: 'name', label: 'IPO', wrap: true, fmt: (v, r) => {
        const f = document.createDocumentFragment();
        const a = el('a', 'ipo-name', v); a.href = r.url; a.target = '_blank'; a.rel = 'noopener'; a.title = 'Details on Investorgain';
        f.append(a, ' ', el('span', 'badge ' + (r.kind === 'SME' ? 'ipo-sme' : 'ipo-main'), r.exch));
        if (r.status === 'closing') f.append(' ', el('span', 'badge ipo-today', 'Closes today'));
        const b = el('button', 'ipo-more', 'Details ▾'); b.type = 'button'; b.dataset.id = String(r.id); b.setAttribute('aria-expanded', 'false');
        b.addEventListener('click', () => { const id = String(r.id); if (openIds.has(id)) openIds.delete(id); else openIds.add(id); syncDetails(b.closest('tbody')); });
        f.append(el('br'), b);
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
      { key: 'min_inv', label: 'Lot · min ₹', num: true, fmt: (v, r) => (r.lot ? `${F.int(r.lot)} · ${F.int(v)}` + (r.min_lots > 1 ? ` (${r.min_lots} lots)` : '') : '—') },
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
      const t = $('#ipo-t-' + w);
      tables[w] = makeTable(t, cols(w), { sort: sortBy[w], empty: w === 'open' ? 'No IPO is open right now.' : w === 'upcoming' ? 'No upcoming IPO announced yet.' : 'Nothing waiting to list.' });
      const tb = t.tBodies[0]; new MutationObserver(() => syncDetails(tb)).observe(tb, { childList: true });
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
