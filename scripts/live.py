#!/usr/bin/env python3
"""Build data/live.json: intraday snapshot for the MarketPulse 'Live' panel. Stdlib only.

Usage: live.py OUT_FILE
Sources: Yahoo Finance chart API (index levels, 5-minute bars, Nifty 50 stocks; a few minutes delayed),
NSE archives (Nifty 50 constituent list), NSE live MCP market wrap (breadth, movers) when its feed is up.
"""
import concurrent.futures as cf, csv, datetime as dt, io, json, sys, time, urllib.parse, urllib.request

OUT = sys.argv[1] if len(sys.argv) > 1 else "live.json"
IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
UA = {"User-Agent": "Mozilla/5.0"}
INDICES = [  # name, yahoo symbol, group
    ("Nifty 50", "^NSEI", "broad"), ("Sensex", "^BSESN", "broad"), ("Nifty Bank", "^NSEBANK", "broad"),
    ("Nifty Next 50", "^NSMIDCP", "broad"), ("Nifty 500", "^CRSLDX", "broad"),
    ("Nifty Midcap 150", "NIFTYMIDCAP150.NS", "broad"), ("Nifty Smallcap 250", "NIFTYSMLCAP250.NS", "broad"),
    ("India VIX", "^INDIAVIX", "vix"),
    ("Private Bank", "NIFTY_PVT_BANK.NS", "sector"), ("PSU Bank", "^CNXPSUBANK", "sector"),
    ("Fin Services", "NIFTY_FIN_SERVICE.NS", "sector"), ("IT", "^CNXIT", "sector"), ("Auto", "^CNXAUTO", "sector"),
    ("FMCG", "^CNXFMCG", "sector"), ("Pharma", "^CNXPHARMA", "sector"), ("Healthcare", "NIFTY_HEALTHCARE.NS", "sector"),
    ("Metal", "^CNXMETAL", "sector"), ("Realty", "^CNXREALTY", "sector"), ("Energy", "^CNXENERGY", "sector"),
    ("Oil & Gas", "NIFTY_OIL_AND_GAS.NS", "sector"), ("Infra", "^CNXINFRA", "sector"), ("PSE", "^CNXPSE", "sector"),
    ("Consumption", "^CNXCONSUM", "sector"), ("MNC", "^CNXMNC", "sector"), ("Media", "^CNXMEDIA", "sector"),
    ("Commodities", "^CNXCMDT", "sector"), ("India Defence", "NIFTY_IND_DEFENCE.NS", "sector"),
    ("USD/INR", "INR=X", "global"), ("Brent crude ($)", "BZ=F", "global"), ("Gold ($/oz)", "GC=F", "global"),
]
SERIES = {"Nifty 50", "Nifty Bank", "Sensex"}
FALLBACK_N50 = "ADANIENT ADANIPORTS APOLLOHOSP ASIANPAINT AXISBANK BAJAJ-AUTO BAJFINANCE BAJAJFINSV BEL BHARTIARTL CIPLA COALINDIA DRREDDY EICHERMOT ETERNAL GRASIM HCLTECH HDFCBANK HDFCLIFE HINDALCO HINDUNILVR ICICIBANK INDIGO INFY ITC JIOFIN JSWSTEEL KOTAKBANK LT M&M MARUTI MAXHEALTH NESTLEIND NTPC ONGC POWERGRID RELIANCE SBILIFE SBIN SHRIRAMFIN SUNPHARMA TATACONSUM TATAMOTORS TATASTEEL TCS TECHM TITAN TRENT ULTRACEMCO WIPRO".split()


def get(url, timeout=20):
    return urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=timeout).read()


def chart(sym):
    for t in range(3):
        try:
            u = f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(sym)}?range=1d&interval=5m"
            return json.loads(get(u))["chart"]["result"][0]
        except Exception:
            time.sleep(2 * (t + 1))
    return None


def quote(c, keep_series=False):
    m = c["meta"]
    last, prev = m.get("regularMarketPrice"), m.get("chartPreviousClose") or m.get("previousClose")
    o = dict(last=last, prev=prev, chg_pct=round((last / prev - 1) * 100, 2) if last and prev else None,
             high=m.get("regularMarketDayHigh"), low=m.get("regularMarketDayLow"), time=m.get("regularMarketTime"))
    if keep_series:
        ts, cl = c.get("timestamp") or [], (c["indicators"]["quote"][0].get("close") or [])
        o["series"] = [[t, round(v, 2)] for t, v in zip(ts, cl) if v is not None]
    return o


def nifty50():
    try:
        rows = list(csv.DictReader(io.StringIO(get("https://nsearchives.nseindia.com/content/indices/ind_nifty50list.csv").decode())))
        syms = [(r["Symbol"].strip(), r["Company Name"].strip(), r["Industry"].strip()) for r in rows if r.get("Symbol")]
        if len(syms) >= 45:
            return syms
    except Exception:
        pass
    return [(s, s, "") for s in FALLBACK_N50]


def nse_wrap():
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                       "params": {"name": "cm_get_market_wrap", "arguments": {}}}).encode()
    hdr = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream", **UA}
    try:
        txt = urllib.request.urlopen(urllib.request.Request("https://mcp.nseindia.in/cmmkt/mcp", body, hdr), timeout=30).read().decode()
        d = json.loads(json.loads(txt[txt.find("{"):])["result"]["content"][0]["text"])
        return None if "error" in d else d
    except Exception:
        return None


def main():
    now = dt.datetime.now(IST)
    n50 = nifty50()
    with cf.ThreadPoolExecutor(12) as ex:
        idx = list(ex.map(lambda x: chart(x[1]), INDICES))
        stk = list(ex.map(lambda x: chart(x[0] + ".NS"), n50))
        wrap = ex.submit(nse_wrap)
        wrap = wrap.result()
    indices = []
    for (name, sym, grp), c in zip(INDICES, idx):
        if c:
            indices.append(dict(name=name, group=grp, **quote(c, name in SERIES)))
    stocks = []
    for (s, nm, ind), c in zip(n50, stk):
        if c:
            q = quote(c)
            stocks.append(dict(symbol=s, name=nm, industry=ind, last=q["last"], chg_pct=q["chg_pct"]))
    if len(indices) < 5:
        print("FAILED: Yahoo returned too few indices", len(indices)); sys.exit(1)
    nifty = next((i for i in indices if i["name"] == "Nifty 50"), indices[0])
    last_trade = dt.datetime.fromtimestamp(nifty["time"], IST) if nifty.get("time") else None
    open_now = (now.weekday() < 5 and dt.time(9, 15) <= now.time() <= dt.time(15, 30)
                and last_trade is not None and last_trade.date() == now.date())
    out = dict(updated=now.isoformat(timespec="seconds"), market_open=open_now,
               session=last_trade.date().isoformat() if last_trade else None,
               last_trade=last_trade.isoformat(timespec="minutes") if last_trade else None,
               source="Yahoo Finance (a few minutes delayed)" + ("; NSE live feed" if wrap else ""),
               indices=indices, nifty50=stocks, nse_wrap=wrap)
    with open(OUT, "w") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    up = sum(1 for s in stocks if (s["chg_pct"] or 0) > 0)
    print(f"OK live {out['updated']} open={open_now} indices={len(indices)} stocks={len(stocks)} up={up} nse_wrap={'yes' if wrap else 'no'}")


main()
