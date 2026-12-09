#!/usr/bin/env python3
"""Daily OHLC for the Backtest page: data/bt/<id>.json + data/bt/index.json.

  python3 scripts/bt_data.py                      # top up every series (indices from Yahoo, MCX from Angel One)
  python3 scripts/bt_data.py --seed-mcx DIR       # one-off: load DIR/<SYMBOL>.csv (Kite continuous, date,open,high,low,close,volume,oi)

Each series file: {"id","name","kind","rows":[[date,o,h,l,c],...],"rolls":[dates]}.
MCX series are front-month futures, NOT back-adjusted; "rolls" lists the first day on a new contract so the
browser can back-adjust (it removes the price gap at each roll). Stdlib only. Angel needs the ANGEL_* env vars
(same as straddle.py); without them MCX is skipped and the indices still update.
"""
import csv, datetime as dt, json, os, sys, time, urllib.error, urllib.parse, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "bt")
UA = {"User-Agent": "Mozilla/5.0"}

INDICES = [  # id, name, yahoo symbol
    ("nifty50", "Nifty 50", "^NSEI"),
    ("banknifty", "Nifty Bank", "^NSEBANK"),
    ("sensex", "Sensex", "^BSESN"),
    ("finnifty", "Nifty Financial Services", "NIFTY_FIN_SERVICE.NS"),
    ("next50", "Nifty Next 50", "^NSMIDCP"),
    ("nifty100", "Nifty 100", "^CNX100"),
    ("nifty200", "Nifty 200", "^CNX200"),
    ("nifty500", "Nifty 500", "^CRSLDX"),
    ("midcap150", "Nifty Midcap 150", "NIFTYMIDCAP150.NS"),
    ("smallcap250", "Nifty Smallcap 250", "NIFTYSMLCAP250.NS"),
    ("it", "Nifty IT", "^CNXIT"),
    ("auto", "Nifty Auto", "^CNXAUTO"),
    ("fmcg", "Nifty FMCG", "^CNXFMCG"),
    ("pharma", "Nifty Pharma", "^CNXPHARMA"),
    ("metal", "Nifty Metal", "^CNXMETAL"),
    ("realty", "Nifty Realty", "^CNXREALTY"),
    ("energy", "Nifty Energy", "^CNXENERGY"),
    ("psubank", "Nifty PSU Bank", "^CNXPSUBANK"),
    ("infra", "Nifty Infrastructure", "^CNXINFRA"),
    ("pse", "Nifty PSE", "^CNXPSE"),
    ("mnc", "Nifty MNC", "^CNXMNC"),
    ("consumption", "Nifty India Consumption", "^CNXCONSUM"),
]
# id, name, Angel/MCX symbol, rupees per 1 point of price for one lot
MCX = [
    ("gold", "Gold (MCX)", "GOLD", 100),
    ("silver", "Silver (MCX)", "SILVER", 30),
    ("crudeoil", "Crude oil (MCX)", "CRUDEOIL", 100),
    ("naturalgas", "Natural gas (MCX)", "NATURALGAS", 1250),
    ("copper", "Copper (MCX)", "COPPER", 2500),
]


def path(i): return os.path.join(OUT, f"{i}.json")


def load(i):
    try: return json.load(open(path(i)))
    except (OSError, ValueError): return None


def save(obj):
    os.makedirs(OUT, exist_ok=True)
    tmp = path(obj["id"]) + ".tmp"
    with open(tmp, "w") as f: json.dump(obj, f, separators=(",", ":"))
    os.replace(tmp, path(obj["id"]))


def clean(o, h, l, c):
    """Round, and keep high/low around open/close (Kite and Yahoo both ship a few inconsistent bars)."""
    o, h, l, c = (round(float(v), 2) for v in (o, h, l, c))
    return o, max(h, o, c), min(l, o, c), c


def merge(rows, new):
    by = {r[0]: r for r in rows}
    for r in new: by[r[0]] = r
    return [by[k] for k in sorted(by)]


# ------------------------------------------------------------------ indices (Yahoo)
def yahoo(sym, start, end):
    """Daily bars between two dates, in 1-year windows (long single responses get cut off)."""
    out, a = [], start
    while a <= end:
        b = min(end, a + dt.timedelta(days=365))
        p1 = int(dt.datetime(a.year, a.month, a.day, tzinfo=dt.timezone.utc).timestamp())
        p2 = int(dt.datetime(b.year, b.month, b.day, 23, 59, tzinfo=dt.timezone.utc).timestamp())
        u = f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(sym)}?period1={p1}&period2={p2}&interval=1d"
        d = {}
        for k in range(5):
            try:
                d = json.load(urllib.request.urlopen(urllib.request.Request(u, headers=UA), timeout=30))["chart"]["result"][0]
                break
            except urllib.error.HTTPError as e:
                if e.code in (400, 404): break   # Yahoo answers 400 for a window before the index existed
                if k == 4: raise
                time.sleep(3 * (k + 1))
            except Exception:
                if k == 4: raise
                time.sleep(3 * (k + 1))
        q = (d.get("indicators") or {}).get("quote", [{}])[0]
        for t, o, h, l, c in zip(d.get("timestamp") or [], q.get("open", []), q.get("high", []), q.get("low", []), q.get("close", [])):
            if None in (o, h, l, c) or c <= 0: continue
            day = (dt.datetime.fromtimestamp(t, dt.timezone.utc) + dt.timedelta(hours=5, minutes=30)).date().isoformat()
            out.append([day, *clean(o, h, l, c)])
        a = b + dt.timedelta(days=1)
        time.sleep(0.4)
    return out


def indices():
    today = dt.date.today()
    for i, name, sym in INDICES:
        old = load(i)
        start = dt.date.fromisoformat(old["rows"][-1][0]) - dt.timedelta(days=10) if old and old.get("rows") else dt.date(2000, 1, 1)
        try:
            new = yahoo(sym, start, today)
        except Exception as e:
            print(f"{i}: Yahoo failed ({e}); kept old data", file=sys.stderr); continue
        rows = merge(old["rows"] if old else [], new)
        rows = [r for r in rows if r[1] > 0]
        # Yahoo repeats the same bar on some holidays; drop a bar identical to the previous one
        rows = [r for k, r in enumerate(rows) if k == 0 or r[1:] != rows[k - 1][1:]]
        if len(rows) < 250: print(f"{i}: only {len(rows)} rows, skipped", file=sys.stderr); continue
        save({"id": i, "name": name, "kind": "index", "src": f"Yahoo Finance {sym}", "rows": rows, "rolls": []})
        print(f"{i}: {len(rows)} rows {rows[0][0]} → {rows[-1][0]}")


# ------------------------------------------------------------------ MCX
def seed_mcx(folder):
    for i, name, sym, pv in MCX:
        rows, oi = [], []
        for r in csv.DictReader(open(os.path.join(folder, f"{sym}.csv"))):
            rows.append([r["date"], *clean(r["open"], r["high"], r["low"], r["close"])]); oi.append(float(r["oi"] or 0))
        # Kite's continuous series switches to the next contract at expiry; the new contract arrives with many
        # times the open interest of the expiring one, which marks the roll day.
        rolls = [rows[k][0] for k in range(1, len(rows)) if oi[k - 1] > 0 and oi[k] > 3 * oi[k - 1] and oi[k] > 200]
        save({"id": i, "name": name, "kind": "mcx", "point_value": pv, "src": "Kite continuous front month (to seed date), then Angel One", "rows": rows, "rolls": rolls, "contract": None})
        print(f"{i}: {len(rows)} rows, {len(rolls)} rolls")


def mcx_update():
    if not all(os.environ.get(k) for k in ("ANGEL_API_KEY", "ANGEL_CLIENT_ID", "ANGEL_PIN", "ANGEL_TOTP_SECRET")):
        print("MCX: Angel credentials not set, skipped", file=sys.stderr); return
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import straddle as A
    key, jwt = A.login()
    master = json.load(urllib.request.urlopen(urllib.request.Request(A.SCRIP, headers=UA), timeout=120))
    today = dt.date.today()
    for i, name, sym, pv in MCX:
        old = load(i)
        if not old: print(f"{i}: no seed file, skipped", file=sys.stderr); continue
        futs = []
        for s in master:
            if s.get("exch_seg") == "MCX" and s.get("name") == sym and s.get("instrumenttype") == "FUTCOM":
                try: futs.append((dt.datetime.strptime(s["expiry"], "%d%b%Y").date(), s["token"], s["symbol"]))
                except (KeyError, ValueError): pass
        futs = sorted(f for f in futs if f[0] >= today)
        if not futs: print(f"{i}: no live future found", file=sys.stderr); continue
        exp, tok, tsym = futs[0]
        last = dt.date.fromisoformat(old["rows"][-1][0])
        frm = max(last - dt.timedelta(days=5), today - dt.timedelta(days=60))
        body = {"exchange": "MCX", "symboltoken": tok, "interval": "ONE_DAY", "fromdate": f"{frm} 09:00", "todate": f"{today} 23:59"}
        hkey = os.environ.get("ANGEL_HIST_API_KEY", "").strip() or key
        c = None
        for wait in (2, 20, 45, 90):   # Angel throttles the historical API hard
            time.sleep(wait)
            try:
                c = A.post("/rest/secure/angelbroking/historical/v1/getCandleData", body, hkey, jwt) or []; break
            except RuntimeError as e:
                if not any(m in str(e) for m in ("access rate", "AB1021", "Too many")): print(f"{i}: {e}", file=sys.stderr); break
        if c is None: print(f"{i}: throttled, skipped", file=sys.stderr); continue
        new = [[str(r[0])[:10], *clean(r[1], r[2], r[3], r[4])] for r in c if r and r[4]]
        prev = old.get("contract")
        rolled = prev is not None and prev != tsym
        if prev is None or rolled:
            # first day on this contract inside the new rows: count it as a roll only for days after the last stored one
            new = [r for r in new if r[0] > old["rows"][-1][0]]
            if new and (prev is None or rolled): old["rolls"] = sorted(set(old["rolls"] + [new[0][0]]))
        old["rows"] = merge(old["rows"], new)
        old["contract"] = tsym
        save(old)
        print(f"{i}: {tsym} +{len(new)} → {old['rows'][-1][0]}")
        time.sleep(1.5)


def manifest():
    items = []
    for i, name, *_ in INDICES + MCX:
        d = load(i)
        if not d or not d.get("rows"): continue
        it = {"id": i, "name": name, "kind": d["kind"], "from": d["rows"][0][0], "to": d["rows"][-1][0], "n": len(d["rows"])}
        if d.get("point_value"): it["point_value"] = d["point_value"]
        items.append(it)
    json.dump({"generated": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"), "items": items},
              open(os.path.join(OUT, "index.json"), "w"), separators=(",", ":"))


if __name__ == "__main__":
    if len(sys.argv) > 2 and sys.argv[1] == "--seed-mcx":
        seed_mcx(sys.argv[2])
    elif len(sys.argv) > 1 and sys.argv[1] == "--mcx":
        mcx_update()
    elif len(sys.argv) > 1 and sys.argv[1] == "--indices":
        indices()
    elif len(sys.argv) == 1:
        indices(); mcx_update()
    manifest()
