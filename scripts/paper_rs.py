#!/usr/bin/env python3
"""Runs the Rust port of paper.py (rust/paper-rs) next to the Python engine, on the same prices. Stdlib only.

The Rust engine is a child process speaking one JSON message per line on stdin / stdout (see rust/paper-rs/src/main.rs).
It asks for quotes through this bridge: every quote the Python engine fetched in the same tick is replayed from TAPE,
so both engines decide on identical prices; anything else is fetched from Angel One. Its book is paper_rs.json on the
`paper-rs` branch. Timing: each engine's own decision time per tick, without the time spent waiting for quotes.
Any failure only switches the Rust engine off; the Python engine never depends on it.
"""
import collections, json, os, queue, subprocess, threading, time

import paper as PT

BIN = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "rust", "paper-rs", "target", "release", "paper-rs")
TAPE = {}            # token -> quote, everything fetched this tick
QT, T0 = [0.0], [0.0]
_orig = PT.quotes


def _taped(key, jwt, toks):
    t0 = time.perf_counter()
    try:
        out = _orig(key, jwt, toks)
    finally:
        QT[0] += time.perf_counter() - t0
    TAPE.update(out)
    return out


PT.quotes = _taped   # paper.py calls quotes() through its module globals, so this records the Python engine's quotes
SEEDS = []           # (underlying, token, [[t, close]..]) from the Python engine's EMA seed, replayed into Rust
PT.SEED_HOOKS.append(lambda n, tok, c: SEEDS.append((n, str(tok), sorted([int(t), float(v)] for t, v in c.items()))))


def begin():
    """Call right before the Python engine's step: a fresh tape, and its timer started."""
    TAPE.clear()
    QT[0], T0[0] = 0.0, time.perf_counter()


def py_ms():
    """The Python engine's step time since begin(), minus the time spent waiting for Angel One."""
    return (time.perf_counter() - T0[0] - QT[0]) * 1000


def plan_msg(plans):
    return [{"name": n, "exps": [e.isoformat() for e in P["exps"]],
             "legs": {e.isoformat(): [[float(k), str(v["CE"][0]), v["CE"][1], str(v["PE"][0]), v["PE"][1]] for k, v in P["legs"][e].items()]
                      for e in P["exps"]},
             "src": {e.isoformat(): [str(x) for x in P["src"][e]] for e in P["exps"]},
             "mult": int(P["mult"]), "exch": P["exch"], "mkt": P["mkt"]} for n, P in plans.items()]


def _q(v, p):
    s = sorted(v)
    return s[min(len(s) - 1, int(p * len(s)))]


class Rust:
    def __init__(self, state, binpath=BIN):
        self.ok, self.dirty, self.event = False, False, False
        self.times = collections.deque(maxlen=240)   # (python ms, rust ms, bridge round trip ms), recent ticks
        old = (state or {}).get("cmp") or {}
        self.total = dict({"n": 0, "py_ms": 0.0, "rs_ms": 0.0}, **(old.get("total") or {}))
        self.saved, self.last_cmp = old, {}
        if not binpath or not os.path.exists(binpath):
            print("SKIP paper-rs: the Rust engine is not built (or its book did not load)", flush=True)
            return
        try:
            self.p = subprocess.Popen([binpath], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)
            self.q = queue.Queue()
            threading.Thread(target=self._reader, daemon=True).start()
            self.ok = True
            r = self._call({"op": "init", "state": state or {}})
            print(f"OK paper-rs: Rust engine running ({r.get('open', 0)} open, {r.get('trades', 0)} closed){' ' + r['err'] if r.get('err') else ''}", flush=True)
        except Exception as e:
            self._fail("start", e)

    # ------------------------------------------------------------------ pipe
    def _reader(self):
        for line in self.p.stdout:
            self.q.put(line)
        self.q.put(None)

    def _send(self, m):
        self.p.stdin.write(json.dumps(m, separators=(",", ":"), default=str) + "\n")
        self.p.stdin.flush()

    def _call(self, m, key=None, jwt=None, timeout=60):
        self._send(m)
        while True:
            line = self.q.get(timeout=timeout)
            if line is None:
                raise RuntimeError("the Rust engine exited")
            r = json.loads(line)
            if r.get("op") != "quotes":
                return r
            self._send({"op": "q", "q": self._serve(key, jwt, r.get("toks") or {})})

    def _serve(self, key, jwt, toks):
        out, miss = {}, {}
        for x, ts in toks.items():
            for t in ts:
                if t in TAPE:
                    out[t] = TAPE[t]
                else:
                    miss.setdefault(x, set()).add(t)
        if miss:
            try:
                got = _orig(key, jwt, miss)
                TAPE.update(got)
                out.update(got)
            except Exception as e:
                print(f"WARN paper-rs quotes: {type(e).__name__}: {str(e)[:160]}", flush=True)
        return out

    def _fail(self, what, e):
        print(f"WARN paper-rs {what}: {type(e).__name__}: {str(e)[:200]} (Rust engine switched off for this run)", flush=True)
        self.ok = False
        try:
            self.p.kill()
        except Exception:
            pass

    # ------------------------------------------------------------------ same calls as paper.Paper
    def replan(self, plans):
        if not self.ok:
            return
        try:
            r = self._call({"op": "plan", "plans": plan_msg(plans)})
            if r.get("op") != "ok":
                raise RuntimeError(r.get("err"))
        except Exception as e:
            self._fail("plan", e)

    def step(self, key, jwt, now, open_mkt, py=None):
        if not self.ok:
            SEEDS.clear()
            return
        try:
            while SEEDS:
                n, tok, c = SEEDS.pop(0)
                self._call({"op": "seed", "n": n, "tok": tok, "c": c, "now": time.time()})
                self.dirty = True
            t0 = time.perf_counter()
            r = self._call({"op": "step", "now": now.timestamp(), "open": open_mkt}, key, jwt)
            rt = (time.perf_counter() - t0) * 1000
            if r.get("err"):
                print(f"WARN paper-rs step: {r['err']}", flush=True)
            self.dirty |= bool(r.get("dirty"))
            self.event |= bool(r.get("event"))
            if py is not None:
                rs = float(r.get("ms") or 0)
                self.times.append((py, rs, rt))
                self.total["n"] += 1
                self.total["py_ms"] = round(self.total["py_ms"] + py, 3)
                self.total["rs_ms"] = round(self.total["rs_ms"] + rs, 3)
        except Exception as e:
            self._fail("step", e)

    def view(self, now):
        if not self.ok:
            return None
        try:
            return self._call({"op": "view", "now": now.timestamp()}).get("v")
        except Exception as e:
            self._fail("view", e)

    def dump(self):
        if not self.ok:
            return None
        try:
            s = self._call({"op": "dump"}, timeout=120).get("s")
            s["cmp"] = self.stats()
            return json.dumps(s, separators=(",", ":"))
        except Exception as e:
            self._fail("dump", e)

    # ------------------------------------------------------------------ comparison for the page
    def stats(self):
        if not self.times:
            return dict(self.saved, total=self.total)
        py, rs, rt = ([t[i] for t in self.times] for i in range(3))
        return dict({"n": len(py), "py_avg": round(sum(py) / len(py), 4), "rs_avg": round(sum(rs) / len(rs), 4),
                     "py_p95": round(_q(py, 0.95), 4), "rs_p95": round(_q(rs, 0.95), 4), "rt_avg": round(sum(rt) / len(rt), 3),
                     "py_last": round(py[-1], 4), "rs_last": round(rs[-1], 4), "total": self.total}, **self.last_cmp)

    def compare(self, a, b):
        """Do the two books agree right now? Open positions (legs, P&L to the rupee, rolls) and trades closed today."""
        def book(v):
            out = {}
            for p in (v or {}).get("open") or []:
                out[(p["u"], p["strategy"], "open")] = (sorted((l["type"], l["strike"], l["expiry"]) for l in p["legs"]),
                                                       round(p.get("mark_pnl") or 0), len(p.get("adjust") or []))
            for t in (v or {}).get("today") or []:
                k = (t["u"], t["strategy"], "closed")
                out[k] = round(out.get(k, 0) + (t.get("pnl") or 0))
            return out
        A, B = book(a), book(b)
        diff = [f"{k[0]} {k[1]} ({k[2]})" for k in sorted(set(A) | set(B)) if A.get(k) != B.get(k)]
        self.last_cmp = {"same": not diff, "diff": diff[:6]} if a is not None else {}
        return self.stats()
