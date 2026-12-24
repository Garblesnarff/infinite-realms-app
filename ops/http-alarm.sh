#!/usr/bin/env bash
# 422 / 5xx alarm over nginx's api-access.log (#2293). Cron: every 15 minutes.
#
# #2280's 422s were in nginx's api-access.log and nowhere else: Elysia's
# validation errors never reach the bun request log, so the one record of a
# client save the server refused on every narrative roll sat unread for a day.
#
# Each run reads the requests of the last WINDOW seconds and counts, per route
# (method + path with ids folded to :id, query dropped), 422s and 5xx. A route
# with >= 3 x 422 or >= 1 x 5xx fires. All firing routes go into ONE alert line
# (alerts.log + Slack, the auto-deploy format) and ONE comment on #2093. A route
# that fired is quiet for the next hour. It never changes anything on the box.
#
# Requests from ops/smoke.sh (user agent "infiniterealms-smoke") are left out
# of the counts and reported separately: a failing smoke already alerts and
# holds deploys itself. That needs the user agent in the log line, which the
# nginx default "combined" format has. The parser expects that format:
#   <ip> - <user> [26/Sep/2026:03:02:17 +0000] "POST /v1/... HTTP/1.1" 422 <bytes> "<referer>" "<ua>"
# If the log has lines but none parse, it alerts once an hour rather than going
# quietly blind.
#
# 4xx rate (#350): a route that answers >= 90% 4xx over the last 24 h, with at
# least 20 calls, fires too. #957's POST /v1/characters/:id/spells was 400 on
# 49 of 49 calls for 14 days, and nothing fired because a client error is not a
# 5xx and 400 is not 422. A data gap the server reports as a client error now
# surfaces. Same alert line and comment; each such route alerts at most once a
# day. OPTIONS preflights are not counted.
#
#   http-alarm.sh
#
# Install (only on Rob's install line), e.g. /etc/cron.d/infiniterealms-http-alarm:
#   */15 * * * * root /path/to/ops/http-alarm.sh >> /var/log/infiniterealms/http-alarm.log 2>&1
# It reads ts/post_slack/emit and the DEPLOY_* alert/state/#2093 defaults out of
# the sibling auto-deploy.sh, as run-status.sh does. Overrides:
# HTTP_ALARM_DEPLOY_SCRIPT, HTTP_ALARM_LOGS, HTTP_ALARM_WINDOW_SECONDS,
# HTTP_ALARM_422_MIN, HTTP_ALARM_5XX_MIN, HTTP_ALARM_REPEAT_SECONDS,
# HTTP_ALARM_RATE_WINDOW_SECONDS, HTTP_ALARM_RATE_MIN_CALLS,
# HTTP_ALARM_RATE_PCT, HTTP_ALARM_RATE_REPEAT_SECONDS,
# HTTP_ALARM_NOW (epoch; tests), plus DEPLOY_STATE_DIR, DEPLOY_ALERT_FILE,
# DEPLOY_ALERTS_ENV, DEPLOY_NOTIFY, DEPLOY_RUN_REPO, DEPLOY_RUN_ISSUE,
# DEPLOY_GH_BIN. Cases: bash ops/tests/http-alarm.sh
set -euo pipefail

DEPLOY_SCRIPT=${HTTP_ALARM_DEPLOY_SCRIPT:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/auto-deploy.sh}
[ -r "$DEPLOY_SCRIPT" ] || { echo "http-alarm.sh: cannot read $DEPLOY_SCRIPT" >&2; exit 2; }
eval "$(sed -n '/^ALERTS_ENV=/,/^NOTIFY=/p' "$DEPLOY_SCRIPT")"
eval "$(sed -n '/^RUN_ISSUE=/,/^GH_BIN=/p' "$DEPLOY_SCRIPT")"
fn_src() {
  awk -v start="$1() {" 'index($0, start) == 1 { p = 1; print; if ($0 ~ /}[[:space:]]*$/) exit; next }
    p { print; if ($0 ~ /^}/) exit }' "$DEPLOY_SCRIPT"
}
for f in ts post_slack emit open_run; do
  eval "$(fn_src "$f")"
  declare -F "$f" > /dev/null || { echo "http-alarm.sh: $f not found in $DEPLOY_SCRIPT" >&2; exit 2; }
done

# The rotated file first: at midnight the window spans both.
LOGS=${HTTP_ALARM_LOGS:-/var/log/nginx/api-access.log.1 /var/log/nginx/api-access.log}
WINDOW=${HTTP_ALARM_WINDOW_SECONDS:-900}
MIN_422=${HTTP_ALARM_422_MIN:-3}
MIN_5XX=${HTTP_ALARM_5XX_MIN:-1}
REPEAT=${HTTP_ALARM_REPEAT_SECONDS:-3600}
RATE_WINDOW=${HTTP_ALARM_RATE_WINDOW_SECONDS:-86400}
RATE_MIN=${HTTP_ALARM_RATE_MIN_CALLS:-20}
RATE_PCT=${HTTP_ALARM_RATE_PCT:-90}
RATE_REPEAT=${HTTP_ALARM_RATE_REPEAT_SECONDS:-86400}
NOW=${HTTP_ALARM_NOW:-$(date +%s)}
STATE="$STATE_DIR/http-alarm.state" # "<epoch last alerted>\t<route>" per line
mkdir -p "$STATE_DIR"
touch "$STATE"
# Read origin directly: a held or broken checkout may never fetch. Age the
# observed lag of this live build across successive merges, not commit dates.
check_deploy_lag() (
  if ! command -v flock >/dev/null 2>&1; then
    echo "$(ts) deploy lag alarm unavailable: flock not found" >&2
    return 0
  fi
  flock -n 9 || return 0
  # Deliberate deploy holds should not page, even without a run marker.
  if [ -e "${DEPLOY_HOLD_FILE:-$STATE_DIR/HOLD}" ]; then return 0; fi
  local train="${DEPLOY_TRAIN_FILE:-$STATE_DIR/TRAIN}" train_since
  if [ -e "$train" ]; then
    train_since=$(stat -c %Y "$train") || return 1
    if (( NOW - train_since < ${DEPLOY_TRAIN_STALE_SECONDS:-3600} )); then return 0; fi
  fi
  local live tip ahead run ci observed since sent state="$STATE_DIR/deploy-lag"
  live=$(timeout 30 "${HTTP_ALARM_CURL:-curl}" -fsS --max-time 10 https://api.infiniterealms.app/version |
    jq -er .commit) || return 1
  [[ "$live" =~ ^[a-f0-9]{40}$ ]] || return 1
  tip=$(timeout 30 "$GH_BIN" api "repos/$RUN_REPO/commits/main" --jq .sha) || return 1
  [[ "$tip" =~ ^[a-f0-9]{40}$ ]] || return 1
  if [ "$live" = "$tip" ]; then
    : > "$state"
    return 0
  fi
  ahead=$(timeout 30 "$GH_BIN" api "repos/$RUN_REPO/compare/$live...$tip" --jq .status) || return 1
  [ "$ahead" = ahead ] || return 1

  if [ ! -s "$state" ] || ! read -r observed since sent < "$state" || [ "$observed" != "$live" ]; then
    echo "$live $NOW 0" > "$state"
    return 0
  fi
  if (( NOW - since <= 2700 || sent )); then return 0; fi
  ci=$(timeout 30 "$GH_BIN" run list --repo "$RUN_REPO" --workflow ci.yml --event push --branch main \
    --commit "$tip" --limit 1 --json conclusion --jq '.[0].conclusion') || return 1
  [ "$ci" = success ] || return 0
  run=$(open_run) || return 1
  if [ -n "$run" ]; then
    local id started line
    IFS=$'\t' read -r id started line <<< "$run"
    if (( NOW - started < RUN_HOLD_MAX_AGE_SECONDS )); then return 0; fi
  fi
  [ "$NOTIFY" = 1 ] || return 0
  timeout 30 "$GH_BIN" issue comment "$RUN_ISSUE" --repo "$RUN_REPO" \
    --body "Deploy alarm: /version ${live:0:8} behind main ${tip:0:8} for $(( (NOW-since)/60 )) minutes. Main push CI is green." >/dev/null || return 1
  echo "$live $since 1" > "$state"
) 9>>"$STATE_DIR/deploy-lag"

# Keep HTTP route monitoring independent of GitHub and /version failures.
check_deploy_lag || echo "$(ts) http-alarm: deploy lag check unavailable" >&2

files=()
for f in $LOGS; do [ -r "$f" ] && files+=("$f"); done
if [ "${#files[@]}" = 0 ]; then
  echo "$(ts) http-alarm: no readable log in: $LOGS"
  exit 0
fi

# One pass over the logs. Prints "R\t<route>\t<422s>\t<5xxs>" per route with
# either, "F\t<route>\t<calls>\t<4xxs>" per route with >= rmin calls in the
# 24 h rate window, then "T\t<in window>\t<smoke skipped>\t<parsed>\t<unparsed>".
# Plain POSIX awk (the box's is mawk): no mktime, no {n} intervals.
# shellcheck disable=SC2016
summary=$(awk -v now="$NOW" -v window="$WINDOW" -v rwindow="$RATE_WINDOW" -v rmin="$RATE_MIN" '
  function days(y, m, d,   era, yoe, doy) { # days since 1970-01-01 (proleptic Gregorian)
    y -= (m <= 2); era = int(y / 400); yoe = y - era * 400
    doy = int((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1
    return era * 146097 + yoe * 365 + int(yoe / 4) - int(yoe / 100) + doy - 719468
  }
  BEGIN { split("Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec", mn, " "); for (i = 1; i <= 12; i++) mon[mn[i]] = i }
  NF == 0 { next }
  {
    # [26/Sep/2026:03:02:17 +0000]
    if (!match($0, /\[[0-9][0-9]?\/[A-Z][a-z][a-z]\/[0-9]+:[0-9][0-9]:[0-9][0-9]:[0-9][0-9] [-+][0-9][0-9][0-9][0-9]\]/)) { bad++; next }
    t = substr($0, RSTART + 1, RLENGTH - 2)
    split(t, p, /[\/: ]/)
    if (!(p[2] in mon)) { bad++; next }
    tz = substr(p[7], 2, 2) * 3600 + substr(p[7], 4, 2) * 60
    if (substr(p[7], 1, 1) == "+") tz = -tz
    epoch = days(p[3] + 0, mon[p[2]], p[1] + 0) * 86400 + p[4] * 3600 + p[5] * 60 + p[6] + tz
    # "POST /v1/sessions/<id>/messages HTTP/1.1" 422
    rest = substr($0, RSTART + RLENGTH)
    if (!match(rest, /"[A-Z]+ [^ "]+( [^"]*)?" [0-9][0-9][0-9] /)) { bad++; next }
    req = substr(rest, RSTART + 1, RLENGTH - 1)
    parsed++
    if (epoch > now || (epoch <= now - window && epoch <= now - rwindow)) next
    smk = index($0, "infiniterealms-smoke") > 0
    n = split(req, q, " ")
    status = q[n] + 0
    path = q[2]; sub(/\?.*/, "", path)
    gsub(/[0-9A-Fa-f]+-[0-9A-Fa-f]+-[0-9A-Fa-f]+-[0-9A-Fa-f]+-[0-9A-Fa-f]+/, ":id", path)
    gsub(/\/[0-9]+\//, "/:n/", path); sub(/\/[0-9]+$/, "/:n", path)
    route = q[1] " " path
    # These auth endpoints register POST only; other-method 4xx are probes.
    wrong_auth_method = q[1] != "POST" && (path == "/v1/auth/refresh" || path == "/v1/auth/password-login" || path == "/v1/auth/exchange") && status >= 400 && status <= 499
    if (epoch > now - rwindow && !smk && q[1] != "OPTIONS") {
      if (path ~ /^\/v1\// && !wrong_auth_method) {
        calls[route]++
        if (status >= 400 && status <= 499) c4xx[route]++
      } else if (path !~ /^\/v1\// && status >= 400 && status <= 499) {
        refused_non_api++
      }
    }
    if (epoch <= now - window) next
    seen++
    if (smk) { smoke++; next }
    if (wrong_auth_method) next
    if (status != 422 && (status < 500 || status > 599)) next
    if (status == 422) c422[route]++; else c5xx[route]++
    routes[route] = 1
  }
  END {
    for (r in routes) printf "R\t%s\t%d\t%d\n", r, c422[r], c5xx[r]
    for (r in calls) if (calls[r] >= rmin) printf "F\t%s\t%d\t%d\n", r, calls[r], c4xx[r]
    printf "T\t%d\t%d\t%d\t%d\t%d\n", seen, smoke, parsed, bad, refused_non_api
  }' "${files[@]}")

IFS=$'\t' read -r _ SEEN SMOKE PARSED BAD REFUSED_NON_API < <(grep '^T' <<< "$summary")

last_alert() { awk -F'\t' -v r="$1" '$2 == r { t = $1 } END { print t + 0 }' "$STATE"; }
KEEP=$(( RATE_REPEAT > REPEAT ? RATE_REPEAT : REPEAT ))
remember() { # <key>: record an alert now, dropping lines older than the longest repeat
  awk -F'\t' -v now="$NOW" -v rep="$KEEP" -v r="$1" '$2 != r && now - $1 < rep' "$STATE" > "$STATE.tmp" || true
  printf '%s\t%s\n' "$NOW" "$1" >> "$STATE.tmp"
  mv "$STATE.tmp" "$STATE"
}

# A #2093 run marker ("run", an id, then the start/end word) gets a hyphen after
# "run": still readable, but never a marker to auto-deploy.sh's run hold.
defuse_markers() { sed -E 's/([Rr][Uu][Nn])([[:space:]]+#?[A-Za-z]?[0-9]+[[:space:]]+[A-Za-z]+)/\1-\2/g'; }

# firing/counts/keys run in parallel: what the alert names, its count, and the
# state key it is remembered under. Window alarms come first (n_window of them),
# then 4xx-rate alarms, which carry their own period in the count.
firing=() counts=() keys=() quiet=()
# consider <key> <repeat> <name> <count>: fire, or note it is holding back.
consider() {
  local since=$(( NOW - $(last_alert "$1") ))
  if [ "$since" -lt "$2" ]; then
    quiet+=("$3 $4 (alerted $(( since / 60 ))m ago)")
  else
    firing+=("$3")
    counts+=("$4")
    keys+=("$1")
  fi
}

while IFS=$'\t' read -r kind route n422 n5xx; do
  [ "$kind" = R ] || continue
  what=()
  [ "$n422" -ge "$MIN_422" ] && what+=("${n422}×422")
  [ "$n5xx" -ge "$MIN_5XX" ] && what+=("${n5xx}×5xx")
  [ "${#what[@]}" = 0 ] && continue
  consider "$route" "$REPEAT" "$route" "${what[*]}"
done < <(grep '^R' <<< "$summary" | sort)
n_window=${#firing[@]}

# 4xx rate (#350): >= RATE_PCT% of >= RATE_MIN calls in RATE_WINDOW.
rate_h=$(( RATE_WINDOW / 3600 ))
while IFS=$'\t' read -r kind route calls n4xx; do
  [ "$kind" = F ] || continue
  [ $(( n4xx * 100 )) -ge $(( calls * RATE_PCT )) ] || continue
  consider "4xx-rate $route" "$RATE_REPEAT" "$route" "${n4xx}/${calls}×4xx in ${rate_h}h"
done < <(grep '^F' <<< "$summary" | sort)


# A log that is being written but can't be read is an alarm that has gone blind.
if [ "$PARSED" = 0 ] && [ "$BAD" -gt 0 ]; then
  if [ $(( NOW - $(last_alert "(log format)") )) -ge "$REPEAT" ]; then
    emit "🔴 HTTP ALARM: cannot parse ${files[*]} ($BAD lines, none in nginx combined format); 422/5xx are NOT being watched. See ops/http-alarm.sh."
    remember "(log format)"
  fi
fi

mins=$(( WINDOW / 60 ))
echo "$(ts) http-alarm: last ${mins}m: $SEEN requests, ${#firing[@]} route(s) alerting, ${#quiet[@]} already alerted within the repeat period, $SMOKE smoke request(s) not counted."
for q in ${quiet[@]+"${quiet[@]}"}; do echo "$(ts) http-alarm: quiet: $q"; done
if [ "${#firing[@]}" = 0 ]; then
  if [ "$REFUSED_NON_API" -gt 0 ]; then
    echo "$(ts) http-alarm: $REFUSED_NON_API non-API requests refused in ${rate_h}h."
  fi
  exit 0
fi

in_window="" other=""
for i in "${!firing[@]}"; do
  if [ "$i" -lt "$n_window" ]; then
    in_window+="${in_window:+; }${firing[$i]} ${counts[$i]}"
  else
    other+="${other:+; }${firing[$i]} ${counts[$i]}"
  fi
done
joined="${in_window:+$in_window in the last ${mins}m}"
joined+="${other:+${joined:+; }$other}"
emit "🔴 HTTP ALARM: $joined (nginx api-access.log; thresholds ${MIN_422}×422 / ${MIN_5XX}×5xx per route in ${mins}m, or ≥${RATE_PCT}% 4xx of ≥${RATE_MIN} calls in ${rate_h}h)."
for k in "${keys[@]}"; do remember "$k"; done

body=$( {
  echo "🔴 **HTTP alarm** — nginx \`api-access.log\`, to $(date -u -d "@$NOW" +%FT%TZ 2> /dev/null || date -u -r "$NOW" +%FT%TZ):"
  echo
  for i in "${!firing[@]}"; do
    if [ "$i" -lt "$n_window" ]; then
      echo "- \`${firing[$i]}\`: ${counts[$i]} (last ${mins}m)"
    else
      echo "- \`${firing[$i]}\`: ${counts[$i]}"
    fi
  done
  echo
  if [ "$REFUSED_NON_API" -gt 0 ]; then
    echo "$REFUSED_NON_API non-API requests refused in ${rate_h}h."
    echo
  fi
  echo "Thresholds: ≥${MIN_422} × 422 or ≥${MIN_5XX} × 5xx per route in ${mins}m (each route at most once an hour); ≥${RATE_PCT}% 4xx of ≥${RATE_MIN} calls per /v1/ route in ${rate_h}h (at most once a day). ${SMOKE} smoke request(s) not counted. Nothing was changed on the box. (ops/http-alarm.sh, #2293, #350)"
} | defuse_markers)
if ! printf '%s\n' "$body" | "$GH_BIN" issue comment "$RUN_ISSUE" --repo "$RUN_REPO" --body-file - > /dev/null 2>&1; then
  echo "$(ts) http-alarm: WARNING: could not comment on #$RUN_ISSUE (the alert line was written)."
fi
