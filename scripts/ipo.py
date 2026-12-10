#!/usr/bin/env python3
"""IPOs open now, upcoming, and closed-but-not-yet-listed, with grey market premium (GMP), for the IPO page.

  python3 scripts/ipo.py OUT_DIR [PREV_HIST.json] [--html saved_page.html]

Source: Investorgain's live IPO GMP report (https://www.investorgain.com/report/live-ipo-gmp/331/), mainboard + SME.
GMP is an unofficial grey-market quote collected by that site, not exchange data.
Writes OUT_DIR/ipo.json (current list) and OUT_DIR/ipo_hist.json ({id: [[ISO time IST, gmp], ...]}, GMP changes over time,
carried forward from PREV_HIST so the page can draw how each IPO's GMP moved).
"""
import datetime as dt, html, json, os, re, sys, time, urllib.error, urllib.parse, urllib.request

URL = "https://www.investorgain.com/report/ipo-gmp-live/331/"
SITE = "https://www.investorgain.com"
UA = {"User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
      "Accept": "text/html,application/xhtml+xml", "Accept-Language": "en-IN,en;q=0.9"}
IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
STATUS = {"O": "open", "CT": "closing", "U": "upcoming", "C": "closed", "LP": "listed", "LN": "listed"}
KEEP = {"open", "closing", "upcoming", "closed"}


def fetch(url=URL, tries=4):
    for i in range(tries):
        try:
            u = url
            for _ in range(4):   # follow redirects by hand: older Pythons do not follow 308
                try:
                    with urllib.request.urlopen(urllib.request.Request(u, headers=UA), timeout=60) as r:
                        return r.read().decode("utf-8", "replace")
                except urllib.error.HTTPError as e:
                    if e.code in (301, 302, 303, 307, 308) and e.headers.get("Location"): u = urllib.parse.urljoin(u, e.headers["Location"]); continue
                    raise
            raise RuntimeError("too many redirects")
        except Exception as e:
            print("fetch failed:", url, e, flush=True); time.sleep(10 * (i + 1))
    if url == URL: sys.exit("could not fetch the GMP page")
    return None


def flight(page):
    """Next.js pages carry their data in self.__next_f.push chunks; join and unescape them."""
    chunks = re.findall(r'self\.__next_f\.push\(\[1,"(.*?)"\]\)</script>', page, re.S)
    return "".join(json.loads('"' + c + '"') for c in chunks)


def table(page):
    """The report table is embedded in the flight data as reportTableData."""
    txt = flight(page)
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


def f(v):
    try: return float(str(v).replace(",", ""))
    except (TypeError, ValueError): return None


def detail(page):
    """Reservation by category, day-by-day subscription by category, and issue facts from an IPO's detail page."""
    txt = flight(page)
    dec = json.JSONDecoder()
    k = txt.find('"ig_ipo_id"')
    if k < 0: return None
    D = None
    j = k
    while j > 0 and k - j < 60000:   # walk back to the '{' that opens the IPO record
        j = txt.rfind("{", 0, j)
        try:
            o, _ = dec.raw_decode(txt[j:])
            if isinstance(o, dict) and "ig_ipo_id" in o: D = o; break
        except ValueError: pass
    if not D: return None
    i = txt.find('"ipoBiddingData"')
    bids = []
    if i >= 0:
        try: bids, _ = dec.raw_decode(txt[txt.index("[", i):])
        except ValueError: bids = []
    hi = f(D.get("issue_price_final")) or f(D.get("issue_price_upper")) or f(D.get("max_price_to_display"))
    lo = f(D.get("issue_price_lower"))
    res = []
    for key, label in [("anchor_investor", "Anchor investors"), ("qib_ex_anchor", "QIB (institutions)"), ("nii", "NII (HNI)"),
                       ("big_nii", "bNII (above ₹10 lakh)"), ("small_nii", "sNII (₹2–10 lakh)"), ("rii", "Retail (up to ₹2 lakh)"),
                       ("emp", "Employees"), ("shareholders", "Shareholders"), ("market_maker", "Market maker"), ("others", "Others")]:
        n = f(D.get("shares_offered_" + key))
        if key == "qib_ex_anchor" and not n: n = f(D.get("shares_offered_qib"))
        if n: res.append({"k": key, "label": label, "shares": int(n)})
    tot = f(D.get("shares_offered_total")) or f(D.get("issue_size_in_shares"))
    subs = []
    for b in bids:
        if not isinstance(b, dict) or str(b.get("tsb_ipo_id")) != str(D.get("ig_ipo_id")) or b.get("total") in (None, ""): continue
        subs.append({"when": b.get("bid_date"), "qib": f(b.get("qib")), "nii": f(b.get("nii")), "bnii": f(b.get("nii_big")), "snii": f(b.get("nii_small")),
                     "rii": f(b.get("rii")), "emp": f(b.get("emp")), "sh": f(b.get("shareholder")), "other": f(b.get("other")), "total": f(b.get("total")),
                     "bid_cr": f(b.get("total_bid_amt")),
                     "bid": {"qib": f(b.get("qib_shares_bid_for")), "nii": f(b.get("nii_shares_bid_for")), "big_nii": f(b.get("nii_shares_bid_for_big")),
                             "small_nii": f(b.get("nii_shares_bid_for_small")), "rii": f(b.get("rii_shares_bid_for")), "emp": f(b.get("emp_shares_bid_for")),
                             "shareholders": f(b.get("shareholder_shares_bid")), "others": f(b.get("other_shares_bid_for")), "total": f(b.get("total_shares_bid_for"))}})
    day = lambda v: (v or "")[:10] or None
    clean = lambda v: text(v) if v else None
    return {
        "company": D.get("company_name"), "sector": D.get("company_sector"), "city": D.get("city_name"),
        "band": [lo, hi], "face": f(D.get("face_value")), "listing_at": D.get("ipo_listing_at"),
        "fresh_cr": round(f(D.get("issue_size_fresh_in_amt")) / 1e7, 2) if f(D.get("issue_size_fresh_in_amt")) else 0,
        "ofs_cr": round(f(D.get("issue_size_ofs_in_amt")) / 1e7, 2) if f(D.get("issue_size_ofs_in_amt")) else 0,
        "shares_total": int(tot) if tot else None, "res": res,
        "min_retail": clean(D.get("min_order_qty")), "max_retail": clean(D.get("max_retail_qty")),
        "min_snii": clean(D.get("min_hni_qty")), "min_bnii": clean(D.get("min_bhni_qty")),
        "emp_discount": f(D.get("discount_employee")), "retail_discount": f(D.get("discount_retail")),
        "promoter_pre": f(D.get("promoter_shareholding_pre_issue")), "promoter_post": f(D.get("promoter_shareholding_post_issue")),
        "mcap_cr": f(D.get("market_cap")), "pe_post": f(D.get("post_pe_ratio")), "pb": f(D.get("price_to_book_value")),
        "roe": f(D.get("kpi_roe")), "debt_equity": f(D.get("kpi_debt_equity")),
        "anchor_date": day(D.get("timetable_anchor_bid_dt")), "refund": day(D.get("timetable_refunds_dt")), "credit": day(D.get("timetable_share_credit_dt")),
        "rhp": D.get("prospectus_rhp") or D.get("prospectus_drhp") or None, "nse": D.get("nse_symbol") or None, "bse": D.get("bse_scripcode") or None,
        "subs": subs,
    }


def details(rows, prev_rows):
    """Detail pages: every run for open IPOs, otherwise reused for up to 6 hours. ~1 request a second."""
    old = {r["id"]: r for r in prev_rows}
    now = time.time(); n = 0
    for x in rows:
        p = old.get(x["id"]) or {}
        fresh = p.get("d") and now - p.get("d_at", 0) < 6 * 3600 and x["status"] not in ("open", "closing")
        if fresh: x["d"], x["d_at"] = p["d"], p["d_at"]; continue
        page = fetch(x["url"], tries=2) if x["url"].startswith(SITE + "/") else None
        d = None
        if page:
            try: d = detail(page)
            except Exception as e: print("detail parse failed:", x["name"], e, flush=True)
        if d: x["d"], x["d_at"] = d, int(now); n += 1
        elif p.get("d"): x["d"], x["d_at"] = p["d"], p.get("d_at", 0)
        time.sleep(1)
    for x in rows:   # minimum application from the detail page (SME IPOs need 2 lots)
        m = re.match(r"\s*([\d,]+)\s*shares\s*\((\d+)\s*lots?\)", ((x.get("d") or {}).get("min_retail") or ""))
        if m and x["price"]:
            x["min_shares"], x["min_lots"] = int(m.group(1).replace(",", "")), int(m.group(2))
            x["min_inv"] = round(x["min_shares"] * x["price"])
    print(f"details: {n} fetched", flush=True)


def main():
    a = [x for x in sys.argv[1:] if not x.startswith("--")]
    out = a[0]; prev = a[1] if len(a) > 1 else None
    page = open(sys.argv[sys.argv.index("--html") + 1]).read() if "--html" in sys.argv else fetch()
    rows = [x for x in (row(r) for r in table(page)) if x and x["id"] and x["name"]]
    if not rows: sys.exit("no IPO rows parsed")
    now = dt.datetime.now(IST)
    order = {"closing": 0, "open": 1, "upcoming": 2, "closed": 3}
    rows.sort(key=lambda x: (order[x["status"]], x["close"] or x["open"] or "9999", x["name"]))

    prev_rows = []
    pj = os.path.join(os.path.dirname(prev), "prev_ipo.json") if prev else None
    if pj and os.path.exists(pj):
        try: prev_rows = json.load(open(pj)).get("rows", [])
        except ValueError: prev_rows = []
    if "--no-details" not in sys.argv: details(rows, prev_rows)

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
