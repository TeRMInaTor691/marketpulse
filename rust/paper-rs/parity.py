#!/usr/bin/env python3
"""Parity + speed test: the Python engine (scripts/paper.py) and the Rust port (rust/paper-rs) on the same simulated market.

Usage: parity.py SCRIP_MASTER.json [DAYS]
Replays DAYS trading days (default 3) of 30-second ticks from 09:00 to 23:50 IST with a random-walk market (index +
MCX futures; options priced off the underlying, with bid/ask spreads from tight to wide and some one-sided books), runs
both engines through the same bridge tick.py uses, then compares their books field by field and prints the timings.
Exit code 1 when the books differ.
"""
import datetime as dt, json, math, os, random, statistics, subprocess, sys, timeit

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "..", "scripts"))
import straddle as S  # noqa: E402
import paper as PT  # noqa: E402
import paper_rs as RS  # noqa: E402

IST = S.IST
master = json.load(open(sys.argv[1]))
DAYS = int(sys.argv[2]) if len(sys.argv) > 2 else 3
NAMES = ("NIFTY", "BANKNIFTY", "CRUDEOIL", "GOLD", "SILVER")
info = {r["token"]: r for r in master if r.get("exch_seg") in ("NFO", "MCX") and r.get("name") in NAMES}
spot = {"99926000": 26000.0, "99926009": 59000.0}
fut_of = {}
for r in master:
    if r.get("instrumenttype") == "FUTCOM" and r.get("name") in NAMES:
        spot[r["token"]] = {"CRUDEOIL": 5300, "GOLD": 156000, "SILVER": 292000}[r["name"]] * 1.0
        fut_of.setdefault(r["name"], r["token"])
NOW = [None]


def underlying(r):
    if r["exch_seg"] == "NFO":
        return spot["99926000" if r["name"] == "NIFTY" else "99926009"]
    return spot[fut_of[r["name"]]]


def fake_quotes(key, jwt, toks):
    out, ft = {}, NOW[0].strftime("%d-%b-%Y %H:%M:%S")
    for x, ts in toks.items():
        assert len(ts) <= 50
        for t in ts:
            if t in spot:
                out[t] = {"symbolToken": t, "ltp": round(spot[t], 2), "exchFeedTime": ft}
                continue
            r = info[t]
            k, u = float(r["strike"]) / 100, underlying(r)
            dte = max((dt.datetime.strptime(r["expiry"], "%d%b%Y").date() - NOW[0].date()).days, 0) + 0.3
            sig = 0.15 * u * math.sqrt(dte / 365)
            z = (u - k) / sig
            c = (u - k) * 0.5 * (1 + math.erf(z / 2 ** .5)) + sig * math.exp(-z * z / 2) / (2 * math.pi) ** .5
            v = max(round(c if r["symbol"].endswith("CE") else c - (u - k), 2), 0.05)
            w = (0.004, 0.03, 0.12, None)[int(t) % 4]       # tight, medium, wide spreads; one in four one-sided
            q = {"symbolToken": t, "ltp": v, "exchFeedTime": ft}
            if w is not None:
                q["depth"] = {"buy": [{"price": round(max(v * (1 - w / 2), 0.05), 2)}], "sell": [{"price": round(v * (1 + w / 2) + 0.05, 2)}]}
            else:
                q["depth"] = {"buy": [{"price": 0}], "sell": [{"price": round(v * 1.02, 2)}]}
            out[t] = q
    return out


def no_history(*a, **k):   # no candle seed in the simulation (a seed thread merging bars would race the main loop)
    raise RuntimeError("no history in the simulation")


S.quotes = fake_quotes
S.candles = no_history

py = PT.Paper({})
rs = RS.Rust({})
assert rs.ok, "Rust engine did not start (build it: cargo build --release --manifest-path rust/paper-rs/Cargo.toml)"
random.seed(1)
day = dt.date(2026, 12, 14)
ticks = 0
for d in range(DAYS):
    t = dt.datetime.combine(day + dt.timedelta(days=d), dt.time(9, 0), IST)
    py.replan(master, t)
    rs.replan(py.plans)
    while t.time() < dt.time(23, 50):
        NOW[0] = t
        for k in spot:
            spot[k] *= 1 + random.gauss(0, 0.0006)
        mk = {"NSE": dt.time(9, 15) <= t.time() <= dt.time(15, 30), "MCX": True}
        RS.begin()
        py.step("k", "j", t, mk)
        rs.step("k", "j", t, mk, RS.py_ms())
        if ticks % 60 == 0:
            rs.compare(py.view(t), rs.view(t))
        ticks += 1
        t += dt.timedelta(seconds=30)
    print(f"day {d + 1}: {len(py.st['trades'])} trades so far (Python), rust ok={rs.ok}", flush=True)

A, B = json.loads(py.dump()), json.loads(rs.dump())
MISSING = object()
diffs = []


def same(a, b, path):
    if len(diffs) >= 25:
        return
    if a is MISSING or a is None:
        a = None
    if b is MISSING or b is None:
        b = None
    if isinstance(a, bool) or isinstance(b, bool):
        if a != b:
            diffs.append(f"{path}: {a!r} vs {b!r}")
    elif isinstance(a, (int, float)) and isinstance(b, (int, float)):
        if abs(a - b) > 1e-6 * max(1.0, abs(a)):
            diffs.append(f"{path}: {a!r} vs {b!r}")
    elif isinstance(a, dict) and isinstance(b, dict):
        for k in sorted(set(a) | set(b)):
            if path == "" and k in ("rules", "cmp"):
                continue
            same(a.get(k, MISSING), b.get(k, MISSING), f"{path}.{k}")
    elif isinstance(a, (list, tuple)) and isinstance(b, (list, tuple)):
        if len(a) != len(b):
            diffs.append(f"{path}: length {len(a)} vs {len(b)}")
        for i, (x, y) in enumerate(zip(a, b)):
            same(x, y, f"{path}[{i}]")
    elif a != b:
        diffs.append(f"{path}: {a!r} vs {b!r}")


same(A, B, "")
from collections import Counter  # noqa: E402
print("\nPython book:", Counter((x["u"], x["strategy"]) for x in A["trades"]).most_common())
print("open", len(A["open"]), "/", len(B["open"]), " trades", len(A["trades"]), "/", len(B["trades"]),
      " rolls", sum(len(x.get("adjust") or []) for x in A["trades"] + A["open"]), "/", sum(len(x.get("adjust") or []) for x in B["trades"] + B["open"]))
print("EMA:", {n: (E.get("status"), (E.get("last_cross") or {}).get("dir")) for n, E in A["ema"].items()})
print("total P&L Python", round(sum(x["pnl"] for x in A["trades"]), 2), " Rust", round(sum(x["pnl"] for x in B["trades"]), 2))

pyv = [x[0] for x in rs.times]
rsv = [x[1] for x in rs.times]
tot = rs.total
print(f"\nDecision time per tick over {tot['n']} ticks (waiting for quotes excluded):")
print(f"  Python: mean {tot['py_ms'] / tot['n']:.3f} ms   (last {len(pyv)}: median {statistics.median(pyv):.3f}, p95 {RS._q(pyv, .95):.3f}, max {max(pyv):.3f})")
print(f"  Rust:   mean {tot['rs_ms'] / tot['n']:.3f} ms   (last {len(rsv)}: median {statistics.median(rsv):.3f}, p95 {RS._q(rsv, .95):.3f}, max {max(rsv):.3f})")
print(f"  bridge round trip for the Rust step (pipe + JSON): {statistics.mean(x[2] for x in rs.times):.3f} ms")
n = 20000
pyns = timeit.timeit(lambda: PT.delta(26050.0, 26100.0, 0.02, 120.5, "CE", False), number=n) / n * 1e9
rb = json.loads(subprocess.run([RS.BIN, "--bench"], capture_output=True, text=True, check=True).stdout)
print(f"  one option delta (implied vol by 60-step bisection): Python {pyns / 1000:.1f} µs, Rust {rb['delta_ns'] / 1000:.2f} µs ({pyns / rb['delta_ns']:.0f}x)")
print(json.dumps({"py_ms": tot["py_ms"] / tot["n"], "rs_ms": tot["rs_ms"] / tot["n"], "delta_py_ns": pyns, "delta_rs_ns": rb["delta_ns"], "diffs": len(diffs)}))
if diffs:
    print(f"\nBOOKS DIFFER ({len(diffs)}{'+' if len(diffs) >= 25 else ''}):")
    print("\n".join(diffs))
    sys.exit(1)
print("\nPARITY OK: identical books")
