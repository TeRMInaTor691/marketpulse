#!/usr/bin/env python3
"""30-second price ticks for the Live page: Nifty 50, Nifty Bank and Sensex, and every ATM straddle. Stdlib only.

Usage: tick.py BASE_DIR END_EPOCH        (started in the background by live.sh; runs until END_EPOCH)
  BASE_DIR/live.json, BASE_DIR/straddle_series.json   the last full 15-minute snapshot (live.sh replaces them atomically)

Every 30 seconds while NSE (09:15-15:30) or MCX (09:00-23:55) is open it logs in once to Angel One, quotes the indices and
each expiry's ATM call + put (strike re-picked every tick), and force-pushes a single commit to the `live` branch holding
  live.json, straddle_series.json          the full snapshot, unchanged
  t/<slot>.json                            this tick; <slot> = epoch seconds rounded down to 30 (the last 12 are kept)
GitHub's raw file server caches a path for 5 minutes, so the page reads ticks by their time-slot name (a new path every
30 seconds is always fresh) instead of re-reading one file. Each tick carries the last 30 minutes of ticks, so a page
opened mid-session draws a recent tail at once. It also pushes when the snapshot changes while markets are shut.
"""
import datetime as dt, json, os, subprocess, sys, time, urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import straddle as S  # noqa: E402  (login, quotes, contracts, UNDERLYINGS, SCRIP)
import paper as PT  # noqa: E402  (paper trading, `paper` branch)

BASE, END = sys.argv[1], float(sys.argv[2])
IST = S.IST
INDICES = [("Nifty 50", "NSE", "99926000"), ("Nifty Bank", "NSE", "99926009"), ("Sensex", "BSE", "99919000")]
TAIL = 30 * 60      # seconds of ticks carried in each file
KEEP = 12           # tick files kept on the branch


def git(*a, inp=None):
    return subprocess.run(["git", *a], input=inp, capture_output=True, text=True, check=True).stdout.strip()


def blob(data):
    return git("hash-object", "-w", "--stdin", inp=data)


def push(files, note, branch="live"):
    """files: {path: text}; one commit with exactly these files, force-pushed to `branch` (default `live`)."""
    rows, sub = [], {}
    for p, txt in files.items():
        if "/" in p:
            d, n = p.split("/", 1)
            sub.setdefault(d, []).append(f"100644 blob {blob(txt)}\t{n}")
        else:
            rows.append(f"100644 blob {blob(txt)}\t{p}")
    for d, r in sub.items():
        rows.append(f"040000 tree {git('mktree', inp=chr(10).join(r) + chr(10))}\t{d}")
    tree = git("mktree", inp="\n".join(rows) + "\n")
    commit = git("commit-tree", tree, "-m", note)
    for k in range(3):
        if subprocess.run(["git", "push", "-q", "-f", "origin", f"{commit}:refs/heads/{branch}"], capture_output=True).returncode == 0:
            return True
        time.sleep(3)
    print(f"WARN tick: push to {branch} failed", flush=True)
    return False


def open_now(h, now):
    o0, c0 = (dt.datetime.combine(now.date(), dt.time(*map(int, x.split(":"))), IST) for x in h)
    return now.weekday() < 5 and o0 <= now <= c0 + dt.timedelta(minutes=2)


def read(p):
    try:
        return open(p).read()
    except OSError:
        return None


def main():
    key = jwt = master = None
    plans, planned = {}, None
    ticks = []          # recent ticks (dicts), newest last
    base_sig = None
    fails = 0
    try:   # paper-trading state carried over from the previous run
        subprocess.run(["git", "fetch", "-q", "--depth", "1", "origin", "paper"], capture_output=True, timeout=60)
        paper = PT.Paper(json.loads(git("show", "origin/paper:paper.json")))
    except Exception:
        paper = PT.Paper({})
    paper_push = 0.0
    while time.time() < END:
        now = dt.datetime.now(IST)
        nse, mcx = open_now(("09:15", "15:30"), now), open_now(("09:00", "23:55"), now)
        lj, sj = read(os.path.join(BASE, "live.json")), read(os.path.join(BASE, "straddle_series.json"))
        sig = (len(lj or ""), hash(lj), hash(sj))
        tick = None
        if (nse or mcx) and lj:
            try:
                if not key:
                    key, jwt = S.login()
                    if not key:
                        print("SKIP tick: Angel One secrets not set", flush=True)
                        return
                if master is None or planned != now.date():
                    master = json.loads(urllib.request.urlopen(S.SCRIP, timeout=120).read())
                    plans = {U["name"]: S.contracts(master, U, now) for U in S.UNDERLYINGS}
                    paper.replan(master, now)
                    planned, master = now.date(), True   # plans kept; drop the 39 MB list
                tick = one_tick(key, jwt, plans, now, nse, mcx)
                fails = 0
                try:
                    paper.step(key, jwt, now, {"NSE": nse, "MCX": mcx})
                    if tick:   # live paper P&L for the page, every 30 s
                        tick["pt"] = paper.view(now)
                except Exception as e:
                    print(f"WARN paper: {type(e).__name__}: {str(e)[:160]}", flush=True)
            except Exception as e:
                fails += 1
                print(f"WARN tick: {type(e).__name__}: {str(e)[:160]}", flush=True)
                if "Invalid Token" in str(e) or "AG8001" in str(e) or fails >= 3:
                    key = None   # log in again next time
                    time.sleep(10)
        if tick:
            ticks = [t for t in ticks if tick["t"] - t["t"] <= TAIL] + [tick]
            slot = tick["t"] - tick["t"] % 30
            files = {"live.json": lj, "straddle_series.json": sj or "{}"}
            out = dict(tick, tail=tails(ticks))
            files["tick.json"] = json.dumps(out, separators=(",", ":"))
            for t in ticks[-KEEP:]:
                s = t["t"] - t["t"] % 30
                files[f"t/{s}.json"] = files["tick.json"] if s == slot else t["_file"]
            tick["_file"] = files["tick.json"]
            if push(files, f"tick: {now:%Y-%m-%d %H:%M:%S} IST"):
                base_sig = sig
        elif lj and sig != base_sig:   # markets shut: still publish a fresh snapshot
            if push({"live.json": lj, "straddle_series.json": sj or "{}"}, f"live: {now:%Y-%m-%d %H:%M} IST"):
                base_sig = sig
        if paper.dirty and (paper.event or time.time() - paper_push >= 120):
            if push({"paper.json": paper.dump()}, f"paper: {now:%Y-%m-%d %H:%M:%S} IST", branch="paper"):
                paper.dirty = paper.event = False
                paper_push = time.time()
        nxt = (time.time() // 30 + 1) * 30 + 4      # 4 s after the next half-minute
        time.sleep(max(1.0, nxt - time.time()))
    if paper.dirty:
        push({"paper.json": paper.dump()}, f"paper: {dt.datetime.now(IST):%Y-%m-%d %H:%M:%S} IST", branch="paper")


def one_tick(key, jwt, plans, now, nse, mcx):
    """Two quote calls: every price source (indices, MCX futures), then every expiry's ATM call + put."""
    src = {}
    if nse:
        for _, x, t in INDICES:
            src.setdefault(x, set()).add(t)
    for U in S.UNDERLYINGS:
        if (U["exch"] == "MCX" and mcx) or (U["exch"] != "MCX" and nse):
            for x, t, _ in plans[U["name"]][3].values():
                src.setdefault(x, set()).add(t)
    q1 = S.quotes(key, jwt, {x: sorted(v) for x, v in src.items()})
    out = {"t": int(now.timestamp()), "updated": now.isoformat(timespec="seconds"), "idx": {}, "st": {}}
    if nse:
        for name, _, t in INDICES:
            q = q1.get(t)
            if q and float(q.get("ltp") or 0):
                out["idx"][name] = {"last": float(q["ltp"]), "prev": float(q.get("close") or 0) or None, "high": float(q.get("high") or 0) or None,
                                    "low": float(q.get("low") or 0) or None, "chg_pct": float(q.get("percentChange") or 0)}
    pick, legs_q = {}, {}
    for U in S.UNDERLYINGS:
        if not ((U["exch"] == "MCX" and mcx) or (U["exch"] != "MCX" and nse)):
            continue
        exps, monthly, legs, src_e = plans[U["name"]]
        for e in exps:
            if e < now.date() or src_e[e][1] not in q1:
                continue
            spot = float(q1[src_e[e][1]]["ltp"])
            k = min(legs[e], key=lambda s: abs(s - spot))
            pick[(U["name"], e)] = (k, spot, legs[e][k])
            legs_q.setdefault(U["exch"], []).extend([legs[e][k]["CE"], legs[e][k]["PE"]])
    if legs_q:
        q2 = S.quotes(key, jwt, legs_q)
        for (n, e), (k, spot, lg) in pick.items():
            ce, pe = q2.get(lg["CE"]), q2.get(lg["PE"])
            if not ce or not pe:
                continue
            v = round(float(ce["ltp"]) + float(pe["ltp"]), 2)
            out["st"].setdefault(n, {})[e.isoformat()] = {"strike": k, "ce": float(ce["ltp"]), "pe": float(pe["ltp"]), "value": v,
                                                         "spot": round(spot, 2), "pct_spot": round(v / spot * 100, 3)}
    if not out["idx"] and not out["st"]:
        return None
    print(f"OK tick {now:%H:%M:%S} " + " ".join(f"{n}={v['last']}" for n, v in out["idx"].items())
          + f" straddles={sum(len(v) for v in out['st'].values())}", flush=True)
    return out


def tails(ticks):
    idx, st = {}, {}
    for t in ticks:
        for n, v in t["idx"].items():
            idx.setdefault(n, []).append([t["t"], v["last"]])
        for n, ex in t["st"].items():
            for e, v in ex.items():
                st.setdefault(n, {}).setdefault(e, []).append([t["t"], v["value"], v["strike"], v["spot"]])
    return {"idx": idx, "st": st}


if __name__ == "__main__":
    main()
