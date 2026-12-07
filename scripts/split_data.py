#!/usr/bin/env python3
"""Split the two big data files into a small index + pieces the pages load on demand (stdlib only).

Usage: split_data.py DATA_DIR
  concalls.json -> cc_index.json (counts, chart, company list, quarter list)
                   cc/q-<QUARTER>.json (that quarter's transcripts)   cc/c-<X>.json (calls of companies whose symbol starts with X)
  guidance.json -> gd_index.json (labels, units, per-quarter verdict counts)   gd/<QUARTER>.json (that quarter's calls)
Run after publish_site.py (market-jobs cloud/site.sh). The full files stay in place for anything else that reads them.
"""
import collections, json, os, shutil, sys

D = sys.argv[1]
dump = lambda obj, *p: json.dump(obj, open(os.path.join(D, *p), "w"), separators=(",", ":"), ensure_ascii=False)
qkey = lambda q: q[4:] + q[1]   # Q2FY27 -> "272": financial year, then quarter


def fresh(sub):
    p = os.path.join(D, sub)
    shutil.rmtree(p, ignore_errors=True)
    os.makedirs(p)


def concalls():
    C = json.load(open(os.path.join(D, "concalls.json")))
    comps = C.get("companies") or []
    fresh("cc")
    rows = [(c, k) for c in comps for k in c["calls"]]
    with_t = [(c, k) for c, k in rows if k[2]]
    years = collections.Counter("FY" + k[1][4:] for _, k in with_t if k[1])
    quarters = sorted({k[1] for _, k in with_t if k[1]}, key=qkey, reverse=True)[:16]
    for q in quarters:
        dump([[c["s"], k[0], k[2]] for c, k in with_t if k[1] == q], "cc", f"q-{q}.json")
    buckets = collections.defaultdict(dict)
    for c in comps:
        buckets[c["s"][:1].upper()][c["s"]] = c["calls"]
    for b, v in buckets.items():
        dump(v, "cc", f"c-{b}.json")
    dump({"asof": C.get("asof"), "bse": C.get("bse"), "calls": len(rows), "transcripts": len(with_t),
          "refreshed": max((c.get("refreshed") or "" for c in comps), default=""),
          "years": sorted([fy, n] for fy, n in years.items() if fy >= "FY14"),
          "quarters": [[q, sum(1 for _, k in with_t if k[1] == q)] for q in quarters],
          "companies": [[c["s"], c["n"], c.get("sec"), c.get("seg"), c.get("refreshed"), sum(1 for k in c["calls"] if k[2])] for c in comps]},
         "cc_index.json")
    return len(comps), len(quarters), len(buckets)


def guidance():
    G = json.load(open(os.path.join(D, "guidance.json")))
    fresh("gd")
    byq = collections.defaultdict(list)
    for c in G.get("companies") or []:
        for k in c["calls"]:
            byq[k["q"]].append({**k, "s": c["s"], "n": c["n"], "seg": c.get("seg"), "sec": c.get("sec")})
    for q, v in byq.items():
        dump(v, "gd", f"{q}.json")
    counts = {q: dict(collections.Counter(k["verdict"] for k in v), total=len(v)) for q, v in byq.items()}
    dump({k: G.get(k) for k in ("asof", "checked", "labels", "units")} | {"quarters": counts}, "gd_index.json")
    return len(byq)


if __name__ == "__main__":
    print("concalls: %d companies, %d quarter files, %d company buckets" % concalls())
    print("guidance: %d quarter files" % guidance())
