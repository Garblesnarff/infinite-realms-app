#!/usr/bin/env bash
# Real git checkout, no provider, production or GitHub traffic.
set -euo pipefail
ops=$(cd "$(dirname "$0")/.." && pwd)
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
export DEPLOY_REPO_DIR="$d/app" DEPLOY_STATE_DIR="$d/state" DEPLOY_GH_BIN="$d/gh"
export DEPLOY_ALERT_FILE="$d/log" DEPLOY_ALERTS_ENV="$d/no-env" HTTP_ALARM_LOGS="$d/missing"
export HTTP_ALARM_CURL="$d/curl" posts="$d/posts" tip=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
export live=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
touch "$posts"
cat > "$d/gh" <<'STUB'
#!/usr/bin/env bash
case "$*" in
  "issue comment 229 "*) echo "$*" >> "$posts" ;;
  *comments*) echo "${markers:-[]}" ;;
  *commits/main*) sleep "${delay:-0}"; echo "$tip" ;;
  *compare*) echo "${relation:-ahead}" ;;
  "run list "*"--workflow ci.yml --event push --branch main --commit $tip "*) echo "${ci:-success}" ;;
  *) exit 1 ;;
esac
STUB
echo 'echo "{\"commit\":\"$live\"}"' > "$d/curl"
chmod +x "$d/gh" "$d/curl"
git init -qb main "$d/app"
cd "$d/app"
echo a > private-name
git add private-name
git -c user.name=test -c user.email=test@example.org commit -qm base
git remote add origin .
git fetch -q origin main
git switch -qc docs/incident
bash "$ops/auto-deploy.sh" --dry-run
test ! -s "$posts"
bash "$ops/auto-deploy.sh"
grep -q docs/incident "$posts"
mv "$d/state/checkout-skip" "$d/last"
mkdir "$d/state/checkout-skip"
bash "$ops/auto-deploy.sh"
test "$(wc -l < "$posts")" -eq 1
rmdir "$d/state/checkout-skip"
mv "$d/last" "$d/state/checkout-skip"
if bash "$ops/auto-deploy.sh" --deploy-now; then exit 1; else test "$?" -eq 1; fi
git switch -q main
echo b >> private-name
bash "$ops/auto-deploy.sh"
test "$(wc -l < "$posts")" -eq 1
echo 1 > "$d/state/checkout-skip"
bash "$ops/auto-deploy.sh"
grep -q dirty "$posts"
if grep -q private-name "$posts"; then exit 1; fi
git -c user.name=test -c user.email=test@example.org commit -qam local
git remote set-url origin "$d/origin"
git init -q --bare -b main "$d/origin"
git push -q origin HEAD~:refs/heads/main
echo 1 > "$d/state/checkout-skip"
bash "$ops/auto-deploy.sh"
grep -q 'not an ancestor' "$posts"

alarm() { HTTP_ALARM_NOW=$1 bash "$ops/http-alarm.sh"; }
: > "$posts"
alarm 10000
touch "$d/state/HOLD"
alarm 12701
rm "$d/state/HOLD"
touch "$d/state/TRAIN"
alarm 12701
rm "$d/state/TRAIN"
test ! -s "$posts"
alarm 12700
ci=failure alarm 12701
markers='[{"created_at":"1970-01-01T03:30:00Z","body":"run M2 started"}]' alarm 12702
test ! -s "$posts"
# Exercise a sleeping gh with a short test-only timeout.
cat > "$d/timeout" <<'STUB'
#!/usr/bin/env bash
[ "$1" = 30 ] || exit 2
shift
exec "$real_timeout" 1 "$@"
STUB
chmod +x "$d/timeout"
real_timeout=$(command -v timeout) PATH="$d:$PATH" delay=5 alarm 12703 > "$d/out" 2>&1
grep -q 'deploy lag check unavailable' "$d/out"
grep -q 'no readable log' "$d/out"
test ! -s "$posts"
alarm 12704 &
first=$!
alarm 12704
wait "$first"
alarm 18000
test "$(wc -l < "$posts")" -eq 1
grep -q 'Deploy alarm' "$posts"
live=$tip alarm 19000
alarm 20000
alarm 22701
test "$(wc -l < "$posts")" -eq 2
# Simulate a host without flock while keeping the rest of its tools available.
(
  command() {
    if [ "$*" = "-v flock" ]; then return 1; fi
    builtin command "$@"
  }
  export -f command
  alarm 23000 > "$d/out" 2>&1
  grep -q 'deploy lag alarm unavailable: flock not found' "$d/out"
  bash "$ops/auto-deploy.sh" > "$d/out" 2>&1
  grep -q 'checkout alarm unavailable: flock not found' "$d/out"
)
echo 'PASS checkout and deploy lag alarms'
