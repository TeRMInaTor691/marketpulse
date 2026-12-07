/* Design A add-ons: ticker tape, Ctrl+K command palette, number-key page shortcuts, green/red flash when values change. */
(function () {
  'use strict';
  const $ = (s, e = document) => e.querySelector(s);
  const $$ = (s, e = document) => [...e.querySelectorAll(s)];
  const mk = (t, c, x) => { const e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; };
  const root = document.documentElement;
  let stored = null; try { stored = localStorage.getItem('mp-theme'); } catch (e) { /* blocked */ }
  if (!stored) root.dataset.theme = 'dark';   // terminal is dark-first

  // ---- nav numbers + shortcuts
  const links = $$('.nav a');
  links.forEach((a, i) => { a.dataset.k = String(i + 1).padStart(2, '0'); });
  const typing = (e) => /INPUT|SELECT|TEXTAREA/.test(e.target.tagName) || e.target.isContentEditable;
  addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openCmd(); return; }
    if (typing(e) || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === '/') { e.preventDefault(); openCmd(); return; }
    if (/^[1-9]$/.test(e.key) && links[+e.key - 1]) location.hash = links[+e.key - 1].getAttribute('href');
  });

  // ---- command palette
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  const btn = mk('button', 'cmd-open'); btn.type = 'button';
  btn.append(mk('span', null, 'Search pages…'), mk('span', 'kbd', mac ? '⌘K' : 'Ctrl K'));
  btn.addEventListener('click', () => openCmd());
  $('.bar-in').insertBefore(btn, $('.nav'));
  const STR = [['NIFTY', 'Nifty'], ['BANKNIFTY', 'Bank Nifty'], ['CRUDEOIL', 'Crude oil'], ['GOLD', 'Gold'], ['SILVER', 'Silver']];
  const pickStraddle = (v) => { location.hash = '#live'; setTimeout(() => { const b = $(`#lv-st-pick button[data-v="${v}"]`); if (b) { b.click(); $('#lv-st-card') && $('#lv-st-card').scrollIntoView({ behavior: 'smooth', block: 'start' }); } }, 60); };
  function commands() {
    const c = links.map((a, i) => ({ t: a.textContent, k: 'page ' + (i < 9 ? i + 1 : ''), go: () => { location.hash = a.getAttribute('href'); } }));
    STR.forEach(([v, t]) => c.push({ t: `${t} ATM straddle`, k: 'straddle', go: () => pickStraddle(v) }));
    c.push({ t: 'Switch light / dark', k: 'theme', go: () => $('#theme-btn').click() });
    return c;
  }
  const match = (q, t) => { q = q.toLowerCase(); t = t.toLowerCase(); if (t.includes(q)) return 2; let j = 0; for (const ch of t) if (ch === q[j]) j++; return j === q.length ? 1 : 0; };
  function openCmd() {
    if ($('.cmd')) return;
    const wrap = mk('div', 'cmd'); const box = mk('div', 'cmd-box'); box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', 'Command palette');
    const inp = mk('input'); inp.placeholder = 'Type a page or command…'; inp.setAttribute('aria-label', 'Search');
    const ul = mk('ul'); ul.setAttribute('role', 'listbox');
    const hint = mk('div', 'hint', '↑↓ to move · Enter to open · Esc to close · keys 1–9 jump to pages');
    box.append(inp, ul, hint); wrap.append(box); document.body.append(wrap);
    const all = commands(); let rows = all, sel = 0;
    const paint = () => {
      const q = inp.value.trim();
      rows = q ? all.map((c) => [match(q, c.t), c]).filter(([s]) => s).sort((a, b) => b[0] - a[0]).map(([, c]) => c) : all;
      sel = Math.min(sel, Math.max(0, rows.length - 1));
      ul.replaceChildren(...rows.map((c, i) => { const li = mk('li'); li.setAttribute('role', 'option'); li.setAttribute('aria-selected', i === sel ? 'true' : 'false'); li.append(mk('span', null, c.t), mk('small', null, c.k)); li.addEventListener('click', () => run(c)); return li; }));
      const on = ul.children[sel]; if (on) on.scrollIntoView({ block: 'nearest' });
    };
    const close = () => wrap.remove();
    const run = (c) => { close(); c.go(); };
    inp.addEventListener('input', () => { sel = 0; paint(); });
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(sel + 1, rows.length - 1); paint(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(sel - 1, 0); paint(); }
      else if (e.key === 'Enter' && rows[sel]) run(rows[sel]);
      else if (e.key === 'Escape') close();
    });
    wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
    paint(); inp.focus();
  }

  // ---- ticker tape
  const tape = mk('div', 'ticker'); tape.setAttribute('aria-label', 'Market ticker');
  document.body.insertBefore(tape, $('main'));
  const fmt = (v, d = 2) => (v == null || !isFinite(v) ? '—' : (+v).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d }));
  const pct = (v) => (v == null || !isFinite(v) ? '' : (v >= 0 ? '▲' : '▼') + Math.abs(v).toFixed(2) + '%');
  const WANT = ['Nifty 50', 'Sensex', 'Nifty Bank', 'India VIX', 'Nifty Midcap 150', 'Nifty Smallcap 250', 'Nifty 500', 'USD/INR', 'Brent crude ($)', 'Gold ($/oz)', 'IT', 'Metal', 'PSU Bank', 'Pharma', 'Auto', 'Realty'];
  function item(label, val, chg, onClick, href) {
    const a = mk('a', 'tk'); a.href = href || '#live';
    if (onClick) a.addEventListener('click', (e) => { e.preventDefault(); onClick(); });
    const c = mk('span', chg == null ? '' : chg >= 0 ? 'up' : 'down', pct(chg));
    a.append(mk('b', null, label), mk('span', 'num', val), c); return a;
  }
  function paintTape(L) {
    if (!L) return;
    const out = [];
    const by = new Map((L.indices || []).map((i) => [i.name, i]));
    WANT.forEach((n) => { const i = by.get(n); if (i) out.push(item(n.replace(' ($)', '').replace(' ($/oz)', ''), fmt(i.last), i.chg_pct)); });
    const S = L.straddles || {};
    STR.forEach(([k, t]) => {
      const I = S[k]; const x = I && I.expiries && I.expiries[0]; if (!x || x.value == null) return;
      const ch = x.prev_close ? (x.value / x.prev_close - 1) * 100 : null;
      out.push(item(`${t} straddle ${x.expiry.slice(8)}/${x.expiry.slice(5, 7)}`, '₹' + fmt(x.value), ch, () => pickStraddle(k)));
    });
    if (!out.length) return;
    const track = mk('div', 'ticker-track');
    track.append(...out, ...out.map((n) => { const c = n.cloneNode(true); c.setAttribute('aria-hidden', 'true'); c.tabIndex = -1; return c; }));
    // clones lose listeners: route clicks on clones through the originals
    track.addEventListener('click', (e) => { const a = e.target.closest('.tk[aria-hidden]'); if (!a) return; e.preventDefault(); const i = [...track.children].indexOf(a) - out.length; out[i] && out[i].click(); });
    tape.replaceChildren(track);
    tape.style.setProperty('--tape-s', Math.max(30, out.length * 4) + 's');
  }

  // ---- flash values that changed since the last refresh
  const last = new Map();
  const num = (t) => { const m = (t || '').replace(/[,₹\s]/g, '').match(/-?\d+(\.\d+)?/); return m ? +m[0] : null; };
  function snapshot(flash) {
    const groups = {};
    $$('.hero-figure .big, .kpi .v, #lv-st-val, .livebar .num').forEach((n) => {
      const id = (n.closest('[id]') || {}).id || 'x'; groups[id] = (groups[id] || 0) + 1;
      const key = id + ':' + groups[id], v = num(n.textContent), p = last.get(key);
      if (flash && p != null && v != null && v !== p) { n.classList.remove('flash-up', 'flash-down'); void n.offsetWidth; n.classList.add(v > p ? 'flash-up' : 'flash-down'); }
      last.set(key, v);
    });
  }
  let first = true;
  document.addEventListener('mp:live', (e) => { paintTape(e.detail); snapshot(!first); first = false; });
  document.addEventListener('mp:ready', () => snapshot(false));
})();
