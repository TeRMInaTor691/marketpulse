#!/usr/bin/env python3
"""Add live ATM straddles (Nifty: nearest weekly expiry; Bank Nifty: nearest monthly) to live.json. Stdlib only.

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
    key = os.environ.get("ANGEL_HIST_API_KEY", "").strip() or key   # Angel issues historical access on its own app key
    for wait in (1.1, 3, 8, 20):   # Angel throttles the historical API hard ("exceeding access rate"): pace + back off
        time.sleep(wait)
        try:
            d = post("/rest/secure/angelbroking/historical/v1/getCandleData", body, key, jwt) or []
            break
        except RuntimeError as e:
            if "access rate" not in str(e) or wait == 20:
                raise
    return {int(dt.datetime.fromisoformat(c[0]).timestamp()): float(c[4]) for c in d}


def history(key, jwt, spot_tok, strikes, legs, frm, to):
    """ATM straddle on 15-minute candles: at each candle the strike nearest the index close, CE close + PE close."""
    spot = candles(key, jwt, "NSE", spot_tok, frm, to)
    atm = {t: min(strikes, key=lambda k: abs(k - v)) for t, v in spot.items()}
    leg = {}
    for k in sorted(set(atm.values())):
        if k in legs:
            leg[k] = (candles(key, jwt, "NFO", legs[k]["CE"], frm, to), candles(key, jwt, "NFO", legs[k]["PE"], frm, to))
    out, last = [], {}
    for t in sorted(spot):
        k = atm[t]
        if k not in leg:
            continue
        day = dt.datetime.fromtimestamp(t, IST).date()
        ce, pe = leg[k][0].get(t), leg[k][1].get(t)
        if ce is None:  # no trade in this candle: carry the strike's last close from the same day
            ce = last.get((k, "CE", day))
        if pe is None:
            pe = last.get((k, "PE", day))
        if ce is not None:
            last[(k, "CE", day)] = ce
        if pe is not None:
            last[(k, "PE", day)] = pe
        if ce is not None and pe is not None:
            out.append([t, round(ce + pe, 2), k, round(spot[t], 2)])
    return out


def one(key, jwt, master, name, label, spot_tok, old, session):
    spot = float(quotes(key, jwt, {"NSE": [spot_tok]})[spot_tok]["ltp"])
    now = dt.datetime.now(IST)
    opts = []
    for r in master:
        if r.get("name") == name and r.get("instrumenttype") == "OPTIDX" and r.get("exch_seg") == "NFO":
            exp = dt.datetime.strptime(r["expiry"], "%d%b%Y").date()
            if exp >= now.date():
                opts.append((exp, float(r["strike"]) / 100, r["symbol"][-2:], r["token"]))
    expiry = min(o[0] for o in opts)
    legs = {}
    for o in opts:
        if o[0] == expiry:
            legs.setdefault(o[1], {})[o[2]] = o[3]
    legs = {k: v for k, v in legs.items() if "CE" in v and "PE" in v}
    strike = min(legs, key=lambda k: abs(k - spot))
    q = quotes(key, jwt, {"NFO": [legs[strike]["CE"], legs[strike]["PE"]]})
    ce, pe = q[legs[strike]["CE"]], q[legs[strike]["PE"]]
    val = round(float(ce["ltp"]) + float(pe["ltp"]), 2)
    # whole life of this expiry on 15-minute candles: earlier days fetched once a day and carried forward, today refetched each run
    o = old or {}
    start = dt.datetime.combine(expiry - dt.timedelta(days=HIST_DAYS), dt.time(9, 15), IST)
    day0 = dt.datetime.combine(now.date(), dt.time(9, 15), IST)
    same = o.get("expiry") == expiry.isoformat()
    past_day = o.get("past_day") if same else None
    past = [p for p in o.get("series", []) if p[0] < day0.timestamp()]
    if past_day == now.date().isoformat() and (past or start >= day0):
        pass
    else:
        try:
            past = history(key, jwt, spot_tok, sorted(legs), legs, start, day0 - dt.timedelta(minutes=1)) if start < day0 else []
            past_day = now.date().isoformat()   # only marked done when the fetch worked, so a failure retries next run
        except Exception as e:
            print(f"WARN {name} history: {e}")
            past = [p for p in o.get("series", []) if p[0] < day0.timestamp()] if same else []
    try:
        today_pts = history(key, jwt, spot_tok, sorted(legs), legs, day0, now) if now > day0 else []
    except Exception as e:
        print(f"WARN {name} today: {e}"); today_pts = []
    series = past + today_pts
    if not series or int(now.timestamp()) - series[-1][0] > 60:
        series.append([int(now.timestamp()), val, strike, round(spot, 2)])
    pclose = float(ce.get("close") or 0) + float(pe.get("close") or 0)   # previous close of today's ATM pair
    print(f"OK straddle {name} {expiry} {strike:.0f} CE {ce['ltp']} + PE {pe['ltp']} = {val} (spot {spot}) points={len(series)}"
          f" from {dt.datetime.fromtimestamp(series[0][0], IST):%d %b %H:%M} strikes={len({p[2] for p in series})}")
    return {
        "label": label, "updated": now.isoformat(timespec="seconds"), "session": session, "source": "Angel One SmartAPI",
        "expiry": expiry.isoformat(), "dte": (expiry - now.date()).days, "strike": strike, "spot": round(spot, 2),
        "ce": float(ce["ltp"]), "pe": float(pe["ltp"]), "value": val, "prev_close": round(pclose, 2) or None,
        "pct_spot": round(val / spot * 100, 3), "series": series, "past_day": past_day,
    }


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
    session = live.get("session") or dt.datetime.now(IST).date().isoformat()
    out = {}
    for name, label, tok in UNDERLYINGS:
        try:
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
