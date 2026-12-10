#!/bin/bash
# Publish ipo.json + ipo_hist.json (scripts/ipo.py) to the 'ipo' branch: one force-pushed commit, so it never triggers a Pages build.
# Called hourly by scripts/live.sh, and by .github/workflows/ipo.yml (manual / backup schedule).
set -u
cd "$(git rev-parse --show-toplevel)"
git config user.name "marketpulse ipo"; git config user.email "routine@users.noreply.github.com"
D=$(mktemp -d)
git fetch -q --depth 1 origin ipo 2>/dev/null && git show origin/ipo:ipo_hist.json > "$D/prev_hist.json" 2>/dev/null || echo '{}' > "$D/prev_hist.json"
git show origin/ipo:ipo.json > "$D/prev_ipo.json" 2>/dev/null || echo '{}' > "$D/prev_ipo.json"
timeout 420 python3 -I scripts/ipo.py "$D/out" "$D/prev_hist.json" || { echo "WARN: ipo fetch failed"; exit 1; }
a=$(git hash-object -w "$D/out/ipo.json"); b=$(git hash-object -w "$D/out/ipo_hist.json")
tree=$(printf '100644 blob %s\tipo.json\n100644 blob %s\tipo_hist.json\n' "$a" "$b" | git mktree)
commit=$(git commit-tree "$tree" -m "ipo: $(TZ=Asia/Kolkata date '+%Y-%m-%d %H:%M') IST")
for i in 1 2 3; do git push -q -f origin "$commit:refs/heads/ipo" && { echo "ipo published"; exit 0; }; sleep 5; done
echo "WARN: push to ipo branch failed"; exit 1
