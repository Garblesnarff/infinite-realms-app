#!/usr/bin/env bash
# End-to-end cases for the post-deploy smoke in ops/auto-deploy.sh (#2293).
# Runs the real script against a scratch git repo (a bare "origin" plus a
# clone), with stub bun/bunx/pm2/node/rsync/chown and a stub `gh`, as
# ops/tests/merge-train-hold.sh does.
#
#   1. No smoke env file: log, exit status, stub calls and state files are
#      identical to the script with every "post-deploy smoke" block cut out.
#   2. Smoke configured and passing: it runs after "Deploy complete" with the
#      deployed SHA and the app dir; exit 0.
#   3. Smoke failing: exit 1 and a "DEPLOY SMOKE FAILED" line.
#   4. SMOKE_FAILED present: "hold smoke", nothing fetched/built/restarted,
#      --deploy-now refuses; no second alert inside the hour; removing the file
#      deploys again and clears the alert to RECOVERED.
#   5. Configured but smoke.sh missing: an ALERT, the deploy still completes.
#   6. The whole chain with the real smoke.sh: a 422 on the DM save holds the
#      next tick.
#
#   bash ops/tests/smoke-deploy.sh
#
# Needs bash, git and jq. Touches nothing outside a temp dir.
set -euo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SCRIPT="$HERE/../auto-deploy.sh"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

mkdir -p "$TMP/bin"
for b in bun bunx pm2 node rsync chown; do
  printf '#!/usr/bin/env bash\necho "stub %s $*" >> "$STUB_LOG"\n' "$b" > "$TMP/bin/$b"
done
printf '#!/usr/bin/env bash\n[ "$1" = api ] && { echo "[]"; exit 0; }\n{ echo "gh $*"; cat; } >> "$GH_LOG"\n' > "$TMP/bin/gh"
# A stand-in smoke.sh: records how it was called; exits $SMOKE_RC.
cat > "$TMP/bin/fake-smoke.sh" <<'STUB'
#!/usr/bin/env bash
echo "smoke $* app=$SMOKE_APP_DIR env=$SMOKE_ENV_FILE" >> "$STUB_LOG"
echo "fake smoke ran"
exit "${SMOKE_RC:-0}"
STUB
chmod +x "$TMP/bin"/*
: > "$TMP/smoke.env"

export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
# The stub pm2 never reports a pid, so the #422 handoff falls back at once.
export DEPLOY_HANDOFF_WAIT_SECONDS=1
export GIT_AUTHOR_DATE=2026-09-25T00:00:00Z GIT_COMMITTER_DATE=2026-09-25T00:00:00Z

# setup <dir> <moved|still>: a clone whose origin/main is one commit ahead
# (moved) or level with it (still), and a fresh state dir.
setup() {
  local d=$1
  git init -q --bare -b main "$d/origin.git"
  git clone -q "$d/origin.git" "$d/repo" 2> /dev/null
  mkdir -p "$d/repo/app/server-bun" "$d/repo/app/dist" "$d/state"
  touch "$d/repo/app/bun.lock" "$d/repo/app/server-bun/.keep" "$d/repo/app/dist/index.html"
  git -C "$d/repo/app" add -A && git -C "$d/repo/app" commit -qm one && git -C "$d/repo/app" push -q origin HEAD:main
  if [ "$2" = moved ]; then
    git clone -q "$d/origin.git" "$d/pusher" 2> /dev/null
    git -C "$d/pusher" commit -q --allow-empty -m two && git -C "$d/pusher" push -q origin HEAD:main
  fi
}

# deploy <dir> <script> [args...]: run with every host path pointed into <dir>.
# DEPLOY_SMOKE_ENV / DEPLOY_SMOKE_SCRIPT pass through from the caller; the
# smoke env defaults to a path that does not exist ("not configured").
deploy() {
  local d=$1 s=$2; shift 2
  RC=0
  STUB_LOG="$d/stub.log" GH_LOG="$d/gh.log" DEPLOY_REPO_DIR="$d/repo/app" DEPLOY_STATE_DIR="$d/state" \
    DEPLOY_ALERT_FILE="$d/alerts.log" DEPLOY_ALERTS_ENV="$d/none.env" \
    DEPLOY_STAGING_ROOT="$d/staging" DEPLOY_BIN_PATH="$TMP/bin" DEPLOY_GH_BIN="$TMP/bin/gh" \
    DEPLOY_SMOKE_ENV="${DEPLOY_SMOKE_ENV:-$d/no-smoke.env}" \
    bash "$s" "$@" > "$d/out.raw" 2>&1 || RC=$?
  sed -e 's/^\[[0-9-]* [0-9:]*\] //' -e "s#$d#<D>#g" "$d/out.raw" > "$d/out"
  OUT=$(<"$d/out")
}

pass=0 fail=0
ok() { pass=$((pass + 1)); echo "ok   $1"; }
bad() { fail=$((fail + 1)); printf 'FAIL %s\n%s\n' "$1" "$2"; }
expect() { local n=$1; shift; if "$@"; then ok "$n"; else bad "$n" "$OUT"; fi; }
has() { grep -qF -- "$1" <<< "$OUT"; }
hasnt() { ! grep -qF -- "$1" <<< "$OUT"; }
head_of() { git -C "$1/origin.git" rev-parse main; }

# 1. Not configured: identical to the script without any smoke block.
BASE="$TMP/baseline.sh"
sed '/^# --- post-deploy smoke/,/^# --- end post-deploy smoke/d' "$SCRIPT" > "$BASE"
expect "baseline really lacks the smoke blocks" test "$(grep -c SMOKE "$BASE")" = 0
for shape in moved still; do
  A="$TMP/new-$shape" B="$TMP/old-$shape"
  setup "$A" "$shape"; setup "$B" "$shape"
  deploy "$A" "$SCRIPT"; RA=$RC; OA=$OUT
  deploy "$B" "$BASE"; RB=$RC; OB=$OUT
  OUT="new rc=$RA old rc=$RB"$'\n'"$(diff <(echo "$OA") <(echo "$OB") || true)"
  expect "not configured ($shape): identical log + rc" test "$OA" = "$OB" -a "$RA" = "$RB"
  expect "not configured ($shape): identical stub calls" \
    test "$(sed "s#$A#<D>#g" "$A/stub.log" 2> /dev/null)" = "$(sed "s#$B#<D>#g" "$B/stub.log" 2> /dev/null)"
  expect "not configured ($shape): identical state files" test "$(ls "$A/state")" = "$(ls "$B/state")"
done
expect "not configured (moved) really deployed" grep -q "Deploy complete" "$TMP/new-moved/out.raw"

export DEPLOY_SMOKE_ENV="$TMP/smoke.env" DEPLOY_SMOKE_SCRIPT="$TMP/bin/fake-smoke.sh"

# 2. Configured, passing.
D="$TMP/pass"; setup "$D" moved
echo fallback >> "$D/repo/app/bun.lock"
echo local > "$D/repo/app/local-file"
mkdir "$D/repo/app/local-dir"
echo local > "$D/repo/app/local-dir/keep"
deploy "$D" "$SCRIPT"
expect "dirty lockfile: deployed new main" test "$(git -C "$D/repo/app" rev-parse HEAD)" = "$(head_of "$D")"
expect "untracked file survives deployment" grep -qx local "$D/repo/app/local-file"
expect "untracked directory survives deployment" grep -qx local "$D/repo/app/local-dir/keep"
expect "pass: exit 0" test "$RC" = 0
expect "pass: smoke ran with the deployed SHA and app dir" \
  grep -qF "smoke $(head_of "$D") app=$D/repo/app env=$TMP/smoke.env" "$D/stub.log"
expect "pass: smoke ran after 'Deploy complete'" \
  test "$(grep -n -e 'Deploy complete' -e 'fake smoke ran' "$D/out" | cut -d: -f2- | tr '\n' '|')" = \
  "Deploy complete ($(head_of "$D"))|fake smoke ran|"
expect "pass: no alert" test ! -s "$D/alerts.log"
# A tick with nothing new deploys nothing, so there is nothing to smoke.
deploy "$D" "$SCRIPT"
expect "no-change tick: smoke not run again" test "$(grep -c '^smoke ' "$D/stub.log")" = 1
# --dry-run only says it would run it.
D="$TMP/dry"; setup "$D" moved
deploy "$D" "$SCRIPT" --dry-run
expect "dry run: would run smoke, did not" \
  bash -c "grep -q '\[dry-run\] would run: env SMOKE_ENV_FILE=' '$D/out' && ! grep -qs '^smoke ' '$D/stub.log'"

for path in app/local-file local-file app/local-file/child app/local-dir/new; do
  D=$(mktemp -d "$TMP/collision.XXXXXX")
  setup "$D" moved
  mkdir -p "$D/pusher/${path%/*}" "$D/repo/app/local-dir"
  # A root-level file has no parent component.
  if [[ "$path" != */* ]]; then rmdir "$D/pusher/$path"; fi
  echo incoming > "$D/pusher/$path"
  git -C "$D/pusher" add -- "$path"
  git -C "$D/pusher" commit -qm collision
  git -C "$D/pusher" push -q origin main
  case "$path" in
    */child) local_path=${path%/*} ;;
    */new) local_path=${path%/*}/keep ;;
    *) local_path=$path ;;
  esac
  echo local > "$D/repo/$local_path"
  BEFORE=$(git -C "$D/repo/app" rev-parse HEAD)
  deploy "$D" "$SCRIPT" --deploy-now
  expect "$path: local file preserved" grep -qx local "$D/repo/$local_path"
  if [[ "$path" == */new ]]; then
    expect "$path: deploy succeeds" test "$RC" = 0
    expect "$path: incoming file installed" grep -qx incoming "$D/repo/$path"
  else
    expect "$path: forced deploy fails" test "$RC" = 1
    expect "$path: HEAD unchanged" test "$(git -C "$D/repo/app" rev-parse HEAD)" = "$BEFORE"
    expect "$path: alarm posted" grep -q 'incoming main would overwrite' "$D/gh.log"
    expect "$path: collision logged" grep -qF "Untracked path collision at incoming path $path" "$D/out"
    expect "$path: path omitted from issue" bash -c '! grep -qF "$1" "$2"' _ "$path" "$D/gh.log"
  fi
done

# The guard alone, cut out of the real script. incoming <dir>: commit and push
# what is in the pusher clone, then point PREV_HEAD and NEW_HEAD at the move.
sed -n '/^incoming_paths_clear() {/,/^}/p' "$SCRIPT" > "$TMP/guard.sh"
incoming() {
  git -C "$1/pusher" add -A
  git -C "$1/pusher" commit -qm incoming
  git -C "$1/pusher" push -q origin main
  git -C "$1/repo" fetch -q origin main
  PREV_HEAD=$(git -C "$1/repo" rev-parse HEAD)
  NEW_HEAD=$(git -C "$1/repo" rev-parse origin/main)
  export PREV_HEAD NEW_HEAD
}
guard() { (cd "$1/repo/app" && bash -c '. "$1"; incoming_paths_clear' _ "$TMP/guard.sh") 2>&1; }

# Names that a shell or a pathspec can misread. Each is tried as the same path,
# as a file under an untracked path, and as a file where a directory stands.
for name in 'two words' $'new\nline' -dash 'café' '*' @ 'x]y' '$(id)'; do
  D=$(mktemp -d "$TMP/name.XXXXXX"); setup "$D" moved
  q=$(printf %q "$name")
  mkdir "$D/pusher/in"
  echo incoming > "$D/pusher/in/$name"
  incoming "$D"
  mkdir "$D/repo/in"
  echo local > "$D/repo/in/other"
  OUT=$(guard "$D") && RC=0 || RC=$?
  expect "$q: another name in the same directory is clear" test "$RC" = 0
  echo local > "$D/repo/in/$name"
  OUT=$(guard "$D") && RC=0 || RC=$?
  expect "$q: same path refused" test "$RC" = 1
  rm "$D/repo/in/$name"; mkdir "$D/repo/in/$name"; echo local > "$D/repo/in/$name/keep"
  OUT=$(guard "$D") && RC=0 || RC=$?
  expect "$q: untracked directory in the way refused" test "$RC" = 1
  D=$(mktemp -d "$TMP/name.XXXXXX"); setup "$D" moved
  mkdir -p "$D/pusher/in/$name" "$D/repo/in"
  echo incoming > "$D/pusher/in/$name/child"
  incoming "$D"
  echo local > "$D/repo/in/$name"
  OUT=$(guard "$D") && RC=0 || RC=$?
  expect "$q: untracked parent file refused" test "$RC" = 1
done

# A name that ends in a cut UTF-8 character must not hide the path after it.
D="$TMP/cut-character"; setup "$D" moved
mkdir "$D/pusher/in" "$D/repo/in"
echo incoming > "$D/pusher/in/b"
incoming "$D"
echo local > "$D/repo/in/a"$'\xC3'
OUT=$(LC_ALL=C.UTF-8 guard "$D") && RC=0 || RC=$?
expect "cut character, C.UTF-8: another name in the same directory is clear" test "$RC" = 0
echo local > "$D/repo/in/b"
OUT=$(LC_ALL=C.UTF-8 guard "$D") && RC=0 || RC=$?
expect "cut character, C.UTF-8: the path after it is refused" test "$RC" = 1

# reset --hard overwrites an ignored file too, so the guard counts it.
D="$TMP/ignored"; setup "$D" moved
echo incoming > "$D/pusher/app/local.log"
incoming "$D"
echo '*.log' > "$D/repo/.git/info/exclude"
echo local > "$D/repo/app/local.log"
OUT=$(guard "$D") && RC=0 || RC=$?
expect "ignored file in the way refused" test "$RC" = 1

# 300 incoming files against 20,000 untracked ones. A guard that asks git, or
# reads the list again, for each incoming path takes far more than 5 seconds.
D="$TMP/guard-speed"; setup "$D" moved
mkdir -p "$D/pusher/app/new"
for i in {1..300}; do echo incoming > "$D/pusher/app/new/file-$i"; done
incoming "$D"
for i in {1..200}; do
  mkdir -p "$D/repo/app/node_modules/pkg-$i/lib"
  (cd "$D/repo/app/node_modules/pkg-$i/lib" && touch file-{1..100})
done
OUT="$(git -C "$D/repo" ls-files --others | wc -l) untracked files"
expect "speed case has 20,000 untracked files" test "$OUT" = "20000 untracked files"
START=${EPOCHREALTIME//[!0-9]/}
OUT=$(guard "$D") && RC=0 || RC=$?
MS=$(((${EPOCHREALTIME//[!0-9]/} - START) / 1000))
OUT="rc=$RC, $MS ms"
expect "300 additions, 20,000 untracked: clear" test "$RC" = 0
expect "300 additions, 20,000 untracked: under 5 seconds ($MS ms)" test "$MS" -lt 5000

D="$TMP/tracked-dirty"; setup "$D" moved
echo edited >> "$D/repo/app/dist/index.html"
deploy "$D" "$SCRIPT" --deploy-now
expect "nested tracked dirt: refused" test "$RC" = 1
expect "nested tracked dirt: alarmed" grep -q 'checkout is dirty' "$D/gh.log"

# 3. Configured, failing.
D="$TMP/fail"; setup "$D" moved
SMOKE_RC=1 deploy "$D" "$SCRIPT"
expect "fail: exit 1" test "$RC" = 1
expect "fail without a hold file: says deploys are NOT held" \
  has "DEPLOY SMOKE FAILED at $(head_of "$D") — smoke.sh wrote no hold file, so deploys are NOT held"
expect "fail without a hold file: pages smoke_setup" grep -q "DEPLOY FAILED: smoke_setup — ops/smoke.sh failed" "$D/alerts.log"
expect "fail: the deploy itself completed first" has "Deploy complete ($(head_of "$D"))"
D="$TMP/fail-held"; setup "$D" moved
cat > "$TMP/bin/holding-smoke.sh" <<'STUB'
#!/usr/bin/env bash
echo "held by fake smoke" > "$DEPLOY_STATE_DIR/SMOKE_FAILED"
exit 1
STUB
chmod +x "$TMP/bin/holding-smoke.sh"
DEPLOY_SMOKE_SCRIPT="$TMP/bin/holding-smoke.sh" deploy "$D" "$SCRIPT"
expect "fail with a hold file: exit 1 and says held" \
  test "$RC" = 1 -a -n "$(grep -F "DEPLOY SMOKE FAILED at $(head_of "$D") — deploys are held by <D>/state/SMOKE_FAILED" "$D/out")"

# 4. Held by SMOKE_FAILED (as smoke.sh leaves it).
D="$TMP/held"; setup "$D" moved
echo "2026-09-27T03:00:00Z smoke failed at abc — step 3 (…): HTTP 422 — Validation failed" > "$D/state/SMOKE_FAILED"
echo "fail $(date +%s) $(date +%s)" > "$D/state/smoke.state"
deploy "$D" "$SCRIPT"
expect "held: logs 'hold smoke' with the failure" \
  has "hold smoke: <D>/state/SMOKE_FAILED present (2026-09-27T03:00:00Z smoke failed at abc — step 3 (…): HTTP 422 — Validation failed)."
expect "held: exit 0" test "$RC" = 0
expect "held: nothing ran" test ! -e "$D/stub.log"
expect "held: HEAD not advanced" test "$(git -C "$D/repo/app" rev-parse HEAD)" != "$(head_of "$D")"
expect "held: no second alert inside the hour" test ! -s "$D/alerts.log"
deploy "$D" "$SCRIPT" --deploy-now
expect "held: --deploy-now refuses with exit 1" test "$RC" = 1
expect "held: --deploy-now says why" has "Refusing --deploy-now: the post-deploy smoke failed."
# An hour on, the cron repeats the alert once.
echo "fail $(( $(date +%s) - 4000 )) $(( $(date +%s) - 4000 ))" > "$D/state/smoke.state"
deploy "$D" "$SCRIPT"
expect "held an hour: one reminder" grep -q "DEPLOY STILL FAILING (66m): smoke — post-deploy smoke failed and deploys are HELD" "$D/alerts.log"
rm "$D/state/SMOKE_FAILED"
deploy "$D" "$SCRIPT"
expect "hold removed: deploys" has "Deploy complete ($(head_of "$D"))"
expect "hold removed: RECOVERED" grep -q "DEPLOY RECOVERED: smoke" "$D/alerts.log"

# 5. Configured but the script is missing.
D="$TMP/missing"; setup "$D" moved
DEPLOY_SMOKE_SCRIPT="$D/nope.sh" deploy "$D" "$SCRIPT"
expect "missing script: ALERT line" has "ALERT: $TMP/smoke.env exists but <D>/nope.sh does not; the post-deploy smoke did NOT run."
expect "missing script: paged" grep -q "DEPLOY FAILED: smoke_setup" "$D/alerts.log"
expect "missing script: deploy still complete, exit 0" test "$RC" = 0 -a -n "$(grep 'Deploy complete' "$D/out")"
expect "missing script: no hold" test ! -e "$D/state/SMOKE_FAILED"

# 6. The whole chain with the real smoke.sh (stub curl: /version answers the
# deployed SHA, the DM save 422s). The next tick is held.
cat > "$TMP/bin/curl" <<'STUB'
#!/usr/bin/env bash
out="" method=GET data="" url=""
while [ $# -gt 0 ]; do
  case "$1" in -o) out=$2; shift ;; -X) method=$2; shift ;; --data-binary) data=${2#@}; shift ;;
    -H | -w | -A | -m) shift ;; -*) ;; *) url=$1 ;; esac
  shift
done
path=/${url#*://*/}
reply() { printf '%s' "$2" > "$out"; printf '%s' "$1"; exit 0; }
case "$method $path" in
  "GET /version") reply 200 "{\"commit\":\"$(git -C "$APP" rev-parse HEAD)\"}" ;;
  "POST /v1/auth/password-login") reply 200 '{"accessToken":"t","refreshToken":"r"}' ;;
  "GET /v1/campaigns") reply 200 '[]' ;;
  "POST /v1/campaigns") reply 201 '{"id":"c1"}' ;;
  "POST /v1/sessions") reply 201 '{"id":"s1"}' ;;
  "POST /v1/sessions/s1/messages")
    jq -e '.speaker_type == "dm"' "$data" > /dev/null && reply 422 '{"error":"Validation failed"}'
    reply 200 '{"messages":[]}' ;;
esac
reply 404 '{}'
STUB
printf '#!/usr/bin/env bash\necho "{\\"playerInput\\":\\"hi\\",\\"rollRequests\\":[{\\"type\\":\\"skill_check\\",\\"formula\\":\\"1d20+6\\",\\"purpose\\":\\"Insight check\\"}],\\"wireBody\\":{\\"message\\":\\"Read him.\\",\\"speaker_type\\":\\"dm\\",\\"context\\":{\\"rollRequests\\":[{\\"formula\\":\\"1d20+6\\"}]}}}"\n' > "$TMP/bin/fixture-bun"
chmod +x "$TMP/bin/curl" "$TMP/bin/fixture-bun"
printf 'SMOKE_EMAIL=s@example.test\nSMOKE_PASSWORD=x\n' > "$TMP/real-smoke.env"
D="$TMP/chain"; setup "$D" moved; touch "$D/fixture.ts"
APP="$D/repo/app" SMOKE_CURL="$TMP/bin/curl" SMOKE_BUN="$TMP/bin/fixture-bun" SMOKE_FIXTURE="$D/fixture.ts" \
  SMOKE_VERSION_WAIT_SECONDS=0 SMOKE_POLL_SECONDS=0 \
  DEPLOY_SMOKE_ENV="$TMP/real-smoke.env" DEPLOY_SMOKE_SCRIPT="$HERE/../smoke.sh" deploy "$D" "$SCRIPT"
expect "chain: exit 1" test "$RC" = 1
expect "chain: smoke reached step 3 on the deployed SHA" has "smoke: FAILED at $(head_of "$D" | cut -c1-8) — step 3"
expect "chain: hold file written" test -e "$D/state/SMOKE_FAILED"
expect "chain: one alert" test "$(grep -c 'DEPLOY FAILED: smoke — step 3' "$D/alerts.log")" = 1
expect "chain: one #2093 comment" test "$(grep -c '^gh issue comment 2093' "$D/gh.log")" = 1
git -C "$D/pusher" commit -q --allow-empty -m three && git -C "$D/pusher" push -q origin HEAD:main
deploy "$D" "$SCRIPT"
expect "chain: next tick is held" has "hold smoke: <D>/state/SMOKE_FAILED present"
expect "chain: next tick deploys nothing" test "$(git -C "$D/repo/app" rev-parse HEAD)" != "$(head_of "$D")"
expect "chain: still one alert" test "$(grep -c 'smoke' "$D/alerts.log")" = 1

echo "$pass passed, $fail failed"
[ "$fail" -eq 0 ]
