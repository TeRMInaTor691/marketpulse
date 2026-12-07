#!/bin/bash
# Publish data/live.json to the 'live' branch (a single commit, force-pushed, so it never triggers a Pages build).
# LIVE_ONCE=1: one snapshot. Otherwise: loop every 15 minutes for ~5h45m, then start the next run (see below).
set -u
export TZ=Asia/Kolkata
cd "$(git rev-parse --show-toplevel)"
git config user.name "marketpulse live"; git config user.email "routine@users.noreply.github.com"
START=$(date +%s)

push_live() {
  timeout 300 python3 -I scripts/live.py /tmp/live.json || return 1
  # Nifty ATM straddle (Angel One; skipped without its secrets). Carries today's series forward from the published live.json.
  git fetch -q --depth 1 origin live 2>/dev/null
  git show origin/live:live.json > /tmp/prev_live.json 2>/dev/null || echo '{}' > /tmp/prev_live.json
  git show origin/live:straddle_series.json > /tmp/prev_series.json 2>/dev/null || echo '{}' > /tmp/prev_series.json
  rm -f /tmp/straddle_series.json
  { git fetch -q --depth 1 origin straddle-hist 2>/dev/null && git show origin/straddle-hist:hist.json; } > /tmp/hist.json 2>/dev/null || echo '{}' > /tmp/hist.json
  timeout 300 python3 -I scripts/straddle.py /tmp/live.json /tmp/prev_live.json /tmp/hist.json /tmp/prev_series.json /tmp/straddle_series.json
  local blob tree commit
  blob=$(git hash-object -w /tmp/live.json)
  [[ -s /tmp/straddle_series.json ]] || cp /tmp/prev_series.json /tmp/straddle_series.json   # straddle step failed: keep last lines
  sblob=$(git hash-object -w /tmp/straddle_series.json)
  tree=$(printf '100644 blob %s\tlive.json\n100644 blob %s\tstraddle_series.json\n' "$blob" "$sblob" | git mktree)
  commit=$(git commit-tree "$tree" -m "live: $(date '+%Y-%m-%d %H:%M') IST")
  for i in 1 2 3; do git push -q -f origin "$commit:refs/heads/live" && return 0; sleep 5; done
  echo "WARN: push to live branch failed"; return 1
}
# active window: Mon-Fri 08:55 IST to midnight (NSE 09:15-15:30, MCX 09:00-23:55), plus the first 20 minutes after midnight
active() { local d hm; d=$(date +%u); hm=$((10#$(date +%H%M))); { [[ $d -le 5 && $hm -ge 855 ]] || [[ $d -ge 2 && $d -le 6 && $hm -le 20 ]]; }; }

if [[ "${LIVE_ONCE:-}" == 1 ]]; then push_live; echo "done"; exit 0; fi

# GitHub's cron does not fire reliably for this repo, so each run loops for ~5h45m (refreshing every 15 minutes while
# active) and then dispatches its own successor (workflow_dispatch from GITHUB_TOKEN is allowed to start a new run).
while (( $(date +%s) - START < 345 * 60 )); do
  if active; then push_live || echo "WARN: refresh failed"; fi
  now=$(date +%s); nxt=$(( now - now % 900 + 900 + 30 ))   # 30 s after the next quarter hour
  (( nxt - START >= 345 * 60 )) && break
  sleep $(( nxt - now ))
done
if [[ -n "${GH_TOKEN:-}" ]]; then gh workflow run live.yml --ref main && echo "chained next run"; fi
echo "done"
