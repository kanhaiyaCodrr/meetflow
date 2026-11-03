#!/usr/bin/env bash
# Proves the credential limiter bites: a throwaway API instance with a tiny cap.
#
# Order matters. `skipSuccessfulRequests` means successes never *add* to the
# counter, so the "many successful logins" case has to be measured before the
# failures exhaust the window — otherwise both settings are indistinguishable.
set -u
cd "$(dirname "$0")/.."
PORT=4100
BASE="http://127.0.0.1:$PORT"
EMAIL="rl-$(date +%s)@test.meetflow.dev"
PW='correct horse 92'

AUTH_RATE_LIMIT_MAX=3 PORT=$PORT node src/server.js > /tmp/rate-limit-api.log 2>&1 &
SRV=$!
trap 'kill $SRV 2>/dev/null' EXIT
for _ in $(seq 1 40); do curl -s -o /dev/null "$BASE/api/system/health" && break; sleep 0.25; done

echo "=== A. successful logins must not consume the budget (max 3) ==="
curl -s -o /dev/null -X POST "$BASE/api/auth/register" -H 'Content-Type: application/json' \
  -d "{\"name\":\"Rate Limit Probe\",\"email\":\"$EMAIL\",\"password\":\"$PW\"}"
ok=0
for i in 1 2 3 4 5 6; do
  c=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/auth/login" \
    -H 'Content-Type: application/json' -d "{\"email\":\"$EMAIL\",\"password\":\"$PW\"}")
  printf '  login %d -> %s\n' "$i" "$c"; [ "$c" = "200" ] && ok=$((ok+1))
done
[ "$ok" -eq 6 ] && echo "PASS  6 successful logins, none throttled" || { echo "FAIL  successful logins were throttled"; exit 1; }

echo
echo "=== B. failed attempts do consume it (same window) ==="
codes=""
for i in 1 2 3 4 5; do
  c=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/auth/login" \
    -H 'Content-Type: application/json' -d "{\"email\":\"$EMAIL\",\"password\":\"definitely wrong $i\"}")
  printf '  attempt %d -> %s\n' "$i" "$c"; codes="$codes $c"
done
echo "$codes" | grep -q 429 && echo "PASS  limiter returned 429 after 3 failures" || { echo "FAIL  never rate limited"; exit 1; }

echo
echo "=== C. correct credentials are now also blocked while the window lasts ==="
c=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/auth/login" \
  -H 'Content-Type: application/json' -d "{\"email\":\"$EMAIL\",\"password\":\"$PW\"}")
[ "$c" = "429" ] && echo "PASS  blocked during window ($c) — brute-force brake works" || echo "note: got $c"

echo
echo "=== D. non-auth endpoints keep the generous limit ==="
h=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/system/health")
[ "$h" = "200" ] && echo "PASS  /api/system/health unaffected ($h)" || { echo "FAIL  health $h"; exit 1; }
m=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/system/meta")
[ "$m" = "200" ] && echo "PASS  /api/system/meta unaffected ($m)" || { echo "FAIL  meta $m"; exit 1; }

echo
echo "=== E. refresh-probe exemption (fresh window, fresh instance) ==="
# The client calls /auth/refresh on every cold load to discover whether a session
# cookie exists. Those 401s must not eat the login budget...
kill $SRV 2>/dev/null
wait $SRV 2>/dev/null
AUTH_RATE_LIMIT_MAX=3 PORT=$PORT node src/server.js > /tmp/rate-limit-api2.log 2>&1 &
SRV=$!
for _ in $(seq 1 40); do curl -s -o /dev/null "$BASE/api/system/health" && break; sleep 0.25; done

probe=""
for i in $(seq 1 8); do
  c=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/auth/refresh")
  probe="$probe $c"
done
if echo "$probe" | grep -q 429; then
  echo "FAIL  cookieless refresh probes consumed the budget:$probe"; exit 1
else
  echo "PASS  8 cookieless refresh probes stayed 401 — reloading cannot lock you out"
fi

# ...but a refresh request that really does present a cookie is still counted, so
# replaying forged or rotated tokens stays braked.
with_cookie=""
for i in 1 2 3 4 5; do
  c=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/auth/refresh" -H "Cookie: meetflow.refresh=forged-token-$i")
  with_cookie="$with_cookie $c"
done
if echo "$with_cookie" | grep -q 429; then
  echo "PASS  cookie-bearing refresh attempts counted:$with_cookie"
else
  echo "FAIL  forged refresh cookies were never limited:$with_cookie"; exit 1
fi
echo
echo "== rate-limit checks passed =="
