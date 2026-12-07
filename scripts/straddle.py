#!/usr/bin/env python3
"""Add live ATM straddles to live.json for every expiry up to the current monthly one: Nifty (weeklies + monthly), Bank Nifty, and MCX crude oil, gold and silver (options on futures: ATM measured against the underlying future). Stdlib only.

Usage: straddle.py LIVE_JSON PREV_LIVE_JSON [HIST_JSON [PREV_SERIES_JSON SERIES_OUT]]   (15-minute live run; no candle calls)
  LIVE_JSON       the snapshot live.py just wrote; gets a "straddles" key {NIFTY: {...}, BANKNIFTY: {...}, ...}
  PREV_LIVE_JSON  the previously published live.json; its intraday points are carried forward
  HIST_JSON       backfilled 15-minute history (straddle-hist branch), merged into each expiry's series
  PREV_SERIES_JSON / SERIES_OUT   the lines live in their own file {NAME: {EXPIRY: series}} so live.json stays small
       straddle.py --backfill HIST_JSON                         (patient backfill job, saves progress after every strike)
Source: Angel One SmartAPI (read-only market data). Secrets come from the environment:
  ANGEL_API_KEY, ANGEL_CLIENT_ID, ANGEL_PIN, ANGEL_TOTP_SECRET
  ANGEL_HIST_API_KEY (optional) API key of a SmartAPI "Historical Data" app, used for the 15-minute candles
Without them it prints SKIP and leaves LIVE_JSON unchanged except for carrying the previous straddle forward.
"""
import base64, datetime as dt, hashlib, hmac, json, os, struct, sys, time, urllib.error, urllib.request

LIVE, PREV = (sys.argv + ["", ""])[1:3]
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
STATS = {"ok": 0, "throttled": 0}
DEADLINE = [0.0]          # backfill job: stop starting new calls after this (progress is saved per strike)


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
    for wait in (3, 30, 60, 90, 120):   # Angel throttles the historical API hard (shared cloud IPs): pace, then be patient
        if time.time() + wait > DEADLINE[0]:
            raise TimeoutError("backfill time budget used up")
        time.sleep(wait)
        try:
            d = post("/rest/secure/angelbroking/historical/v1/getCandleData", body, key, jwt) or []
            break
        except RuntimeError as e:
            if not any(m in str(e) for m in ("access rate", "AB1021", "Too many")) or wait == 120:
                raise
            STATS["throttled"] += 1
    STATS["ok"] += 1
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


def contracts(master, U, now):
    """Expiries up to the current monthly one, their strikes' CE/PE tokens, and the price each ATM is measured against."""
    name, exch = U["name"], U["exch"]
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
    src = {}   # expiry -> (exchange, token, symbol)
    for e in sorted(e for e in chain if e <= monthly):
        if U["index"]:
            src[e] = ("NSE", U["index"], U["label"])
        else:
            f = min((x for x in futs if x[0] >= e), default=None)
            if f:
                src[e] = (exch, f[1], f[2])
    exps = sorted(src)
    legs = {e: {k: v for k, v in chain[e].items() if "CE" in v and "PE" in v} for e in exps}
    return exps, monthly, legs, src


def hours(U, d):
    h0, h1 = (dt.time(*map(int, x.split(":"))) for x in U["hours"])
    return dt.datetime.combine(d, h0, IST), dt.datetime.combine(d, h1, IST)


def one(key, jwt, master, U, old, session, hist):
    """Live run for one underlying: a quote per expiry's ATM pair, appended to the carried-forward series + backfill."""
    name, exch = U["name"], U["exch"]
    now = dt.datetime.now(IST)
    o0, c0 = hours(U, now.date())
    in_market = now.weekday() < 5 and o0 <= now <= c0 + dt.timedelta(minutes=5)
    exps, monthly, legs, src = contracts(master, U, now)
    sq = {}
    for x, t, _ in set(src.values()):
        sq.setdefault(x, []).append(t)
    sq = quotes(key, jwt, sq)
    spot = {e: float(sq[src[e][1]]["ltp"]) for e in exps}
    atm = {e: min(legs[e], key=lambda k: abs(k - spot[e])) for e in exps}
    q = quotes(key, jwt, {exch: [legs[e][atm[e]][x] for e in exps for x in ("CE", "PE")]})
    olds = {x.get("expiry"): x for x in (old or {}).get("expiries", [])}
    out = []
    for e in exps:
        o, h = olds.get(e.isoformat(), {}), (hist or {}).get(e.isoformat(), {})
        ce, pe = q[legs[e][atm[e]]["CE"]], q[legs[e][atm[e]]["PE"]]
        val = round(float(ce["ltp"]) + float(pe["ltp"]), 2)
        series = sorted({p[0]: p for p in o.get("series", []) + h.get("series", [])}.values())
        if in_market and (not series or int(now.timestamp()) - series[-1][0] > 60):
            series.append([int(now.timestamp()), val, atm[e], round(spot[e], 2)])
        pclose = float(ce.get("close") or 0) + float(pe.get("close") or 0)   # previous close of today's ATM pair
        bf = {"complete": bool(h.get("complete")), "done": len(h.get("done", []))}
        print(f"OK straddle {name} {e} {atm[e]:g} CE {ce['ltp']} + PE {pe['ltp']} = {val} vs {src[e][2]} {spot[e]} points={len(series)}"
              f" history={'complete' if bf['complete'] else str(bf['done']) + ' strikes'}")
        out.append({"expiry": e.isoformat(), "dte": (e - now.date()).days, "monthly": e == monthly, "strike": atm[e],
                    "ce": float(ce["ltp"]), "pe": float(pe["ltp"]), "value": val, "prev_close": round(pclose, 2) or None,
                    "spot": round(spot[e], 2), "underlying": src[e][2],
                    "pct_spot": round(val / spot[e] * 100, 3), "series": series, "bf": bf})
    return {"label": U["label"], "updated": now.isoformat(timespec="seconds"), "session": session, "source": "Angel One SmartAPI",
            "exchange": "MCX" if exch == "MCX" else "NSE", "hours": list(U["hours"]), "spot": round(spot[exps[0]], 2), "expiries": out}


def backfill(path, key, jwt, master, minutes):
    """Fill each current expiry's 15-minute ATM straddle history (HIST_DAYS before expiry up to when the expiry was first
    seen here; live quotes cover it from then on), strike by strike, most recent first. Saves after every strike, so a timeout loses nothing."""
    H = load(path)
    now = dt.datetime.now(IST)
    DEADLINE[0] = time.time() + minutes * 60
    spots = H.setdefault("_spot", {})
    def save():   # atomic: the push loop in straddle_backfill.sh may read the file at any moment
        json.dump(H, open(path + ".tmp", "w"), separators=(",", ":"))
        os.replace(path + ".tmp", path)
    k0 = int(time.time() // 3600) % len(UNDERLYINGS)
    for U in UNDERLYINGS[k0:] + UNDERLYINGS[:k0]:
        name, exch = U["name"], U["exch"]
        try:
            exps, _, legs, src = contracts(master, U, now)
        except Exception as x:
            print(f"WARN backfill {name}: {x}"); continue
        hu = H.setdefault(name, {})
        for gone in [e for e in hu if e < now.date().isoformat()]:   # expired
            del hu[gone]
        for e in exps:
            st = hu.setdefault(e.isoformat(), {"until": now.replace(minute=now.minute // 15 * 15, second=0, microsecond=0).isoformat(),
                                               "done": [], "complete": False, "series": []})
            if st["complete"]:
                continue
            x, tok, _ = src[e]
            start = hours(U, e - dt.timedelta(days=HIST_DAYS))[0]
            until = dt.datetime.fromisoformat(st["until"])
            try:
                sp = spots.get(tok)
                if not sp or sp["from"] > start.isoformat() or sp["to"] < st["until"]:
                    sp = spots[tok] = {"from": start.isoformat(), "to": st["until"],
                                       "c": sorted(candles(key, jwt, x, tok, start, until - dt.timedelta(minutes=1)).items())}
                    save()
                c = {t: v for t, v in sp["c"] if start.timestamp() <= t < until.timestamp()}
                atm_t = {t: min(legs[e], key=lambda k: abs(k - v)) for t, v in c.items()}
                todo = sorted({k for k in atm_t.values() if k not in st["done"]}, key=lambda k: -max(t for t in atm_t if atm_t[t] == k))
                for k in todo:
                    st["series"] = sorted(st["series"] + points(key, jwt, c, sorted(legs[e]), legs[e], only={k}, exch=exch))
                    st["done"].append(k)
                    save()
                st["complete"] = True
                save()
                print(f"OK backfill {name} {e}: complete, {len(st['series'])} points from {len(st['done'])} strikes")
            except Exception as err:
                print(f"PAUSED backfill {name} {e}: {len(st['done'])} strikes done ({err})")
    save()
    left = sum(1 for n, v in H.items() if n != "_spot" for s in v.values() if not s["complete"])
    print(f"backfill: {STATS['ok']} candle calls ok, {STATS['throttled']} throttled; {left} expiries still incomplete")


def previous(prev):
    p = dict(prev.get("straddles") or {})
    if prev.get("straddle") and "NIFTY" not in p:   # older single-straddle format
        p["NIFTY"] = prev["straddle"]
    return p


def login():
    env = {k: os.environ.get("ANGEL_" + k, "").strip() for k in ("API_KEY", "CLIENT_ID", "PIN", "TOTP_SECRET")}
    if not all(env.values()):
        return None, None
    jwt = post("/rest/auth/angelbroking/user/v1/loginByPassword",
               {"clientcode": env["CLIENT_ID"], "password": env["PIN"], "totp": totp(env["TOTP_SECRET"])}, env["API_KEY"])["jwtToken"]
    return env["API_KEY"], jwt


def main():
    live, old = load(LIVE), previous(load(PREV))
    hist = load(sys.argv[3]) if len(sys.argv) > 3 else {}
    pser = load(sys.argv[4]) if len(sys.argv) > 4 else {}
    for n, I in old.items():   # series published separately last time: put them back for carrying forward
        for x in I.get("expiries", []):
            if not x.get("series"):
                x["series"] = (pser.get(n) or {}).get(x.get("expiry"), [])
    env = {k: os.environ.get("ANGEL_" + k, "").strip() for k in ("API_KEY", "CLIENT_ID", "PIN", "TOTP_SECRET")}
    if not all(env.values()):
        if old:
            live["straddles"] = old
            json.dump(live, open(LIVE, "w"), separators=(",", ":"))
        print("SKIP straddle: Angel One secrets not set")
        return
    key, jwt = login()
    master = json.loads(urllib.request.urlopen(SCRIP, timeout=120).read())
    session = live.get("session") or dt.datetime.now(IST).date().isoformat()
    out = {}
    for U in UNDERLYINGS:
        name = U["name"]
        try:
            out[name] = one(key, jwt, master, U, old.get(name), session, hist.get(name))
        except Exception as e:   # keep the last good one, marked stale
            print(f"WARN straddle {name}: {type(e).__name__}: {e}")
            if old.get(name):
                out[name] = dict(old[name], stale=True)
    live["straddles"] = {U["name"]: out[U["name"]] for U in UNDERLYINGS if U["name"] in out}
    if len(sys.argv) > 5:   # lines to their own file; live.json (polled every few minutes) keeps only the latest values
        ser = {n: {x["expiry"]: x.pop("series", []) for x in I.get("expiries", [])} for n, I in live["straddles"].items()}
        json.dump(ser, open(sys.argv[5], "w"), separators=(",", ":"))
        live["straddles_series"] = "straddle_series.json"
    json.dump(live, open(LIVE, "w"), separators=(",", ":"))


if __name__ == "__main__" and sys.argv[1] == "--backfill":
    k, j = login()
    if not k:
        sys.exit("SKIP backfill: Angel One secrets not set")
    backfill(sys.argv[2], k, j, json.loads(urllib.request.urlopen(SCRIP, timeout=120).read()), float(os.environ.get("BACKFILL_MINUTES", "40")))
elif __name__ == "__main__":
    try:
        main()
    except Exception as e:  # never break the live page because of the straddle
        live, old = load(LIVE), previous(load(PREV))
        if old and "straddles" not in live:
            live["straddles"] = {k: dict(v, stale=True) for k, v in old.items()}
            json.dump(live, open(LIVE, "w"), separators=(",", ":"))
        print(f"WARN straddle: {type(e).__name__}: {e}")
