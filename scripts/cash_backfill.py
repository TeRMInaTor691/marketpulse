"""NSE cash-market (CM segment) daily volumes from the official end-of-day files, summed across every security.

python3 -I cash.py DIR [--days N | --from YYYY-MM-DD [--to YYYY-MM-DD]]
  DIR/cash.csv   date,turnover_cr,volume,trades,securities,eq_turnover_cr,deliv_value_cr,deliv_pct
  --days N       check the last N weekdays (default 10) and add the ones missing (nightly)
  --from/--to    backfill a date range (archive starts Jan 2016; earlier years are refused by NSE)

Sources (archives.nseindia.com, plain downloads, HTTP/1.1):
  CM bhavcopy     turnover, shares traded and number of trades for every security (all series: equities, ETFs, bonds, SGBs ...)
                  new format from 8 Jul 2024, old cmDDMONYYYYbhav.csv.zip before
  sec_bhavdata_full  deliverable quantity per security -> delivery value = delivered qty x average price, for EQ-series shares
                  (before ~2020 that file is missing: MTO_DDMMYYYY.DAT delivery quantities x bhavcopy turnover/quantity);
                  deliv_pct = that / EQ-series turnover (share of equity turnover that ended in delivery rather than intraday)
A weekday with no bhavcopy (404/403) is a holiday and is skipped.
"""
import csv, datetime as dt, io, os, sys, time, urllib.error, urllib.request, zipfile

NEW = dt.date(2024, 7, 8)
START = dt.date(2016, 1, 1)
COLS = ["date", "turnover_cr", "volume", "trades", "securities", "eq_turnover_cr", "deliv_value_cr", "deliv_pct"]
UA = {"User-Agent": "Mozilla/5.0"}


def get(url, tries=6):
    for k in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code in (403, 404):
                return None
            err = e
        except Exception as e:   # network hiccup: retry
            err = e
        time.sleep(3 * (k + 1))
    raise RuntimeError(f"{url}: {err}")


def bhav(d):
    if d >= NEW:
        u = f"https://archives.nseindia.com/content/cm/BhavCopy_NSE_CM_0_0_0_{d:%Y%m%d}_F_0000.csv.zip"
    else:
        mon = f"{d:%b}".upper()
        u = f"https://archives.nseindia.com/content/historical/EQUITIES/{d:%Y}/{mon}/cm{d:%d}{mon}{d:%Y}bhav.csv.zip"
    data = get(u)
    if not data:
        return None
    z = zipfile.ZipFile(io.BytesIO(data))
    tot = dict(turnover=0.0, volume=0, trades=0, securities=0, eq=0.0, avgp={})
    text = z.read(z.namelist()[0]).decode("utf-8", "ignore").replace("\r\n", "\n").replace("\r", "\n")   # some NSE files mix line endings
    for r in csv.DictReader(io.StringIO(text)):
        r = {(k or "").strip(): v.strip() for k, v in r.items() if isinstance(v, str)}   # malformed rows: extra fields arrive as a list
        if d >= NEW:
            val, qty, n, ser = r.get("TtlTrfVal"), r.get("TtlTradgVol"), r.get("TtlNbOfTxsExctd"), r.get("SctySrs")
        else:
            val, qty, n, ser = r.get("TOTTRDVAL"), r.get("TOTTRDQTY"), r.get("TOTALTRADES"), r.get("SERIES")
        try:
            v = float(val or 0)
        except ValueError:
            continue
        if v <= 0:
            continue
        tot["turnover"] += v
        tot["volume"] += int(float(qty or 0))
        tot["trades"] += int(float(n or 0))
        tot["securities"] += 1
        if ser == "EQ":
            tot["eq"] += v
            sym = r.get("TckrSymb") if d >= NEW else r.get("SYMBOL")
            if float(qty or 0) > 0:
                tot["avgp"][sym] = v / float(qty)
    return tot


def delivery(d, avgp):
    data = get(f"https://archives.nseindia.com/products/content/sec_bhavdata_full_{d:%d%m%Y}.csv")
    if not data:   # before ~2020: the MTO delivery-position file (quantities only) x the bhavcopy average price
        mto = get(f"https://archives.nseindia.com/archives/equities/mto/MTO_{d:%d%m%Y}.DAT")
        if not mto:
            return None
        s = 0.0
        for line in mto.decode("utf-8", "ignore").splitlines():
            f = [x.strip() for x in line.split(",")]
            if len(f) >= 6 and f[0] == "20" and f[3] == "EQ" and f[2] in avgp:
                try:
                    s += float(f[5]) * avgp[f[2]]
                except ValueError:
                    pass
        return s or None
    s = 0.0
    for r in csv.DictReader(io.StringIO(data.decode("utf-8", "ignore").replace("\r\n", "\n").replace("\r", "\n"))):
        r = {(k or "").strip(): v.strip() for k, v in r.items() if isinstance(v, str)}   # malformed rows: extra fields arrive as a list
        if r.get("SERIES") != "EQ":
            continue
        try:
            s += float(r["DELIV_QTY"]) * float(r["AVG_PRICE"])
        except (KeyError, ValueError):
            continue
    return s


def day(d):
    t = bhav(d)
    if not t:
        return None
    dv = delivery(d, t["avgp"])
    eq = t["eq"] / 1e7
    return dict(date=d.isoformat(), turnover_cr=round(t["turnover"] / 1e7, 2), volume=t["volume"], trades=t["trades"],
                securities=t["securities"], eq_turnover_cr=round(eq, 2),
                deliv_value_cr=None if dv is None else round(dv / 1e7, 2),
                deliv_pct=None if dv is None or not eq else round(dv / 1e7 / eq * 100, 2))


def load(path):
    if not os.path.exists(path):
        return {}
    return {r["date"]: r for r in csv.DictReader(open(path))}


def save(path, rows):
    tmp = path + ".tmp"
    with open(tmp, "w", newline="") as f:
        w = csv.DictWriter(f, COLS)
        w.writeheader()
        for k in sorted(rows):
            w.writerow({c: ("" if rows[k].get(c) is None else rows[k].get(c)) for c in COLS})
    os.replace(tmp, path)


def main():
    a = sys.argv[1:]
    out = os.path.join(a[0], "cash.csv")
    opt = lambda k, dflt=None: a[a.index(k) + 1] if k in a else dflt
    today = dt.date.today()
    if "--from" in a:
        lo = max(START, dt.date.fromisoformat(opt("--from")))
        hi = dt.date.fromisoformat(opt("--to", today.isoformat()))
    else:
        hi, lo = today, today - dt.timedelta(days=int(opt("--days", 10)) * 7 // 5 + 3)
    rows = load(out)
    added = holidays = failed = 0
    d = lo
    while d <= hi:
        if d.weekday() < 5 and (d.isoformat() not in rows or not rows[d.isoformat()].get("deliv_pct")):
            try:
                r = day(d)
            except Exception as e:   # network kept failing or an unreadable file: leave the day out, the next run tries again
                print("  skip", d, e, flush=True)
                failed += 1
                r = False
            if r:
                rows[d.isoformat()] = r
                added += 1
                if added % 20 == 0:
                    save(out, rows)
                    print(f"  {d} … {added} days", flush=True)
            elif r is None:
                holidays += 1
            time.sleep(0.4)   # be gentle with NSE's archive
        d += dt.timedelta(days=1)
    save(out, rows)
    last = max(rows) if rows else "none"
    print(f"cash volumes: +{added} days ({holidays} weekdays without a file, {failed} failed downloads), {len(rows)} in all, latest {last}")


if __name__ == "__main__":
    main()
