#!/bin/bash
# Publish data/live.json to the 'live' branch (a single commit, force-pushed, so it never triggers a Pages build).
# LIVE_ONCE=1: one snapshot. Otherwise: full snapshot every 15 minutes for ~5h45m plus 30-second ticks (scripts/tick.py),
# then start the next run (see below).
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
  [[ -s /tmp/straddle_series.json ]] || cp /tmp/prev_series.json /tmp/straddle_series.json   # straddle step failed: keep last lines
  # hand the snapshot to the 30-second ticker, which publishes it together with its ticks
  mkdir -p /tmp/base && cp /tmp/live.json /tmp/base/live.json.tmp && cp /tmp/straddle_series.json /tmp/base/straddle_series.json.tmp \
    && mv /tmp/base/straddle_series.json.tmp /tmp/base/straddle_series.json && mv /tmp/base/live.json.tmp /tmp/base/live.json
  if [[ -n "${TICK:-}" ]] && kill -0 "$TICK" 2>/dev/null; then return 0; fi
  blob=$(git hash-object -w /tmp/live.json)
  sblob=$(git hash-object -w /tmp/straddle_series.json)
  tree=$(printf '100644 blob %s\tlive.json\n100644 blob %s\tstraddle_series.json\n' "$blob" "$sblob" | git mktree)
  commit=$(git commit-tree "$tree" -m "live: $(date '+%Y-%m-%d %H:%M') IST")
  for i in 1 2 3; do git push -q -f origin "$commit:refs/heads/live" && return 0; sleep 5; done
  echo "WARN: push to live branch failed"; return 1
}
# Management interviews (scripts/interviews.py) -> data/interviews.json on main, committed only when something new is found.
# Works on a separate worktree of main so it never touches the running checkout.
interviews() {
  local W=/tmp/iv-main
  git fetch -q --depth 1 origin main || return 1
  if [[ ! -d $W ]]; then git worktree add -q --detach "$W" origin/main || return 1; else git -C "$W" rebase --abort 2>/dev/null; git -C "$W" reset -q --hard origin/main; fi
  [[ -s /tmp/iv-state.json ]] && cp /tmp/iv-state.json "$W/data/interviews_state.json"   # progress since the last commit
  timeout 600 python3 -I scripts/interviews.py "$W" --budget 420 || return 1
  cp "$W/data/interviews_state.json" /tmp/iv-state.json 2>/dev/null
  ( cd "$W" && git add data/interviews.json data/interviews_state.json 2>/dev/null
    git diff --cached --quiet -- data/interviews.json && exit 0          # state-only change: not worth a Pages build
    git commit -qm "interviews: $(date '+%Y-%m-%d %H:%M') IST" && for i in 1 2 3; do
      git push -q origin HEAD:main && exit 0; sleep 5; git fetch -q --depth 1 origin main && git rebase -q origin/main || exit 1; done )
}
# IPO list + GMP (scripts/ipo.sh -> 'ipo' branch): hourly, every day 08:00-23:00 IST
LAST_IPO=""
ipo_hourly() { local h; h=$(date +%Y%m%d%H); (( 10#$(date +%H) >= 8 && 10#$(date +%H) <= 23 )) || return 0; [[ "$h" == "$LAST_IPO" ]] && return 0; LAST_IPO=$h; bash scripts/ipo.sh || true; }
# active window: Mon-Fri 08:55 IST to midnight (NSE 09:15-15:30, MCX 09:00-23:55), plus the first 20 minutes after midnight
active() { local d hm; d=$(date +%u); hm=$((10#$(date +%H%M))); { [[ $d -le 5 && $hm -ge 855 ]] || [[ $d -ge 2 && $d -le 6 && $hm -le 20 ]]; }; }

if [[ "${LIVE_ONCE:-}" == 1 ]]; then push_live; echo "done"; exit 0; fi

# 30-second ticks (indices + straddles) for the whole run; it also publishes each 15-minute snapshot
TICK=""
if [[ -n "${ANGEL_API_KEY:-}" ]]; then
  python3 -I scripts/tick.py /tmp/base $(( START + 345 * 60 )) &
  TICK=$!
fi

# GitHub's cron does not fire reliably for this repo, so each run loops for ~5h45m (refreshing every 15 minutes while
# active) and then dispatches its own successor (workflow_dispatch from GITHUB_TOKEN is allowed to start a new run).
while (( $(date +%s) - START < 345 * 60 )); do
  if active; then push_live || echo "WARN: refresh failed"; interviews || echo "WARN: interviews failed"; fi
  ipo_hourly
  now=$(date +%s); nxt=$(( now - now % 900 + 900 + 30 ))   # 30 s after the next quarter hour
  (( nxt - START >= 345 * 60 )) && break
  sleep $(( nxt - now ))
done
[[ -n "$TICK" ]] && kill "$TICK" 2>/dev/null
if [[ -n "${GH_TOKEN:-}" ]]; then gh workflow run live.yml --ref main && echo "chained next run"; fi
echo "done"
