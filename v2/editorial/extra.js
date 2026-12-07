/* Design C add-ons: dateline in the masthead and a written headline on Overview, built from the latest live data. */
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const mk = (t, c, x) => { const e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; };
  let stored = null; try { stored = localStorage.getItem('mp-theme'); } catch (e) { /* blocked */ }
  if (!stored) document.documentElement.dataset.theme = 'light';   // editorial is paper-first

  const date = mk('span', 'ed-date', new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' }));
  $('.bar-in').prepend(date);

  const n = (v, d = 2) => (+v).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d });
  const p = (v) => Math.abs(v).toFixed(2) + '%';
  function lead(L) {
    const by = new Map((L.indices || []).map((i) => [i.name, i]));
    const nf = by.get('Nifty 50'); if (!nf) return;
    const open = L.market_open, up = nf.chg_pct >= 0;
    const verb = open ? (up ? 'is up' : 'is down') : (up ? 'closes up' : 'closes down');
    let h = `Nifty ${verb} ${p(nf.chg_pct)} at ${n(nf.last)}`;
    const st = L.straddles && L.straddles.NIFTY && L.straddles.NIFTY.expiries && L.straddles.NIFTY.expiries[0];
    if (st && st.prev_close) {
      const c = (st.value / st.prev_close - 1) * 100;
      if (Math.abs(c) >= 5) h += `; ${st.dte <= 2 ? 'expiry-week' : 'weekly'} straddle ${c < 0 ? 'sheds' : 'jumps'} ${Math.abs(c).toFixed(0)}%`;
    }
    const bits = [];
    const stocks = L.nifty50 || [];
    if (stocks.length) {
      const adv = stocks.filter((s) => s.chg_pct > 0).length;
      const top = [...stocks].sort((a, b) => b.chg_pct - a.chg_pct)[0], bot = [...stocks].sort((a, b) => a.chg_pct - b.chg_pct)[0];
      bits.push(`${adv} of ${stocks.length} Nifty stocks ${open ? 'are' : 'were'} higher; ${top.name.replace(/ Ltd\.?$/, '')} led (+${top.chg_pct.toFixed(1)}%) and ${bot.name.replace(/ Ltd\.?$/, '')} lagged (${bot.chg_pct.toFixed(1)}%).`);
    }
    const bk = by.get('Nifty Bank'), vx = by.get('India VIX');
    const tail = [];
    if (bk) tail.push(`Bank Nifty ${bk.chg_pct >= 0 ? 'gained' : 'lost'} ${p(bk.chg_pct)}`);
    if (vx) tail.push(`India VIX ${vx.chg_pct >= 0 ? 'rose' : 'eased'} to ${n(vx.last)}`);
    if (st) tail.push(`the ${st.strike.toLocaleString('en-IN')} straddle for ${new Date(st.expiry + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })} trades at ₹${n(st.value)}`);
    if (tail.length) bits.push(tail.join(', ').replace(/^./, (c) => c.toUpperCase()) + '.');
    let box = $('.ed-lead');
    if (!box) { box = mk('div', 'ed-lead'); const ov = $('.page[data-page="overview"]'); if (!ov) return; ov.prepend(box); }
    const t = new Date(L.updated);
    box.replaceChildren(mk('span', 'kicker', open ? 'Markets · live' : 'Markets · close'), mk('h1', null, h), mk('p', null, bits.join(' ')),
      mk('span', 'by', `MarketPulse desk · written automatically from exchange data · ${t.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })} IST`));
  }
  document.addEventListener('mp:live', (e) => { try { lead(e.detail); } catch (err) { console.warn('lead', err); } });
})();
