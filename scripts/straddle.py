#!/usr/bin/env python3
"""Add live ATM straddles to live.json for every expiry up to the current monthly one: Nifty (weeklies + monthly), Bank Nifty, and MCX crude oil, gold and silver (options on futures: ATM measured against the underlying future). Stdlib only.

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
# name in Angel's instrument list, label, option exchange + type, price source (an NSE index, or None = the MCX future
# underlying each option expiry: the nearest future expiring on/after it), trading hours IST
UNDERLYINGS = [
    dict(name="NIFTY", label="Nifty", exch="NFO", itype="OPTIDX", index="99926000", hours=("09:15", "15:30")),
    dict(name="BANKNIFTY", label="Bank Nifty", exch="NFO", itype="OPTIDX", index="99926009", hours=("09:15", "15:30")),
    dict(name="CRUDEOIL", label="Crude oil", exch="MCX", itype="OPTFUT", index=None, hours=("09:00", "23:55")),
    dict(name="GOLD", label="Gold", exch="MCX", itype="OPTFUT", index=None, hours=("09:00", "23:55")),
    dict(name="SILVER", label="Silver", exch="MCX", itype="OPTFUT", index=None, hours=("09:00", "23:55")),
]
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


def points(key, jwt, spot, strikes, legs, only=None, exch="NFO"):
    """ATM straddle on 15-minute candles: at each candle the strike nearest the index close, CE close + PE close.
    spot = {epoch: index close}; only = restrict to these strikes (backfill)."""
    atm = {t: min(strikes, key=lambda k: abs(k - v)) for t, v in spot.items()}
    out = []
    for k in sorted(set(atm.values())):
        if only is not None and k not in only:
            continue
        ts = sorted(t for t in atm if atm[t] == k)
        frm = dt.datetime.combine(dt.datetime.fromtimestamp(ts[0], IST).date(), dt.time(9, 0), IST)
        to = dt.datetime.fromtimestamp(ts[-1], IST) + dt.timedelta(minutes=15)
        ce = candles(key, jwt, exch, legs[k]["CE"], frm, to)
        pe = candles(key, jwt, exch, legs[k]["PE"], frm, to)
        for t in ts:
            a, b = ffill(ce, t), ffill(pe, t)
            if a is not None and b is not None:
                out.append([t, round(a + b, 2), k, round(spot[t], 2)])
    return out


def one(key, jwt, master, U, old, session):
    """Every expiry of this underlying up to and including the current monthly expiry."""
    name, exch = U["name"], U["exch"]
    now = dt.datetime.now(IST)
    h0, h1 = (dt.time(*map(int, x.split(":"))) for x in U["hours"])
    day0 = dt.datetime.combine(now.date(), h0, IST)
    in_market = now.weekday() < 5 and day0 <= now <= dt.datetime.combine(now.date(), h1, IST) + dt.timedelta(minutes=5)
    chain, futs = {}, []   # expiry -> strike -> {"CE": token, "PE": token}; MCX futures (expiry, token, symbol)
    for r in master:
        if r.get("name") != name or r.get("exch_seg") != exch:
            continue
        if r.get("instrumenttype") == U["itype"]:
            e = dt.datetime.strptime(r["expiry"], "%d%b%Y").date()
            if e >= now.date():
                chain.setdefault(e, {}).setdefault(float(r["strike"]) / 100, {})[r["symbol"][-2:]] = r["token"]
        elif r.get("instrumenttype") == "FUTCOM":
            futs.append((dt.datetime.strptime(r["expiry"], "%d%b%Y").date(), r["token"], r["symbol"]))
    near = min(chain)
    monthly = max(e for e in chain if (e.year, e.month) == (near.year, near.month))   # last expiry of the nearest expiry's month
    exps = sorted(e for e in chain if e <= monthly)
    src = {}   # expiry -> (exchange, token, symbol) of the price the ATM strike is measured against
    for e in exps:
        if U["index"]:
            src[e] = ("NSE", U["index"], U["label"])
        else:
            f = min((x for x in futs if x[0] >= e), default=None)
            if f:
                src[e] = (exch, f[1], f[2])
    exps = [e for e in exps if e in src]
    sq = {}
    for x, t, _ in set(src.values()):
        sq.setdefault(x, []).append(t)
    sq = quotes(key, jwt, sq)
    spot = {e: float(sq[src[e][1]]["ltp"]) for e in exps}
    legs = {e: {k: v for k, v in chain[e].items() if "CE" in v and "PE" in v} for e in exps}
    atm = {e: min(legs[e], key=lambda k: abs(k - spot[e])) for e in exps}
    q = quotes(key, jwt, {exch: [legs[e][atm[e]][x] for e in exps for x in ("CE", "PE")]})
    olds = {x.get("expiry"): x for x in (old or {}).get("expiries", [])}

    # today's line comes from each run's live quote (no candle calls); the older history is a one-time candle backfill
    rows = []
    for e in exps:
        o = olds.get(e.isoformat(), {})
        start = dt.datetime.combine(e - dt.timedelta(days=HIST_DAYS), h0, IST)
        bf = o.get("bf") or {"until": day0.isoformat(), "done": [], "complete": start >= day0}
        rows.append([e, list(o.get("series", [])), start, bf])

    # backfill: older days a few strikes per run, most recent first, within MAX_CALLS / BUDGET_S
    past = {t: {int(a): v for a, v in pts} for t, pts in ((old or {}).get("spot_past") or {}).items()} if isinstance((old or {}).get("spot_past"), dict) else {}
    for e, keep, start, bf in rows:
        if bf["complete"] or CALLS[0] >= MAX_CALLS:
            continue
        x, tok, _ = src[e]
        until = dt.datetime.fromisoformat(bf["until"])
        try:
            sp_all = past.get(tok, {})
            if not sp_all or min(sp_all) > start.timestamp() + 86400 or max(sp_all) < until.timestamp() - 86400 * 4:
                sp_all = past[tok] = candles(key, jwt, x, tok, start, until - dt.timedelta(minutes=1))
            sp = {t: v for t, v in sp_all.items() if start.timestamp() <= t < until.timestamp()}
            atm_t = {t: min(legs[e], key=lambda k: abs(k - v)) for t, v in sp.items()}
            todo = sorted({k for k in atm_t.values() if k not in bf["done"]}, key=lambda k: -max(t for t in atm_t if atm_t[t] == k))
            for k in todo:
                keep += points(key, jwt, sp, sorted(legs[e]), legs[e], only={k}, exch=exch)
                bf["done"].append(k)
            bf["complete"] = True
        except Exception as err:
            print(f"WARN {name} {e} backfill paused: {err}")

    out = []
    for e, keep, start, bf in rows:
        ce, pe = q[legs[e][atm[e]]["CE"]], q[legs[e][atm[e]]["PE"]]
        val = round(float(ce["ltp"]) + float(pe["ltp"]), 2)
        series = sorted({p[0]: p for p in keep}.values())
        if in_market and (not series or int(now.timestamp()) - series[-1][0] > 60):
            series.append([int(now.timestamp()), val, atm[e], round(spot[e], 2)])
        pclose = float(ce.get("close") or 0) + float(pe.get("close") or 0)   # previous close of today's ATM pair
        print(f"OK straddle {name} {e} {atm[e]:g} CE {ce['ltp']} + PE {pe['ltp']} = {val} vs {src[e][2]} {spot[e]} points={len(series)}"
              f" backfill={'done' if bf['complete'] else str(len(bf['done'])) + ' strikes'}")
        out.append({"expiry": e.isoformat(), "dte": (e - now.date()).days, "monthly": e == monthly, "strike": atm[e],
                    "ce": float(ce["ltp"]), "pe": float(pe["ltp"]), "value": val, "prev_close": round(pclose, 2) or None,
                    "spot": round(spot[e], 2), "underlying": src[e][2],
                    "pct_spot": round(val / spot[e] * 100, 3), "series": series, "bf": bf})
    pending = {src[e][1] for e, _, _, bf in rows if not bf["complete"]}
    return {"label": U["label"], "updated": now.isoformat(timespec="seconds"), "session": session, "source": "Angel One SmartAPI",
            "exchange": "MCX" if exch == "MCX" else "NSE", "hours": list(U["hours"]), "spot": round(spot[exps[0]], 2), "expiries": out,
            "spot_past": {t: sorted(v.items()) for t, v in past.items() if t in pending}}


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
    k = int(time.time() // 900) % len(UNDERLYINGS)   # rotate who goes first, so every underlying gets backfill time
    for U in UNDERLYINGS[k:] + UNDERLYINGS[:k]:
        name = U["name"]
        try:
            CALLS[0] = 0
            out[name] = one(key, jwt, master, U, old.get(name), session)
        except Exception as e:   # keep the last good one, marked stale
            print(f"WARN straddle {name}: {type(e).__name__}: {e}")
            if old.get(name):
                out[name] = dict(old[name], stale=True)
    live["straddles"] = {U["name"]: out[U["name"]] for U in UNDERLYINGS if U["name"] in out}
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
