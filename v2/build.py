#!/usr/bin/env python3
"""Build the three design previews (v2/<name>/index.html) from the main index.html, so every page and fix carries over.
Each preview = the main page + ../../assets (shared app.js, data) + its own theme.css and extra.js. Run: python3 v2/build.py"""
import os, re
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
src = open(os.path.join(root, "index.html")).read()
NAMES = {"terminal": "Trading terminal", "glass": "Modern glass", "editorial": "Editorial"}
for name, label in NAMES.items():
    h = src
    h = h.replace('href="assets/', 'href="../../assets/').replace('src="assets/', 'src="../../assets/').replace('href="favicon.svg"', 'href="../../favicon.svg"')
    h = h.replace('<html lang="en">', f'<html lang="en" class="v-{name}">')
    v = str(int(os.path.getmtime(os.path.join(root, "v2", name, "theme.css"))))
    h = re.sub(r'(<link rel="stylesheet" href="\.\./\.\./assets/style\.css[^"]*">)',
               lambda m: m.group(1) + f'\n<link rel="stylesheet" href="theme.css?v={v}">', h)
    h = h.replace('<script src="../../assets/vendor/d3.min.js',
                  f'<script>window.MP_BASE = "../../";</script>\n<script src="../../assets/vendor/d3.min.js')
    h = h.replace('</body>', f'<script src="extra.js?v={v}"></script>\n<script src="../common.js?v={v}"></script>\n</body>')
    h = h.replace('<title>MarketPulse</title>', f'<title>MarketPulse · {label} preview</title>\n<meta name="robots" content="noindex">')
    open(os.path.join(root, "v2", name, "index.html"), "w").write(h)
    print("built", name)
