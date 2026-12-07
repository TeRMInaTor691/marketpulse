#!/usr/bin/env python3
"""Add live ATM straddles to live.json for every expiry up to the current monthly one (Nifty weeklies + monthly; Bank Nifty monthly). Stdlib only.

Usage: straddle.py LIVE_JSON PREV_LIVE_JSON
  LIVE_JSON       the snapshot live.py just wrote; gets a "straddles" key {NIFTY: {...}, BANKNIFTY: {...}}
  PREV_LIVE_JSON  the previously published live.json; earlier days of each expiry's 15-minute history are carried forward
Source: Angel One SmartAPI (read-only market data). Secrets come from the environment:
  ANGEL_API_KEY, ANGEL_CLIENT_ID, ANGEL_PIN, ANGEL_TOTP_SECRET
  ANGEL_HIST_API_KEY (optional) API key of a SmartAPI "Historical Data" app, used for the 15-minute candles
Without them it prints SKIP and leaves LIVE_JSON unchanged except for carrying the previous straddle forward.
"""
import base64, datetime as dt, hashlib, hmac, json, os, struct, sys, time, urllib.error, urllib.request

LIVE, PREV = sys.argv[1], sys.argv[2]
IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
ROOT = "https://apiconnect.angelone.in"
SCRIP = "https://margincalculator.angelone.in/OpenAPI_File/files/OpenAPIScripMaster.json"
# option name in Angel's instrument list, label, NSE index token
UNDERLYINGS = [("NIFTY", "Nifty", "99926000"), ("BANKNIFTY", "Bank Nifty", "99926009")]
HIST_DAYS = 35            # look back this far before expiry; the chart starts at the first candle where both legs traded
BUDGET_S = 150            # cap on historical-API time per run
MAX_CALLS = 8             # historical-API calls per index per run (Angel throttles hard); the one-time backfill resumes next run
DEADLINE = [0.0]
CALLS = [0]


def load(p):
    try:
        return json.load(open(p))
    except Exception:
        return {}


def totp(secret):
    key = base64.b32decode(secret.replace(" ", "").upper() + "=" * (-len(secret.replace(" ", "")) % 8))
    h = hmac.new(key, struct.pack(">Q", int(time.time()) // 30), hashlib.sha1).digest()
    o = h[-1] & 15
    return f"{(struct.unpack('>I', h[o:o + 4])[0] & 0x7FFFFFFF) % 1000000:06d}"


def post(path, body, key, jwt=None):
    hdr = {"Content-Type": "application/json", "Accept": "application/json", "X-UserType": "USER", "X-SourceID": "WEB",
           "X-ClientLocalIP": "127.0.0.1", "X-ClientPublicIP": "127.0.0.1", "X-MACAddress": "00:00:00:00:00:00",
           "X-PrivateKey": key}
    if jwt:
        hdr["Authorization"] = "Bearer " + jwt
    try:
        r = json.loads(urllib.request.urlopen(urllib.request.Request(ROOT + path, json.dumps(body).encode(), hdr), timeout=30).read())
    except urllib.error.HTTPError as e:   # keep Angel's own reason (rate limit, key without historical access, ...)
        raise RuntimeError(f"HTTP {e.code} {path.rsplit('/', 1)[-1]}: {e.read()[:200].decode('utf-8', 'replace')}") from None
    if not r.get("status"):
        raise RuntimeError(f"{path}: {r.get('errorcode')} {r.get('message')}")
    return r["data"]


def quotes(key, jwt, toks):
    d = post("/rest/secure/angelbroking/market/v1/quote/", {"mode": "FULL", "exchangeTokens": toks}, key, jwt)
    return {q["symbolToken"]: q for q in d.get("fetched") or []}


def candles(key, jwt, exch, tok, frm, to):
    """15-minute closes {epoch_of_candle_start: close} between two IST datetimes."""
    body = {"exchange": exch, "symboltoken": tok, "interval": "FIFTEEN_MINUTE",
            "fromdate": frm.strftime("%Y-%m-%d %H:%M"), "todate": to.strftime("%Y-%m-%d %H:%M")}
    key = os.environ.get("ANGEL_HIST_API_KEY", "").strip() or key   # optional separate key for historical data
    for wait in (3, 20):   # Angel throttles the historical API hard: pace every call, one back-off, then give up this run
        if time.time() + wait > DEADLINE[0] or CALLS[0] >= MAX_CALLS:
            raise TimeoutError("history budget for this run used up")
        time.sleep(wait)
        CALLS[0] += 1
        try:
            d = post("/rest/secure/angelbroking/historical/v1/getCandleData", body, key, jwt) or []
            break
        except RuntimeError as e:
            if not any(m in str(e) for m in ("access rate", "AB1021", "Too many")) or wait == 20:
                raise
    return {int(dt.datetime.fromisoformat(c[0]).timestamp()): float(c[4]) for c in d}


def ffill(c, t):
    """close of the last candle at or before t on the same day (an option may not trade in every 15 minutes)"""
    day = dt.datetime.fromtimestamp(t, IST).date()
    best = None
    for u in c:
        if u <= t and dt.datetime.fromtimestamp(u, IST).date() == day and (best is None or u > best):
            best = u
    return c[best] if best is not None else None


def points(key, jwt, spot, strikes, legs, only=None):
    """ATM straddle on 15-minute candles: at each candle the strike nearest the index close, CE close + PE close.
    spot = {epoch: index close}; only = restrict to these strikes (backfill)."""
    atm = {t: min(strikes, key=lambda k: abs(k - v)) for t, v in spot.items()}
    out = []
    for k in sorted(set(atm.values())):
        if only is not None and k not in only:
            continue
        ts = sorted(t for t in atm if atm[t] == k)
        frm = dt.datetime.combine(dt.datetime.fromtimestamp(ts[0], IST).date(), dt.time(9, 15), IST)
        to = dt.datetime.fromtimestamp(ts[-1], IST) + dt.timedelta(minutes=15)
        ce = candles(key, jwt, "NFO", legs[k]["CE"], frm, to)
        pe = candles(key, jwt, "NFO", legs[k]["PE"], frm, to)
        for t in ts:
            a, b = ffill(ce, t), ffill(pe, t)
            if a is not None and b is not None:
                out.append([t, round(a + b, 2), k, round(spot[t], 2)])
    return out


def one(key, jwt, master, name, label, spot_tok, old, session):
    """Every expiry of this index up to and including the current monthly expiry."""
    spot = float(quotes(key, jwt, {"NSE": [spot_tok]})[spot_tok]["ltp"])
    now = dt.datetime.now(IST)
    chain = {}   # expiry -> strike -> {"CE": token, "PE": token}
    for r in master:
        if r.get("name") == name and r.get("instrumenttype") == "OPTIDX" and r.get("exch_seg") == "NFO":
            exp = dt.datetime.strptime(r["expiry"], "%d%b%Y").date()
            if exp >= now.date():
                chain.setdefault(exp, {}).setdefault(float(r["strike"]) / 100, {})[r["symbol"][-2:]] = r["token"]
    near = min(chain)
    monthly = max(e for e in chain if (e.year, e.month) == (near.year, near.month))   # last expiry of the nearest expiry's month
    exps = sorted(e for e in chain if e <= monthly)
    legs = {e: {k: v for k, v in chain[e].items() if "CE" in v and "PE" in v} for e in exps}
    atm = {e: min(legs[e], key=lambda k: abs(k - spot)) for e in exps}
    q = quotes(key, jwt, {"NFO": [legs[e][atm[e]][x] for e in exps for x in ("CE", "PE")]})
    olds = {x.get("expiry"): x for x in (old or {}).get("expiries", [])}
    day0 = dt.datetime.combine(now.date(), dt.time(9, 15), IST)
    in_market = now.weekday() < 5 and day0 <= now <= day0 + dt.timedelta(hours=6, minutes=20)

    # today's line comes from each run's live quote (no candle calls); the older history is a one-time candle backfill
    rows = []
    for e in exps:
        o = olds.get(e.isoformat(), {})
        start = dt.datetime.combine(e - dt.timedelta(days=HIST_DAYS), dt.time(9, 15), IST)
        bf = o.get("bf") or {"until": day0.isoformat(), "done": [], "complete": start >= day0}
        rows.append([e, list(o.get("series", [])), [], start, bf])

    # backfill: older days a few strikes per run, most recent first, within MAX_CALLS / BUDGET_S
    pending = [r for r in rows if not r[4]["complete"]]
    sp_all = {int(t): v for t, v in ((old or {}).get("spot_past") or [])}
    if pending and CALLS[0] < MAX_CALLS:
        frm = min(r[3] for r in pending); until = max(dt.datetime.fromisoformat(r[4]["until"]) for r in pending)
        try:
            if not sp_all or min(sp_all) > frm.timestamp() + 86400 or max(sp_all) < until.timestamp() - 86400 * 4:
                sp_all = candles(key, jwt, "NSE", spot_tok, frm, until - dt.timedelta(minutes=1))
            for e, keep, _, start, bf in pending:
                u = dt.datetime.fromisoformat(bf["until"]).timestamp()
                sp = {t: v for t, v in sp_all.items() if start.timestamp() <= t < u}
                atm_t = {t: min(legs[e], key=lambda k: abs(k - v)) for t, v in sp.items()}
                todo = sorted({k for k in atm_t.values() if k not in bf["done"]}, key=lambda k: -max(t for t in atm_t if atm_t[t] == k))
                for k in todo:
                    keep += points(key, jwt, sp, sorted(legs[e]), legs[e], only={k})
                    bf["done"].append(k)
                bf["complete"] = True
        except Exception as x:
            print(f"WARN {name} backfill paused: {x}")

    out = []
    for e, keep, today_pts, start, bf in rows:
        ce, pe = q[legs[e][atm[e]]["CE"]], q[legs[e][atm[e]]["PE"]]
        val = round(float(ce["ltp"]) + float(pe["ltp"]), 2)
        series = sorted({p[0]: p for p in keep}.values())
        if in_market and (not series or int(now.timestamp()) - series[-1][0] > 60):
            series.append([int(now.timestamp()), val, atm[e], round(spot, 2)])
        pclose = float(ce.get("close") or 0) + float(pe.get("close") or 0)   # previous close of today's ATM pair
        print(f"OK straddle {name} {e} {atm[e]:.0f} CE {ce['ltp']} + PE {pe['ltp']} = {val} points={len(series)}"
              f" from {dt.datetime.fromtimestamp(series[0][0], IST):%d %b %H:%M} backfill={'done' if bf['complete'] else str(len(bf['done'])) + ' strikes'}")
        out.append({"expiry": e.isoformat(), "dte": (e - now.date()).days, "monthly": e == monthly, "strike": atm[e],
                    "ce": float(ce["ltp"]), "pe": float(pe["ltp"]), "value": val, "prev_close": round(pclose, 2) or None,
                    "pct_spot": round(val / spot * 100, 3), "series": series, "bf": bf})
    return {"label": label, "updated": now.isoformat(timespec="seconds"), "session": session, "source": "Angel One SmartAPI",
            "spot": round(spot, 2), "expiries": out,
            "spot_past": sorted(sp_all.items()) if any(not r["bf"]["complete"] for r in out) else []}


def previous(prev):
    p = dict(prev.get("straddles") or {})
    if prev.get("straddle") and "NIFTY" not in p:   # older single-straddle format
        p["NIFTY"] = prev["straddle"]
    return p


def main():
    live, old = load(LIVE), previous(load(PREV))
    env = {k: os.environ.get("ANGEL_" + k, "").strip() for k in ("API_KEY", "CLIENT_ID", "PIN", "TOTP_SECRET")}
    if not all(env.values()):
        if old:
            live["straddles"] = old
            json.dump(live, open(LIVE, "w"), separators=(",", ":"))
        print("SKIP straddle: Angel One secrets not set")
        return
    key = env["API_KEY"]
    jwt = post("/rest/auth/angelbroking/user/v1/loginByPassword",
               {"clientcode": env["CLIENT_ID"], "password": env["PIN"], "totp": totp(env["TOTP_SECRET"])}, key)["jwtToken"]
    master = json.loads(urllib.request.urlopen(SCRIP, timeout=120).read())
    DEADLINE[0] = time.time() + BUDGET_S; CALLS[0] = 0
    session = live.get("session") or dt.datetime.now(IST).date().isoformat()
    out = {}
    for name, label, tok in UNDERLYINGS:
        try:
            CALLS[0] = 0
            out[name] = one(key, jwt, master, name, label, tok, old.get(name), session)
        except Exception as e:   # keep the last good one, marked stale
            print(f"WARN straddle {name}: {type(e).__name__}: {e}")
            if old.get(name):
                out[name] = dict(old[name], stale=True)
    live["straddles"] = out
    json.dump(live, open(LIVE, "w"), separators=(",", ":"))


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # never break the live page because of the straddle
        live, old = load(LIVE), previous(load(PREV))
        if old and "straddles" not in live:
            live["straddles"] = {k: dict(v, stale=True) for k, v in old.items()}
            json.dump(live, open(LIVE, "w"), separators=(",", ":"))
        print(f"WARN straddle: {type(e).__name__}: {e}")
