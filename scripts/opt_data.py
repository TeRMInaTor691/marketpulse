#!/usr/bin/env python3
"""Nifty + Bank Nifty option chains (end of day) for the Backtest page's Options mode.

  python3 scripts/opt_data.py                      # last 10 calendar days (nightly)
  python3 scripts/opt_data.py 2016-01-01 [END]     # backfill; resumable, stops after $BUDGET_MIN minutes (default 50)

Source: NSE F&O bhavcopy, archives.nseindia.com (old format until 2024-07-05, new from 2024-07-08). Files before 2016 403.
Writes data/opt/<U>/<YYYY>.json:
  {"u": "NIFTY", "y": 2023, "days": {"2023-01-02": {"s": spot, "f": near-month future, "lot": 50,
       "x": {"2023-01-05": [[strike, ce, pe, ce_contracts, pe_contracts], ...]}}}}
ce/pe = NSE settlement price (theoretical for untraded strikes); on expiry day the intrinsic value vs the index close. null if absent.
Kept: expiries within 70 days, strikes within ±12% of spot where either side traded or has open interest.
data/opt/index.json lists the years per underlying; data/opt/missing.json remembers holidays (403/404).
"""
import csv, datetime as dt, io, json, os, sys, time, urllib.error, urllib.request, zipfile
from concurrent.futures import ThreadPoolExecutor

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "opt")
NEW = dt.date(2024, 7, 8)
UNDER = {"NIFTY": "nifty50", "BANKNIFTY": "banknifty"}   # -> data/bt/<id>.json for spot closes
MAX_DAYS, BAND = 70, 0.12
UA = {"User-Agent": "Mozilla/5.0 (compatible; marketpulse-data)"}


def url(d):
    if d >= NEW:
        return f"https://archives.nseindia.com/content/fo/BhavCopy_NSE_FO_0_0_0_{d:%Y%m%d}_F_0000.csv.zip"
    mon = f"{d:%b}".upper()
    return f"https://archives.nseindia.com/content/historical/DERIVATIVES/{d:%Y}/{mon}/fo{d:%d}{mon}{d:%Y}bhav.csv.zip"


def fnum(v):
    try: return float(v)
    except (TypeError, ValueError): return 0.0


def parse(d, data):
    """-> {U: {"fut": [(expiry, close, lot)], "opt": [(expiry, strike, CE|PE, price, contracts, oi, under)]}}"""
    z = zipfile.ZipFile(io.BytesIO(data))
    out = {u: {"fut": [], "opt": []} for u in UNDER}
    for r in csv.DictReader(io.TextIOWrapper(z.open(z.namelist()[0]), encoding="utf-8", errors="ignore")):
        if d >= NEW:
            u = r.get("TckrSymb")
            if u not in UNDER or r.get("FinInstrmTp") not in ("IDO", "IDF"): continue
            lot = fnum(r.get("NewBrdLotQty"))
            px = fnum(r.get("SttlmPric")) or fnum(r.get("ClsPric"))
            vol = fnum(r.get("TtlTradgVol")); con = vol / lot if lot else vol
            if r["FinInstrmTp"] == "IDF":
                out[u]["fut"].append((r["XpryDt"][:10], px, lot))
            else:
                out[u]["opt"].append((r["XpryDt"][:10], fnum(r["StrkPric"]), r["OptnTp"], px, con, fnum(r.get("OpnIntrst")), fnum(r.get("UndrlygPric"))))
        else:
            r = {k.strip(): (v or "").strip() for k, v in r.items() if k}
            u = r.get("SYMBOL")
            if u not in UNDER or r.get("INSTRUMENT") not in ("OPTIDX", "FUTIDX"): continue
            exp = dt.datetime.strptime(r["EXPIRY_DT"], "%d-%b-%Y").date().isoformat()
            px = fnum(r.get("SETTLE_PR")) or fnum(r.get("CLOSE"))
            con = fnum(r.get("CONTRACTS"))
            if r["INSTRUMENT"] == "FUTIDX":
                # lot size is not in the old file: turnover / (contracts x price)
                val = fnum(r.get("VAL_INLAKH")) * 1e5
                step = 25 if u == "NIFTY" else 5   # every Nifty lot size has been a multiple of 25; volatile days skew this estimate
                lot = round(val / (con * px) / step) * step if con and px else 0
                out[u]["fut"].append((exp, px, lot))
            else:
                out[u]["opt"].append((exp, fnum(r["STRIKE_PR"]), r["OPTION_TYP"], px, con, fnum(r.get("OPEN_INT")), 0.0))
    return out


def get(d):
    for attempt in range(4):
        try:
            with urllib.request.urlopen(urllib.request.Request(url(d), headers=UA), timeout=60) as r:
                return d, r.read()
        except urllib.error.HTTPError as e:
            if e.code in (403, 404): return d, None
            time.sleep(5 * (attempt + 1))
        except Exception:
            time.sleep(5 * (attempt + 1))
    return d, "ERROR"


def spots(u):
    try: return {r[0]: r[4] for r in json.load(open(os.path.join(ROOT, "data", "bt", UNDER[u] + ".json")))["rows"]}
    except (OSError, ValueError): return {}


def day_record(d, P, spot):
    if not P["opt"]: return None
    futs = sorted(f for f in P["fut"] if f[0] >= d.isoformat())
    fut = futs[0][1] if futs else None
    lot = next((f[2] for f in futs if f[2]), 0)
    und = next((o[6] for o in P["opt"] if o[6]), 0)
    s = und or spot or fut
    if not s: return None
    x = {}
    for exp, k, t, px, con, oi, _ in P["opt"]:
        if (dt.date.fromisoformat(exp) - d).days > MAX_DAYS or abs(k / s - 1) > BAND: continue
        row = x.setdefault(exp, {}).setdefault(k, [k, None, None, 0, 0, False])
        i = 1 if t == "CE" else 2
        if exp == d.isoformat():   # expiry day: NSE settles at intrinsic value vs the index close (files carry 0 or the index level here)
            px = max(0.0, s - k) if t == "CE" else max(0.0, k - s)
        row[i] = round(px, 2); row[i + 2] = int(round(con))
        if con > 0 or oi > 0: row[5] = True
    xs = {e: [r[:5] for _, r in sorted(v.items()) if r[5]] for e, v in sorted(x.items())}
    xs = {e: v for e, v in xs.items() if v}
    return {"s": round(s, 2), "f": round(fut, 2) if fut else None, "lot": int(lot), "x": xs}


def main():
    a = sys.argv[1:]
    today = dt.date.today()
    start = dt.date.fromisoformat(a[0]) if a else today - dt.timedelta(days=10)
    end = dt.date.fromisoformat(a[1]) if len(a) > 1 else today
    deadline = time.time() + 60 * float(os.environ.get("BUDGET_MIN", "50"))
    os.makedirs(OUT, exist_ok=True)
    mpath = os.path.join(OUT, "missing.json")
    missing = set(json.load(open(mpath))) if os.path.exists(mpath) else set()
    years, have = {}, {}

    def year(u, y):
        k = (u, y)
        if k not in years:
            p = os.path.join(OUT, u, f"{y}.json")
            years[k] = json.load(open(p)) if os.path.exists(p) else {"u": u, "y": y, "days": {}}
        return years[k]

    def save():
        for (u, y), obj in years.items():
            os.makedirs(os.path.join(OUT, u), exist_ok=True)
            obj["days"] = dict(sorted(obj["days"].items()))
            p = os.path.join(OUT, u, f"{y}.json")
            with open(p + ".tmp", "w") as f: json.dump(obj, f, separators=(",", ":"))
            os.replace(p + ".tmp", p)
        json.dump(sorted(missing), open(mpath, "w"))
        idx = {u: sorted(int(f[:4]) for f in os.listdir(os.path.join(OUT, u)) if f.endswith(".json")) for u in UNDER if os.path.isdir(os.path.join(OUT, u))}
        first_last = {}
        for u, ys in idx.items():
            if not ys: continue
            lo = json.load(open(os.path.join(OUT, u, f"{ys[0]}.json")))["days"]; hi = json.load(open(os.path.join(OUT, u, f"{ys[-1]}.json")))["days"]
            first_last[u] = [min(lo), max(hi)] if lo and hi else None
        json.dump({"generated": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"), "years": idx, "range": first_last}, open(os.path.join(OUT, "index.json"), "w"), separators=(",", ":"))

    recent = today - dt.timedelta(days=10)
    days = [start + dt.timedelta(n) for n in range((end - start).days + 1)]
    todo = []
    for d in days:
        if d.weekday() >= 5 or d.isoformat() in missing and d < recent: continue
        if d < recent and all(d.isoformat() in year(u, d.year)["days"] for u in UNDER): continue
        todo.append(d)
    print(f"{len(todo)} days to fetch", flush=True)
    sp = {u: spots(u) for u in UNDER}
    n = 0
    with ThreadPoolExecutor(3) as ex:
        for i in range(0, len(todo), 30):
            if time.time() > deadline: print("time budget used; re-run to continue"); break
            for d, data in ex.map(get, todo[i:i + 30]):
                if data is None: missing.add(d.isoformat()); continue
                if data == "ERROR": print(d, "ERROR", flush=True); continue
                try: P = parse(d, data)
                except Exception as e: print(d, "parse error", e, flush=True); continue
                for u in UNDER:
                    rec = day_record(d, P[u], sp[u].get(d.isoformat()))
                    if rec: year(u, d.year)["days"][d.isoformat()] = rec
                n += 1
            save()
            print(f"…{todo[min(i + 29, len(todo) - 1)]} ({n} files)", flush=True)
    save()
    print("done", n, "files")


if __name__ == "__main__":
    main()
