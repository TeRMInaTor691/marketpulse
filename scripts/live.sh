#!/bin/bash
# Publish data/live.json to the 'live' branch (a single commit, force-pushed, so it never triggers a Pages build).
# In market hours (Mon-Fri 09:10-15:40 IST) it loops every 5 minutes for up to ~3 hours (the next queued run carries on); otherwise it runs once.
set -u
export TZ=Asia/Kolkata
cd "$(git rev-parse --show-toplevel)"
git config user.name "marketpulse live"; git config user.email "routine@users.noreply.github.com"
START=$(date +%s)

push_live() {
  python3 -I scripts/live.py /tmp/live.json || return 1
  # Nifty ATM straddle (Angel One; skipped without its secrets). Carries today's series forward from the published live.json.
  { git fetch -q --depth 1 origin live 2>/dev/null && git show origin/live:live.json; } > /tmp/prev_live.json 2>/dev/null || echo '{}' > /tmp/prev_live.json
  { git fetch -q --depth 1 origin straddle-hist 2>/dev/null && git show origin/straddle-hist:hist.json; } > /tmp/hist.json 2>/dev/null || echo '{}' > /tmp/hist.json
  python3 -I scripts/straddle.py /tmp/live.json /tmp/prev_live.json /tmp/hist.json
  local blob tree commit
  blob=$(git hash-object -w /tmp/live.json)
  tree=$(printf '100644 blob %s\tlive.json\n' "$blob" | git mktree)
  commit=$(git commit-tree "$tree" -m "live: $(date '+%Y-%m-%d %H:%M') IST")
  for i in 1 2 3; do git push -q -f origin "$commit:refs/heads/live" && return 0; sleep 5; done
  echo "WARN: push to live branch failed"; return 1
}
in_market() { local d hm; d=$(date +%u); hm=$((10#$(date +%H%M))); [[ $d -le 5 && $hm -ge 910 && $hm -le 1540 ]]; }

push_live
[[ "${LIVE_ONCE:-}" == 1 ]] && { echo "done"; exit 0; }   # GitHub Actions: one snapshot per scheduled run
while in_market && (( $(date +%s) - START < 190 * 60 )); do
  now=$(date +%s); sleep $(( 300 - (now % 300) + 20 ))   # wake 20 s after each 5-minute mark
  in_market || break
  push_live
done
echo "done"
