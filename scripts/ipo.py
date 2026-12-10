#!/usr/bin/env python3
"""IPOs open now, upcoming, and closed-but-not-yet-listed, with grey market premium (GMP), for the IPO page.

  python3 scripts/ipo.py OUT_DIR [PREV_HIST.json] [--html saved_page.html]

Source: Investorgain's live IPO GMP report (https://www.investorgain.com/report/live-ipo-gmp/331/), mainboard + SME.
GMP is an unofficial grey-market quote collected by that site, not exchange data.
Writes OUT_DIR/ipo.json (current list) and OUT_DIR/ipo_hist.json ({id: [[ISO time IST, gmp], ...]}, GMP changes over time,
carried forward from PREV_HIST so the page can draw how each IPO's GMP moved).
"""
import datetime as dt, html, json, os, re, sys, time, urllib.request

URL = "https://www.investorgain.com/report/live-ipo-gmp/331/"
SITE = "https://www.investorgain.com"
UA = {"User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
      "Accept": "text/html,application/xhtml+xml", "Accept-Language": "en-IN,en;q=0.9"}
IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
STATUS = {"O": "open", "CT": "closing", "U": "upcoming", "C": "closed", "LP": "listed", "LN": "listed"}
KEEP = {"open", "closing", "upcoming", "closed"}


def fetch():
    for i in range(4):
        try:
            with urllib.request.urlopen(urllib.request.Request(URL, headers=UA), timeout=60) as r:
                return r.read().decode("utf-8", "replace")
        except Exception as e:
            print("fetch failed:", e, flush=True); time.sleep(10 * (i + 1))
    sys.exit("could not fetch the GMP page")


def table(page):
    """The report table is embedded in the Next.js flight data (self.__next_f.push chunks) as reportTableData."""
    chunks = re.findall(r'self\.__next_f\.push\(\[1,"(.*?)"\]\)</script>', page, re.S)
    txt = "".join(json.loads('"' + c + '"') for c in chunks)
    i = txt.find('"reportTableData"')
    if i < 0: sys.exit("reportTableData not found: page layout changed")
    rows, _ = json.JSONDecoder().raw_decode(txt[txt.index("[", i):])
    return rows


def text(h): return " ".join(html.unescape(re.sub(r"<[^>]+>", " ", h or "")).split())


def num(s):
    m = re.search(r"-?\d[\d,]*\.?\d*", s or "")
    return float(m.group().replace(",", "")) if m else None


def row(r):
    st = STATUS.get(r.get("~ipo_status1"))
    if st not in KEEP: return None
    g = text(r.get("GMP"))                                   # "₹ 35 (27.56%) 25.50 ↓ / 35 ↑"  or  "₹ -- (0.00%) 0 ↓ / 0 ↑"
    m = re.match(r"₹\s*(--|-?[\d.,]+)\s*\((-?[\d.]+|-)%\)\s*(-?[\d.,]+)\s*↓\s*/\s*(-?[\d.,]+)\s*↑", g)
    gmp = None if not m or m.group(1) == "--" else num(m.group(1))
    lo, hi = (num(m.group(3)), num(m.group(4))) if m else (None, None)
    badges = re.findall(r'<span class="badge[^"]*">([^<]*)</span>', r.get("Name") or "")
    sme = r.get("~ipo_category1") == "SME"
    exch = next((b for b in badges if "SME" in b), "SME") if sme else "Mainboard"
    price = num(text(r.get("Price (₹)")))
    lot = num(r.get("Lot"))
    sub = r.get("Sub") or ""
    return {
        "id": r.get("~id"), "name": r.get("~ipo_name"), "kind": "SME" if sme else "Mainboard", "exch": exch, "status": st,
        "price": price, "lot": int(lot) if lot else None, "min_inv": round(price * lot) if price and lot else None,
        "size_cr": num(text(r.get("IPO Size")).replace("₹", "")), "pe": num(text(r.get("~P/E"))),
        "gmp": gmp, "gmp_pct": round(gmp / price * 100, 2) if gmp is not None and price else None,
        "gmp_lo": lo if (lo or hi) else None, "gmp_hi": hi if (lo or hi) else None,
        "est_listing": round(price + gmp, 2) if gmp is not None and price else None,
        "sub": num(sub) if re.search(r"\d", sub) else None,
        "open": r.get("~Srt_Open") or None, "close": r.get("~Srt_Close") or None,
        "allot": r.get("~Srt_BoA_Dt") or None, "listing": r.get("~Str_Listing") or None,
        "anchor": "✅" in (r.get("Anchor") or ""), "gmp_updated": text(r.get("Updated-On")) or None,
        "url": SITE + (r.get("~urlrewrite_folder_name") or ""),
    }


def main():
    a = [x for x in sys.argv[1:] if not x.startswith("--")]
    out = a[0]; prev = a[1] if len(a) > 1 else None
    page = open(sys.argv[sys.argv.index("--html") + 1]).read() if "--html" in sys.argv else fetch()
    rows = [x for x in (row(r) for r in table(page)) if x and x["id"] and x["name"]]
    if not rows: sys.exit("no IPO rows parsed")
    now = dt.datetime.now(IST)
    order = {"closing": 0, "open": 1, "upcoming": 2, "closed": 3}
    rows.sort(key=lambda x: (order[x["status"]], x["close"] or x["open"] or "9999", x["name"]))

    hist = {}
    if prev and os.path.exists(prev):
        try: hist = json.load(open(prev))
        except ValueError: hist = {}
    stamp = now.strftime("%Y-%m-%dT%H:%M")
    for x in rows:
        if x["gmp"] is None: continue
        h = hist.setdefault(str(x["id"]), [])
        if not h or h[-1][1] != x["gmp"]: h.append([stamp, x["gmp"]])
    live = {str(x["id"]) for x in rows}
    cutoff = (now - dt.timedelta(days=45)).strftime("%Y-%m-%d")
    hist = {k: v for k, v in hist.items() if k in live or (v and v[-1][0][:10] >= cutoff)}

    os.makedirs(out, exist_ok=True)
    json.dump({"updated": now.isoformat(timespec="minutes"), "source": URL, "rows": rows}, open(os.path.join(out, "ipo.json"), "w"), ensure_ascii=False, separators=(",", ":"))
    json.dump(hist, open(os.path.join(out, "ipo_hist.json"), "w"), separators=(",", ":"))
    c = {s: sum(x["status"] == s for x in rows) for s in order}
    print(f"ipo: {len(rows)} rows {c}")


if __name__ == "__main__":
    main()
