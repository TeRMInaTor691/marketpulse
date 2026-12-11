#!/usr/bin/env python3
"""Paper trading (1 lot, no real orders) for the Live page, driven by tick.py every 30 seconds. Stdlib only.

Underlyings: Nifty, Bank Nifty (NSE index options) and MCX crude oil, gold, silver (options on futures).
Strategies
  straddle   intraday: sell the ATM call + put of the nearest expiry
  strangle   intraday: sell the call nearest spot +1% and the put nearest spot -1%, nearest expiry
  calendar   intraday: delta-neutral double calendar: sell the near-expiry ATM call + put, buy the next expiry's call + put
             at the same strike
  ema        positional: 21 / 50 EMA on 15-minute closes of the index (MCX: the future under the traded options).
             21 crosses above 50 -> sell an ATM put; crosses below -> sell an ATM call. Held until the opposite cross;
             rolled to the next expiry at the exit time on its expiry day. No stop-loss.
Intraday trades enter at NSE 09:20 / MCX 09:15 IST and exit at NSE 15:15 / MCX 23:15, or earlier at a stop-loss of 30%
of the premium collected (calendar: 30% of the net debit). Expiry: NSE nearest (incl. expiry day); MCX nearest with at
least 1 day left (expiry-day MCX options are thin). The EMA trade always uses an expiry with at least 1 day left.
Fills at the last traded price; no brokerage, taxes or slippage. State lives in paper.json on the `paper` branch.
"""
import datetime as dt, json, os, threading, time

import straddle as S

IST = S.IST
LOT_MULT = {"GOLD": 100}        # MCX gold: lot = 1 kg, premium quoted per 10 g (Angel lists lotsize 1)
STRATS = ["straddle", "strangle", "calendar", "ema"]
SL_PCT = 0.30
STRANGLE_OTM = 0.01
EMA_FAST, EMA_SLOW, BAR = 21, 50, 900
MIN_BARS = 60
TIMES = {"NSE": ("09:20", "15:15"), "MCX": ("09:15", "23:15")}
MAX_TRADES = 20000


def hm(s):
    return dt.time(*map(int, s.split(":")))


def plan(master, U, now):
    """Next 4 expiries: strikes {k: {CE, PE}}, the price each expiry's ATM is measured against, and the lot multiplier."""
    name, exch = U["name"], U["exch"]
    chain, futs, lot = {}, [], None
    for r in master:
        if r.get("name") != name or r.get("exch_seg") != exch:
            continue
        if r.get("instrumenttype") == U["itype"]:
            e = dt.datetime.strptime(r["expiry"], "%d%b%Y").date()
            if e >= now.date():
                chain.setdefault(e, {}).setdefault(float(r["strike"]) / 100, {})[r["symbol"][-2:]] = (r["token"], r["symbol"])
                lot = lot or int(float(r.get("lotsize") or 1))
        elif r.get("instrumenttype") == "FUTCOM":
            futs.append((dt.datetime.strptime(r["expiry"], "%d%b%Y").date(), r["token"], r["symbol"]))
    exps, src = [], {}
    for e in sorted(chain)[:4]:
        if U["index"]:
            src[e] = ("NSE", U["index"], U["label"])
        else:
            f = min((x for x in futs if x[0] >= e), default=None)
            if not f:
                continue
            src[e] = (exch, f[1], f[2])
        exps.append(e)
    legs = {e: {k: v for k, v in chain[e].items() if "CE" in v and "PE" in v} for e in exps}
    return {"exps": exps, "legs": legs, "src": src, "mult": LOT_MULT.get(name, lot or 1), "exch": exch,
            "mkt": "MCX" if exch == "MCX" else "NSE"}


def ema(vals, n):
    k, out, e = 2 / (n + 1), [], None
    for v in vals:
        e = v if e is None else e + k * (v - e)
        out.append(e)
    return out


class Paper:
    def __init__(self, state):
        self.st = state or {}
        for k, v in (("open", []), ("trades", []), ("ema", {}), ("done", {})):
            self.st.setdefault(k, v)
        self.plans, self.planned = {}, None
        self.dirty = self.event = False
        self.seeding = {}

    # ------------------------------------------------------------------ helpers
    def replan(self, master, now):
        self.plans = {}
        for U in S.UNDERLYINGS:
            try:
                self.plans[U["name"]] = plan(master, U, now)
            except Exception as e:
                print(f"WARN paper plan {U['name']}: {e}", flush=True)
        self.planned = now.date()

    def expiry(self, n, today, min_dte):
        return next((e for e in self.plans[n]["exps"] if (e - today).days >= min_dte), None)

    def ema_src(self, n, today):
        e = self.expiry(n, today, 1)
        return self.plans[n]["src"][e] if e else None

    @staticmethod
    def leg(P, e, k, typ, side):
        tok, sym = P["legs"][e][k][typ]
        return {"tok": tok, "exch": P["exch"], "sym": sym, "type": typ, "strike": k, "expiry": e.isoformat(), "side": side,
                "qty": P["mult"]}

    @staticmethod
    def pnl(p):
        return sum(l["side"] * (l["mark"] - l["entry"]) * l["qty"] for l in p["legs"])

    def close(self, p, now, reason):
        p["closed"], p["reason"] = now.isoformat(timespec="seconds"), reason
        for l in p["legs"]:
            l["exit"] = l["mark"]
        p["pnl"] = round(self.pnl(p), 2)
        self.st["open"].remove(p)
        self.st["trades"].append(p)
        self.st["trades"] = self.st["trades"][-MAX_TRADES:]
        self.dirty = self.event = True
        print(f"PAPER close {p['u']} {p['strategy']} {reason} pnl={p['pnl']}", flush=True)

    # ------------------------------------------------------------------ EMA bars
    def seed(self, key, jwt, n, src, now):
        """15-minute candles of the last 10 days for the EMA, fetched once per run in a background thread."""
        def run():
            try:
                S.DEADLINE[0] = max(S.DEADLINE[0], time.time() + 600)
                x, tok, _ = src
                c = S.candles(key, jwt, x, tok, now - dt.timedelta(days=10), now)
                E = self.st["ema"].get(n)
                if E and E.get("tok") == tok:
                    cur = int(time.time()) // BAR * BAR
                    bars = dict((int(t), v) for t, v in E["bars"])
                    bars.update({t: v for t, v in c.items() if t < cur})
                    E["bars"] = sorted([t, v] for t, v in bars.items())[-400:]
                    self.dirty = True
                    print(f"OK paper ema seed {n}: {len(c)} candles", flush=True)
            except Exception as e:
                print(f"WARN paper ema seed {n}: {type(e).__name__}: {str(e)[:160]}", flush=True)
        threading.Thread(target=run, daemon=True).start()

    def ema_bar(self, n, src, spot, now, key, jwt):
        """Adds the spot to the current 15-minute bar; on each newly completed bar checks for a 21/50 cross.
        Returns 'up' / 'down' when a fresh cross is found."""
        E = self.st["ema"].get(n)
        if not E or E.get("tok") != src[1]:   # new underlying future (MCX roll): start again
            E = self.st["ema"][n] = {"tok": src[1], "src": src[2], "bars": [], "last_eval": None, "side": (E or {}).get("side")}
        if self.seeding.get(n) != src[1]:   # once per run, and again after an MCX future roll
            self.seeding[n] = src[1]
            self.seed(key, jwt, n, src, now)
        t = int(now.timestamp()) // BAR * BAR
        bars = E["bars"]
        if bars and bars[-1][0] == t:
            bars[-1][1] = spot
        else:
            bars.append([t, spot])
        E["bars"] = bars[-400:]
        done = [b for b in E["bars"] if b[0] < t]
        if len(done) < MIN_BARS:
            E["status"] = f"warming up ({len(done)}/{MIN_BARS} bars)"
            return None
        if E["last_eval"] is not None and done[-1][0] <= E["last_eval"]:
            return None
        closes = [b[1] for b in done]
        f, s = ema(closes, EMA_FAST), ema(closes, EMA_SLOW)
        first = E["last_eval"] is None
        sig = None
        # every bar completed since the last check, oldest first; the latest cross wins
        for i in range(1, len(done)):
            if not first and done[i][0] > E["last_eval"]:
                if f[i - 1] <= s[i - 1] and f[i] > s[i]:
                    sig = ("up", done[i][0])
                elif f[i - 1] >= s[i - 1] and f[i] < s[i]:
                    sig = ("down", done[i][0])
        E.update(last_eval=done[-1][0], ema21=round(f[-1], 2), ema50=round(s[-1], 2), trend="up" if f[-1] > s[-1] else "down",
                 bar=done[-1][0], close=done[-1][1], status="ok")
        self.dirty = True
        if sig:
            E["last_cross"] = {"dir": sig[0], "t": sig[1]}
            print(f"PAPER ema cross {n} {sig[0]} at {dt.datetime.fromtimestamp(sig[1], IST):%d %b %H:%M}", flush=True)
            return sig[0]
        return None

    # ------------------------------------------------------------------ one step
    def step(self, key, jwt, now, open_mkt):
        """open_mkt: {'NSE': bool, 'MCX': bool} from the exchange hours. One quote call for prices, one for option legs."""
        today = now.date()
        live = {n: P for n, P in self.plans.items() if open_mkt.get(P["mkt"])}
        # drop stale positions first (a missed exit: workflow gap, holiday): close at the last price seen
        for p in list(self.st["open"]):
            if p["strategy"] != "ema" and p["day"] < today.isoformat():
                self.close(p, now, "closed at last price seen (no data at exit time)")
            elif p["strategy"] == "ema" and min(l["expiry"] for l in p["legs"]) < today.isoformat():
                self.close(p, now, "expired (last price seen)")
        if not live:
            return
        src = {}
        for n, P in live.items():
            for e in P["exps"][:3]:
                x, t, _ = P["src"][e]
                src.setdefault(x, set()).add(t)
        q1 = quotes(key, jwt, src)
        def px(q):
            return float(q.get("ltp") or 0) if q else 0.0
        def fresh(q):   # exchange holiday: the feed time is an older day
            ft = (q or {}).get("exchFeedTime") or (q or {}).get("exchTradeTime") or ""
            try:
                return dt.datetime.strptime(ft[:11], "%d-%b-%Y").date() == today
            except ValueError:
                return True
        ready = {}
        for n, P in live.items():
            sp = {e: px(q1.get(P["src"][e][1])) for e in P["exps"]}
            e0 = P["exps"][0] if P["exps"] else None
            if e0 and sp.get(e0) and fresh(q1.get(P["src"][e0][1])):
                ready[n] = sp
        # intended actions
        signals, wants = {}, []      # wants: (n, strategy, legs, meta)
        for n, sp in ready.items():
            P = live[n]
            o_t, x_t = (dt.datetime.combine(today, hm(s), IST) for s in TIMES[P["mkt"]])
            src_e = self.ema_src(n, today)
            if src_e and sp.get(self.expiry(n, today, 1)):
                sig = self.ema_bar(n, src_e, sp[self.expiry(n, today, 1)], now, key, jwt)
                if sig:
                    signals[n] = sig
                    self.st["ema"][n]["side"] = "PE" if sig == "up" else "CE"
            D = self.st["done"].setdefault(n, {})
            if o_t <= now < min(o_t + dt.timedelta(minutes=60), x_t):   # a late start (workflow gap) skips the day
                e = self.expiry(n, today, 0 if P["mkt"] == "NSE" else 1)
                if e and sp.get(e):
                    s = sp[e]
                    ks = sorted(P["legs"][e])
                    atm = min(ks, key=lambda k: abs(k - s))
                    if D.get("straddle") != today.isoformat():
                        wants.append((n, "straddle", [self.leg(P, e, atm, "CE", -1), self.leg(P, e, atm, "PE", -1)], s))
                    if D.get("strangle") != today.isoformat():
                        kc = min(ks, key=lambda k: abs(k - s * (1 + STRANGLE_OTM)))
                        kp = min(ks, key=lambda k: abs(k - s * (1 - STRANGLE_OTM)))
                        wants.append((n, "strangle", [self.leg(P, e, kc, "CE", -1), self.leg(P, e, kp, "PE", -1)], s))
                    f = next((x for x in P["exps"] if x > e), None)
                    if D.get("calendar") != today.isoformat() and f and atm in P["legs"][f]:
                        wants.append((n, "calendar", [self.leg(P, e, atm, "CE", -1), self.leg(P, e, atm, "PE", -1),
                                                      self.leg(P, f, atm, "CE", 1), self.leg(P, f, atm, "PE", 1)], s))
            side = self.st["ema"].get(n, {}).get("side")
            cur = next((p for p in self.st["open"] if p["u"] == n and p["strategy"] == "ema"), None)
            if side and (not cur or cur["legs"][0]["type"] != side):
                e = self.expiry(n, today, 1)
                if e and sp.get(e):
                    k = min(P["legs"][e], key=lambda k: abs(k - sp[e]))
                    wants.append((n, "ema", [self.leg(P, e, k, side, -1)], sp[e]))
        # one quote call for every leg: open positions + new ones
        toks = {}
        for p in self.st["open"]:
            if p["u"] in ready:
                for l in p["legs"]:
                    toks.setdefault(l["exch"], set()).add(l["tok"])
        for _, _, legs, _ in wants:
            for l in legs:
                toks.setdefault(l["exch"], set()).add(l["tok"])
        q2 = quotes(key, jwt, toks) if toks else {}
        # mark, stop-loss, exits, rolls
        for p in list(self.st["open"]):
            n = p["u"]
            if n not in ready:
                continue
            for l in p["legs"]:
                v = px(q2.get(l["tok"]))
                if v > 0:
                    l["mark"] = v
            p["mark_pnl"], p["marked"] = round(self.pnl(p), 2), now.isoformat(timespec="seconds")
            self.dirty = True
            x_t = dt.datetime.combine(today, hm(TIMES[live[n]["mkt"]][1]), IST)
            if p["strategy"] == "ema":
                side = self.st["ema"].get(n, {}).get("side")
                if side and p["legs"][0]["type"] != side:
                    self.close(p, now, f"21 EMA crossed {'above' if side == 'PE' else 'below'} 50 EMA")
                elif p["legs"][0]["expiry"] == today.isoformat() and now >= x_t:
                    self.close(p, now, "rolled at expiry")
            elif p["mark_pnl"] <= -p["sl"]:
                self.close(p, now, "stop-loss")
            elif now >= x_t:
                self.close(p, now, "exit time")
        # entries
        for n, strat, legs, spot in wants:
            if strat == "ema" and any(p["u"] == n and p["strategy"] == "ema" for p in self.st["open"]):
                continue   # the opposite position could not be closed this tick
            prices = [px(q2.get(l["tok"])) for l in legs]
            if not all(v > 0 for v in prices):
                continue
            for l, v in zip(legs, prices):
                l["entry"] = l["mark"] = v
            base = abs(sum(l["side"] * l["entry"] for l in legs))   # premium collected, or the calendar's net debit
            p = {"id": f"{n}-{strat}-{int(now.timestamp())}", "u": n, "strategy": strat, "opened": now.isoformat(timespec="seconds"),
                 "day": today.isoformat(), "spot": round(spot, 2), "legs": legs, "qty": legs[0]["qty"],
                 "premium": round(base, 2), "sl": round(base * SL_PCT * legs[0]["qty"], 2) if strat != "ema" else None,
                 "mark_pnl": 0.0, "marked": now.isoformat(timespec="seconds")}
            if strat == "ema":
                p["signal"] = (self.st["ema"][n].get("last_cross") or {}).get("dir")
            else:
                self.st["done"][n][strat] = today.isoformat()
            self.st["open"].append(p)
            self.dirty = self.event = True
            print(f"PAPER open {n} {strat} " + " ".join(f"{'S' if l['side'] < 0 else 'B'} {l['sym']}@{l['entry']}" for l in legs), flush=True)
        self.st["markets"] = {n: {"open": n in ready, "exch": P["mkt"]} for n, P in self.plans.items()}
        self.st["updated"] = now.isoformat(timespec="seconds")

    def dump(self):
        self.st["rules"] = {"sl_pct": SL_PCT, "strangle_otm": STRANGLE_OTM, "ema": [EMA_FAST, EMA_SLOW], "bar_minutes": BAR // 60,
                            "times": TIMES, "lots": {n: P["mult"] for n, P in self.plans.items()}}
        return json.dumps(self.st, separators=(",", ":"), default=str)


def quotes(key, jwt, toks):
    """S.quotes in chunks of 50 tokens (Angel's limit per call)."""
    out = {}
    for x, ts in toks.items():
        ts = sorted(ts)
        for i in range(0, len(ts), 50):
            out.update(S.quotes(key, jwt, {x: ts[i:i + 50]}))
    return out
