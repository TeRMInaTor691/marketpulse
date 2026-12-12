#!/usr/bin/env python3
"""Daily price history (5 years, OHLC + volume) for every NSE-listed stock, for the stock chart popup.

  python3 -I scripts/px_data.py OUT_DIR        # OUT_DIR = checkout of the `px` branch (may be empty)

Universe: NSE main board (EQUITY_L.csv) + NSE SME (SME_EQUITY_L.csv) + every symbol the site's own data
mentions (highs, 200-DMA, deals, calendar, concalls, movers), so anything clickable on the site has a chart.
Source: Yahoo Finance daily bars (<SYMBOL>.NS), split/bonus-adjusted OHLC.

Each run works stalest-first within BUDGET_MIN minutes, so the first 5-year backfill spreads over a few runs:
  - no file yet         -> full 5 years (1-year windows; long single responses get cut off)
  - file exists         -> last ~10 days, appended; if the overlapping closes moved > 0.6 % (a split or
                           bonus re-adjusted history) the whole 5 years is fetched again
Writes OUT_DIR/s/<SYMBOL>.json  {s, n, u, d:[yyyymmdd], o, h, l, c, v}
       OUT_DIR/index.json       {asof, n, rows:[[symbol, name, last yyyymmdd]]}
       OUT_DIR/_state.json      {symbol: {"t": last attempt, "miss": consecutive misses}}
"""
import csv, datetime as dt, io, json, os, sys, threading, time, urllib.error, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed

OUT = sys.argv[1] if len(sys.argv) > 1 else "px"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BUDGET = float(os.environ.get("BUDGET_MIN", "40")) * 60
WORKERS = int(os.environ.get("PX_WORKERS", "6"))
YEARS = 5
UA = {"User-Agent": "Mozilla/5.0"}
T0 = time.time()
IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
TODAY = dt.datetime.now(IST).date()
os.makedirs(os.path.join(OUT, "s"), exist_ok=True)


def get(url, timeout=30):
    return urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=timeout).read()


def universe():
    names = {}
    for u in ("https://archives.nseindia.com/content/equities/EQUITY_L.csv",
              "https://archives.nseindia.com/emerge/corporates/content/SME_EQUITY_L.csv"):
        for k in range(3):
            try:
                rows = csv.DictReader(io.StringIO(get(u).decode("utf-8", "replace")))
                for r in rows:
                    r = {(a or "").strip().upper(): (b or "").strip() for a, b in r.items()}
                    s = r.get("SYMBOL")
                    if s: names[s] = r.get("NAME OF COMPANY") or r.get("NAME_OF_COMPANY") or s
                break
            except Exception as e:
                print("WARN list", u, e); time.sleep(3)
    # whatever the site itself shows (keeps working if NSE's lists are unreachable)
    D = os.path.join(ROOT, "data")
    def load(f):
        try: return json.load(open(os.path.join(D, f)))
        except Exception: return {}
    for f, key in (("highs.json", "rows"), ("dma200.json", "rows"), ("deals.json", "rows")):
        for r in load(f).get(key, []) or []:
            if r.get("symbol"): names.setdefault(r["symbol"].strip(), r.get("name") or r["symbol"])
    cal = load("calendar.json")
    for r in (cal.get("upcoming") or []) + (cal.get("declared") or []):
        if r.get("s"): names.setdefault(r["s"].strip(), r.get("n") or r["s"])
    for c in load("cc_index.json").get("companies", []) or []:
        names.setdefault(c[0].strip(), c[1])
    mv = load("market.json").get("movers") or {}
    for lst in (mv.values() if isinstance(mv, dict) else []):
        for r in lst if isinstance(lst, list) else []:
            if isinstance(r, dict) and r.get("symbol"): names.setdefault(r["symbol"].strip(), r.get("name") or r["symbol"])
    return {s: n for s, n in names.items() if s and "/" not in s}


def yahoo(sym, start, end):
    out, a = {}, start
    while a <= end:
        b = min(end, a + dt.timedelta(days=366))
        p1 = int(dt.datetime(a.year, a.month, a.day, tzinfo=dt.timezone.utc).timestamp())
        p2 = int(dt.datetime(b.year, b.month, b.day, 23, 59, tzinfo=dt.timezone.utc).timestamp())
        u = f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(sym + '.NS')}?period1={p1}&period2={p2}&interval=1d"
        d = None
        for k in range(5):
            try:
                d = json.loads(get(u))["chart"]["result"][0]; break
            except urllib.error.HTTPError as e:
                if e.code in (400, 404): d = {}; break
                time.sleep(4 * (k + 1) if e.code == 429 else 2 * (k + 1))
            except Exception:
                time.sleep(2 * (k + 1))
        if d is None: raise RuntimeError("yahoo failed")
        q = ((d.get("indicators") or {}).get("quote") or [{}])[0]
        for t, o, h, l, c, v in zip(d.get("timestamp") or [], q.get("open") or [], q.get("high") or [], q.get("low") or [], q.get("close") or [], q.get("volume") or []):
            if None in (o, h, l, c) or c <= 0: continue
            day = int((dt.datetime.fromtimestamp(t, dt.timezone.utc) + dt.timedelta(hours=5, minutes=30)).strftime("%Y%m%d"))
            r2 = lambda x: round(x, 2) if x >= 1 else round(x, 4)
            out[day] = [r2(o), r2(max(h, o, c)), r2(min(l, o, c)), r2(c), int(v or 0)]
        a = b + dt.timedelta(days=1)
        time.sleep(0.25)
    return out


def path(s): return os.path.join(OUT, "s", s + ".json")


def read(s):
    try:
        j = json.load(open(path(s)))
        return {d: [o, h, l, c, v] for d, o, h, l, c, v in zip(j["d"], j["o"], j["h"], j["l"], j["c"], j["v"])}
    except Exception:
        return None


def write(s, name, bars):
    ks = sorted(bars)
    lo = int((TODAY - dt.timedelta(days=YEARS * 366)).strftime("%Y%m%d"))
    ks = [k for k in ks if k >= lo]
    j = {"s": s, "n": name, "u": TODAY.isoformat(), "d": ks}
    for i, f in enumerate("ohlcv"): j[f] = [bars[k][i] for k in ks]
    tmp = path(s) + ".tmp"
    with open(tmp, "w") as fh: json.dump(j, fh, separators=(",", ":"))
    os.replace(tmp, path(s))
    return ks[-1] if ks else None


def update(s, name):
    old = read(s)
    full_from = TODAY - dt.timedelta(days=YEARS * 366)
    if old:
        last = max(old)
        a = dt.datetime.strptime(str(last), "%Y%m%d").date() - dt.timedelta(days=10)
        new = yahoo(s, a, TODAY)
        overlap = [d for d in new if d in old]
        moved = any(abs(new[d][3] / old[d][3] - 1) > 0.006 for d in overlap)
        if new and (moved or not overlap):
            new = yahoo(s, full_from, TODAY); kind = "refetch"
            if not new: return s, None, "empty"
            return s, write(s, name, new), kind
        old.update(new)
        return s, write(s, name, old), "append"
    new = yahoo(s, full_from, TODAY)
    if not new: return s, None, "empty"
    return s, write(s, name, new), "full"


def main():
    names = universe()
    only = os.environ.get("PX_ONLY")
    if only: names = {k: names.get(k, k) for k in only.split(",")}
    print(f"universe {len(names)} symbols")
    stf = os.path.join(OUT, "_state.json")
    try: state = json.load(open(stf))
    except Exception: state = {}
    have = {f[:-5] for f in os.listdir(os.path.join(OUT, "s")) if f.endswith(".json")}
    today = TODAY.isoformat()

    def prio(s):
        st = state.get(s, {})
        if st.get("t") == today: return (9, "")
        if st.get("miss", 0) >= 3 and st.get("t", "") > (TODAY - dt.timedelta(days=7)).isoformat(): return (8, "")  # dead symbol: weekly retry
        return (0 if s not in have else 1, st.get("t", ""))
    todo = sorted((s for s in names if prio(s)[0] < 8), key=prio)
    print(f"to do {len(todo)} (missing files {sum(s not in have for s in todo)})")
    lock = threading.Lock(); stats = {}; done = 0
    stop = threading.Event()

    def job(s):
        if stop.is_set() or time.time() - T0 > BUDGET: stop.set(); return s, None, "skipped"
        try: return update(s, names[s])
        except Exception as e: return s, None, "error " + str(e)[:60]

    with ThreadPoolExecutor(WORKERS) as ex:
        for f in as_completed([ex.submit(job, s) for s in todo]):
            s, last, kind = f.result()
            k = kind.split()[0]
            with lock:
                stats[k] = stats.get(k, 0) + 1
                if k != "skipped":
                    st = state.setdefault(s, {}); st["t"] = today
                    st["miss"] = 0 if last else st.get("miss", 0) + 1
                done += 1
                if done % 200 == 0: print(f"  {done}/{len(todo)} {stats} {int(time.time() - T0)}s", flush=True)
    json.dump(state, open(stf, "w"), separators=(",", ":"))
    rows = []
    for f in sorted(os.listdir(os.path.join(OUT, "s"))):
        if not f.endswith(".json"): continue
        try: j = json.load(open(os.path.join(OUT, "s", f)))
        except Exception: continue
        if j.get("d"): rows.append([j["s"], names.get(j["s"], j.get("n") or j["s"]), j["d"][-1]])
    json.dump({"asof": dt.datetime.now(IST).isoformat(timespec="minutes"), "n": len(rows), "rows": rows},
              open(os.path.join(OUT, "index.json"), "w"), separators=(",", ":"))
    print(f"done {stats}; index {len(rows)} symbols; {int(time.time() - T0)}s")


if __name__ == "__main__":
    main()
