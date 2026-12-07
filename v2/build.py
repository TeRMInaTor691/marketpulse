#!/usr/bin/env python3
"""Build the site's pages from ONE template, v2/base.html (edit page content there, never in index.html).

  python3 v2/build.py              # rebuild everything with the current live design (from v2/LIVE_DESIGN)
  python3 v2/build.py glass        # switch the live site to another design: classic | terminal | glass | editorial

Outputs:
  index.html             the public site, in the chosen design
  v2/<name>/index.html   a preview of every design (with a switcher at the bottom right), so any can be tried at any time
Each design = assets/style.css (shared base) + v2/<name>/theme.css + v2/<name>/extra.js. All share assets/app.js and data/.
"""
import os, re, sys
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
V2 = os.path.join(ROOT, "v2")
NAMES = {"classic": "Classic", "terminal": "Trading terminal", "glass": "Modern glass", "editorial": "Editorial"}
cfg = os.path.join(V2, "LIVE_DESIGN")
live = sys.argv[1] if len(sys.argv) > 1 else open(cfg).read().strip()
if live not in NAMES:
    sys.exit(f"unknown design {live!r}; choose from {', '.join(NAMES)}")
open(cfg, "w").write(live + "\n")
src = open(os.path.join(V2, "base.html")).read()


def page(name, preview):
    v = str(int(max(os.path.getmtime(os.path.join(V2, name, f)) for f in ("theme.css", "extra.js"))))
    pre = "../../" if preview else ""          # previews live two folders down
    here = "" if preview else f"v2/{name}/"    # where the design's own files are, relative to the page
    h = src
    if preview:
        h = h.replace('href="assets/', 'href="../../assets/').replace('src="assets/', 'src="../../assets/').replace('href="favicon.svg"', 'href="../../favicon.svg"')
    h = h.replace('<html lang="en">', f'<html lang="en" class="v-{name}">', 1)
    h = re.sub(r'(<link rel="stylesheet" href="[./]*assets/style\.css[^"]*">)', lambda m: m.group(1) + f'\n<link rel="stylesheet" href="{here}theme.css?v={v}">', h, count=1)
    tail = f'<script src="{here}extra.js?v={v}"></script>\n'
    if preview:
        h = h.replace(f'<script src="{pre}assets/vendor/d3.min.js', f'<script>window.MP_BASE = "{pre}";</script>\n<script src="{pre}assets/vendor/d3.min.js', 1)
        tail += f'<script src="../common.js?v={v}"></script>\n'
        h = h.replace('<title>MarketPulse</title>', f'<title>MarketPulse · {NAMES[name]} preview</title>\n<meta name="robots" content="noindex">', 1)
    return h.replace('</body>', tail + '</body>', 1)


for name in NAMES:
    open(os.path.join(V2, name, "index.html"), "w").write(page(name, True))
open(os.path.join(ROOT, "index.html"), "w").write(page(live, False))
print(f"live site: {live}; previews: {', '.join(NAMES)}")
