/* Design previews: a small switcher to hop between the three designs and the current site, keeping the page you're on. */
(function () {
  'use strict';
  const here = (document.documentElement.className.match(/v-(\w+)/) || [])[1];
  const box = document.createElement('div');
  box.className = 'pv-switch';
  box.setAttribute('role', 'navigation');
  box.setAttribute('aria-label', 'Design previews');
  const items = [['classic', 'Classic'], ['terminal', 'Terminal'], ['glass', 'Glass'], ['editorial', 'Editorial'], ['', 'Live site']];
  const lab = document.createElement('span'); lab.textContent = 'Preview'; box.append(lab);
  items.forEach(([k, t]) => {
    const a = document.createElement('a');
    a.textContent = t;
    a.href = (k ? '../' + k + '/' : '../../') + location.hash;
    if (k === here) a.setAttribute('aria-current', 'true');
    a.addEventListener('click', () => { a.href = (k ? '../' + k + '/' : '../../') + location.hash; });
    box.append(a);
  });
  const x = document.createElement('button'); x.type = 'button'; x.textContent = '×'; x.setAttribute('aria-label', 'Hide preview switcher');
  x.addEventListener('click', () => box.remove()); box.append(x);
  const css = document.createElement('style');
  css.textContent = `.pv-switch{position:fixed;z-index:60;right:12px;bottom:12px;display:flex;align-items:center;gap:2px;padding:4px;border-radius:999px;background:#111;color:#fff;font:500 12px/1 system-ui,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.35);max-width:calc(100vw - 24px);overflow-x:auto}
.pv-switch span{padding:0 8px;opacity:.6;text-transform:uppercase;letter-spacing:.08em;font-size:10px}
.pv-switch a{color:#fff;text-decoration:none;padding:7px 10px;border-radius:999px;white-space:nowrap}
.pv-switch a[aria-current]{background:#fff;color:#111;font-weight:700}
.pv-switch button{border:0;background:none;color:#fff;opacity:.6;cursor:pointer;padding:4px 8px;font-size:16px}
@media (max-width:720px){.v-glass .pv-switch{bottom:88px}}`;
  document.head.append(css);
  document.body.append(box);
})();
