#!/usr/bin/env python3
"""Add the live Nifty ATM straddle (nearest weekly expiry, CE + PE last traded prices) to live.json. Stdlib only.

Usage: straddle.py LIVE_JSON PREV_LIVE_JSON
  LIVE_JSON       the snapshot live.py just wrote; gets a "straddle" key
  PREV_LIVE_JSON  the previously published live.json, whose same-session straddle series is carried forward
Source: Angel One SmartAPI (read-only market data). Secrets come from the environment:
  ANGEL_API_KEY, ANGEL_CLIENT_ID, ANGEL_PIN, ANGEL_TOTP_SECRET
Without them it prints SKIP and leaves LIVE_JSON unchanged except for carrying the previous straddle forward.
"""
import base64, datetime as dt, hashlib, hmac, json, os, struct, sys, time, urllib.request

LIVE, PREV = sys.argv[1], sys.argv[2]
IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
ROOT = "https://apiconnect.angelone.in"
SCRIP = "https://margincalculator.angelone.in/OpenAPI_File/files/OpenAPIScripMaster.json"
NIFTY_SPOT = "99926000"   # NSE token for the Nifty 50 index in Angel's instrument list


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
    r = json.loads(urllib.request.urlopen(urllib.request.Request(ROOT + path, json.dumps(body).encode(), hdr), timeout=30).read())
    if not r.get("status"):
        raise RuntimeError(f"{path}: {r.get('errorcode')} {r.get('message')}")
    return r["data"]


def quotes(key, jwt, toks):
    d = post("/rest/secure/angelbroking/market/v1/quote/", {"mode": "FULL", "exchangeTokens": toks}, key, jwt)
    return {q["symbolToken"]: q for q in d.get("fetched") or []}


def main():
    live, prev = load(LIVE), load(PREV)
    old = prev.get("straddle")
    env = {k: os.environ.get("ANGEL_" + k, "").strip() for k in ("API_KEY", "CLIENT_ID", "PIN", "TOTP_SECRET")}
    if not all(env.values()):
        if old:
            live["straddle"] = old
            json.dump(live, open(LIVE, "w"), separators=(",", ":"))
        print("SKIP straddle: Angel One secrets not set")
        return
    key = env["API_KEY"]
    jwt = post("/rest/auth/angelbroking/user/v1/loginByPassword",
               {"clientcode": env["CLIENT_ID"], "password": env["PIN"], "totp": totp(env["TOTP_SECRET"])}, key)["jwtToken"]

    spot = float(quotes(key, jwt, {"NSE": [NIFTY_SPOT]})[NIFTY_SPOT]["ltp"])
    today = dt.datetime.now(IST).date()
    opts = []
    for r in json.loads(urllib.request.urlopen(SCRIP, timeout=120).read()):
        if r.get("name") == "NIFTY" and r.get("instrumenttype") == "OPTIDX" and r.get("exch_seg") == "NFO":
            exp = dt.datetime.strptime(r["expiry"], "%d%b%Y").date()
            if exp >= today:
                opts.append((exp, float(r["strike"]) / 100, r["symbol"][-2:], r["token"]))
    expiry = min(o[0] for o in opts)
    near = [o for o in opts if o[0] == expiry]
    strike = min({o[1] for o in near}, key=lambda k: abs(k - spot))
    leg = {o[2]: o[3] for o in near if o[1] == strike}
    q = quotes(key, jwt, {"NFO": [leg["CE"], leg["PE"]]})
    ce, pe = q[leg["CE"]], q[leg["PE"]]
    val = round(float(ce["ltp"]) + float(pe["ltp"]), 2)
    now = dt.datetime.now(IST)
    session = live.get("session") or now.date().isoformat()
    series = (old or {}).get("series", []) if (old or {}).get("session") == session and (old or {}).get("expiry") == expiry.isoformat() else []
    series = series + [[int(now.timestamp()), val, strike, round(spot, 2)]]
    # previous close of today's ATM pair (the exchange's close of each leg, so it can be from a different ATM strike day)
    pclose = float(ce.get("close") or 0) + float(pe.get("close") or 0)
    live["straddle"] = {
        "updated": now.isoformat(timespec="seconds"), "session": session, "source": "Angel One SmartAPI",
        "expiry": expiry.isoformat(), "dte": (expiry - now.date()).days, "strike": strike, "spot": round(spot, 2),
        "ce": float(ce["ltp"]), "pe": float(pe["ltp"]), "value": val, "prev_close": round(pclose, 2) or None,
        "pct_spot": round(val / spot * 100, 3), "series": series[-200:],
    }
    json.dump(live, open(LIVE, "w"), separators=(",", ":"))
    print(f"OK straddle {expiry} {strike:.0f} CE {ce['ltp']} + PE {pe['ltp']} = {val} (spot {spot}) points={len(series)}")


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # never break the live page because of the straddle
        live, old = load(LIVE), load(PREV).get("straddle")
        if old and "straddle" not in live:
            live["straddle"] = dict(old, stale=True)
            json.dump(live, open(LIVE, "w"), separators=(",", ":"))
        print(f"WARN straddle: {type(e).__name__}: {e}")
