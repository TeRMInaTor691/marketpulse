#!/bin/bash
# One-time 15-minute history for the current straddle expiries (Angel One historical API, which throttles hard).
# Progress lives in hist.json on the 'straddle-hist' branch (a single commit, force-pushed); the 15-minute live run merges it.
set -u
export TZ=Asia/Kolkata
cd "$(git rev-parse --show-toplevel)"
git config user.name "marketpulse backfill"; git config user.email "routine@users.noreply.github.com"
{ git fetch -q --depth 1 origin straddle-hist 2>/dev/null && git show origin/straddle-hist:hist.json; } > /tmp/hist.json 2>/dev/null || echo '{}' > /tmp/hist.json
push() {
  local blob tree commit
  blob=$(git hash-object -w /tmp/hist.json)
  tree=$(printf '100644 blob %s\thist.json\n' "$blob" | git mktree)
  commit=$(git commit-tree "$tree" -m "straddle history: $(date '+%Y-%m-%d %H:%M') IST")
  for i in 1 2 3; do git push -q -f origin "$commit:refs/heads/straddle-hist" && return 0; sleep 5; done
  echo "WARN: push to straddle-hist failed"; return 1
}
# save progress every 5 minutes while the (slow, patient) backfill runs, and once more at the end
( while sleep 300; do push >/dev/null 2>&1; done ) & SAVER=$!
python3 -I scripts/straddle.py --backfill /tmp/hist.json
kill $SAVER 2>/dev/null
push && echo "saved"
# keep going (one run after another) until every current expiry is complete
if [[ -n "${GH_TOKEN:-}" ]] && python3 -I -c "import json,sys; H=json.load(open('/tmp/hist.json')); sys.exit(0 if any(not s['complete'] for n,v in H.items() if n!='_spot' for s in v.values()) else 1)"; then
  gh workflow run straddle-backfill.yml --ref main && echo "chained next backfill run"
fi
