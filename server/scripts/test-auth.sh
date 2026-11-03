#!/usr/bin/env bash
# Phase 2 backend acceptance run.
#
#   bash scripts/test-auth.sh                # starts its own API on :4200
#   bash scripts/test-auth.sh http://host:4000   # or points at a running one
#
# Starting its own instance is the default on purpose: this run deliberately
# produces a dozen rejected credentials, which would trip a production-shaped
# limiter (10 per 15 min) on a shared server and report a wall of false failures.
# The limiter itself is verified separately by scripts/test-rate-limit.sh.
cd "$(dirname "$0")/.." || exit 1
SRV=""
if [ -n "${1:-}" ]; then
  BASE="$1"
else
  PORT="${AUTH_TEST_PORT:-4200}"
  BASE="http://127.0.0.1:$PORT"
  AUTH_RATE_LIMIT_MAX=60 PORT="$PORT" node src/server.js > /tmp/auth-test-api.log 2>&1 &
  SRV=$!
  trap '[ -n "$SRV" ] && kill "$SRV" 2>/dev/null' EXIT
  for _ in $(seq 1 80); do curl -s -o /dev/null "$BASE/api/system/health" && break; sleep 0.25; done
  curl -s -o /dev/null "$BASE/api/system/health" || { echo "FAIL  could not reach the API it started; see /tmp/auth-test-api.log"; exit 1; }
  echo "spawned a private API on :$PORT (auth limiter raised to 60)"
fi
EMAIL="${AUTH_TEST_EMAIL:-phase2-$(date +%s)@test.meetflow.dev}"
PASSWORD="${AUTH_TEST_PASSWORD:-correct horse 92}"
JAR=$(mktemp)
BODY=$(mktemp)
pass=0; fail=0

check() { # name, expected, actual, evidence
  if [ "$2" = "$3" ]; then printf 'PASS  %-46s %s\n' "$1" "$4"; pass=$((pass+1));
  else printf 'FAIL  %-46s expected %s got %s | %s\n' "$1" "$2" "$3" "$4"; fail=$((fail+1)); fi
}
code() { curl -s -o "$BODY" -w '%{http_code}' "$@"; }
field() { node -e "const d=JSON.parse(require('fs').readFileSync('$BODY','utf8'));console.log(eval('d$1')??'')"; }
details() { head -c "${2:-110}" "$BODY" | tr -d '\n'; }

echo "=== 1. registration (email: $EMAIL) ==="
s=$(code -X POST "$BASE/api/auth/register" -H 'Content-Type: application/json' \
  -d "{\"name\":\"Phase Two\",\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}" -c "$JAR")
check "valid input -> 201" 201 "$s" "$(details)"
TOKEN=$(field ".data.accessToken")
check "access token returned" "yes" "$([ -n "$TOKEN" ] && echo yes || echo no)" "${TOKEN:0:20}…"
check "access token is a signed JWT" "3" "$(printf '%s' "$TOKEN" | awk -F. '{print NF}')" "header.payload.signature"
RC_COUNT=$(grep -c '"refreshToken"' "$BODY" || true)
check "refresh token NOT in the JSON body" "0" "$RC_COUNT" "cookie-only transport"
check "cookie is HttpOnly" "HttpOnly" "$(curl -s -D- -o /dev/null -X POST "$BASE/api/auth/register" -H 'Content-Type: application/json' -d "{\"name\":\"Cookie Probe\",\"email\":\"probe-$(date +%s)@test.meetflow.dev\",\"password\":\"$PASSWORD\"}" | grep -o 'HttpOnly')" "Set-Cookie attributes"

s=$(code -X POST "$BASE/api/auth/register" -H 'Content-Type: application/json' \
  -d "{\"name\":\"Phase Two\",\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}")
check "duplicate email -> 409" 409 "$s" "$(details)"
check "duplicate email names the field" "Already registered" "$(field ".error.details.fields.email")"

s=$(code -X POST "$BASE/api/auth/register" -H 'Content-Type: application/json' \
  -d '{"name":"P","email":"not-an-email","password":"short"}')
check "short name/email/no-digit -> 400" 400 "$s" "$(field ".error.details.fields" | head -c 120)"
s=$(code -X POST "$BASE/api/auth/register" -H 'Content-Type: application/json' \
  -d "{\"name\":\"X Y\",\"email\":\"x@y.com\",\"password\":\"aaaaaaaaaa\",\"role\":\"admin\"}")
check "unknown field -> 400 (strict)" 400 "$s" "$(details)"
s=$(code -X POST "$BASE/api/auth/register" -H 'Content-Type: application/json' -d 'not json')
check "malformed JSON -> 400" 400 "$s" "$(field ".error.code")"

echo; echo "=== 2. login ==="
s=$(code -X POST "$BASE/api/auth/login" -H 'Content-Type: application/json' \
  -d "{\"email\":\"${EMAIL^^}\",\"password\":\"$PASSWORD\"}" -c "$JAR")
check "correct credentials (mixed case) -> 200" 200 "$s" "$(details)"
LOGIN_TOKEN=$(field ".data.accessToken")
LOGIN_MSG="$(field ".message")"
check "login returns user + token" "user,accessToken,tokenType,expiresIn" "$(node -e "console.log(Object.keys(JSON.parse(require('fs').readFileSync('$BODY','utf8')).data).join(','))")"

s=$(code -X POST "$BASE/api/auth/login" -H 'Content-Type: application/json' \
  -d "{\"email\":\"$EMAIL\",\"password\":\"wrong password 00\"}")
WRONG_MSG=$(field ".message"); WRONG_CODE=$(field ".error.code")
check "wrong password -> 401" 401 "$s" "code=$WRONG_CODE"
s=$(code -X POST "$BASE/api/auth/login" -H 'Content-Type: application/json' \
  -d '{"email":"nobody@nowhere.test","password":"whatever 1234"}')
check "unknown email -> 401" 401 "$s" "code=$(field ".error.code")"
if [ "$WRONG_MSG" = "$(field ".message")" ]; then printf 'PASS  %-46s "%s"\n' "same message for both cases" "$WRONG_MSG"; pass=$((pass+1));
else printf 'FAIL  login leaks which half was wrong: %s vs %s\n' "$WRONG_MSG" "$(field ".message")"; fail=$((fail+1)); fi

if grep -qi "$PASSWORD" "$BODY"; then printf 'FAIL  password present in response\n'; fail=$((fail+1));
else printf 'PASS  %-46s\n' "no password in any response body"; pass=$((pass+1)); fi

echo; echo "=== 3. protected endpoint ==="
s=$(code "$BASE/api/auth/me"); check "no token -> 401" 401 "$s" "code=$(field ".error.code")"
s=$(code "$BASE/api/auth/me" -H "Authorization: Bearer $LOGIN_TOKEN")
check "valid token -> 200" 200 "$s" "$(details "$BODY" 90)"
check "safe projection (no hash)" "avatarUrl,createdAt,email,id,lastLoginAt,name" \
  "$(node -e "console.log(Object.keys(JSON.parse(require('fs').readFileSync('$BODY','utf8')).data.user).sort().join(','))")"
check "email matches the account" "$EMAIL" "$(field ".data.user.email" | tr 'A-Z' 'a-z')"
s=$(code "$BASE/api/auth/me" -H "Authorization: Bearer not.a.jwt")
check "garbage token -> 401" 401 "$s" "code=$(field ".error.code")"
FORGED=$(node -e "console.log(require('jsonwebtoken').sign({sub:'x'},'another-secret-value-that-is-long-enough',{algorithm:'HS256'}))")
s=$(code "$BASE/api/auth/me" -H "Authorization: Bearer $FORGED")
check "token signed with other secret -> 401" 401 "$s" "code=$(field ".error.code")"
ALG=$(node -e "const b=o=>Buffer.from(JSON.stringify(o)).toString('base64url');console.log(b({alg:'none',typ:'JWT'})+'.'+b({sub:'x',iat:Math.floor(Date.now()/1000)})+'.')")
s=$(code "$BASE/api/auth/me" -H "Authorization: Bearer $ALG")
check "alg:none token -> 401" 401 "$s" "code=$(field ".error.code")"
EXPIRED=$(node -e "
const jwt=require('jsonwebtoken');const {config}=require('./src/config/env');
console.log(jwt.sign({sub:'x'},config.jwt.secret,{expiresIn:-30,issuer:config.jwt.issuer,audience:config.jwt.audience,algorithm:'HS256'}))")
s=$(code "$BASE/api/auth/me" -H "Authorization: Bearer $EXPIRED")
check "expired token -> 401 TOKEN_EXPIRED" 401 "$s" "code=$(field ".error.code")"

echo; echo "=== 4. refresh + rotation + logout ==="
OLD_COOKIE=$(grep -o 'meetflow\.refresh[[:space:]].*$' "$JAR" | awk '{print $NF}')
[ -n "$OLD_COOKIE" ] && printf 'PASS  %-46s %s…\n' "refresh cookie issued" "${OLD_COOKIE:0:14}" || printf 'FAIL  no cookie in jar\n'
s=$(code -X POST "$BASE/api/auth/refresh" -b "$JAR" -c "$JAR")
check "refresh with cookie -> 200" 200 "$s" "$(details)"
NEW_TOKEN=$(field ".data.accessToken")
s=$(code "$BASE/api/auth/me" -H "Authorization: Bearer $NEW_TOKEN")
check "access token from refresh works -> 200" 200 "$s" ""
s=$(code -X POST "$BASE/api/auth/refresh" --cookie "meetflow.refresh=$OLD_COOKIE")
check "replaying the rotated cookie -> 401" 401 "$s" "code=$(field ".error.code")"
NEW_COOKIE=$(grep -o 'meetflow\.refresh[[:space:]].*$' "$JAR" | awk '{print $NF}')
s=$(code -X POST "$BASE/api/auth/refresh" --cookie "meetflow.refresh=$NEW_COOKIE")
check "reuse revokes the whole family -> 401" 401 "$s" "code=$(field ".error.code")"
s=$(code -X POST "$BASE/api/auth/logout")
check "logout without cookie -> 200 (idempotent)" 200 "$s" "$(details 60)"
s=$(code -X POST "$BASE/api/auth/refresh" -b "$JAR" -c "$JAR")
check "refresh after logout -> 401" 401 "$s" "code=$(field ".error.code")"
s=$(code "$BASE/api/auth/me" -H "Authorization: Bearer $LOGIN_TOKEN")
check "access token outlives logout until exp" 200 "$s" "stateless by design — documented"

echo; echo "=== 5. persistence in MySQL ==="
TEST_EMAIL="$EMAIL" TEST_PW="$PASSWORD" node -e "
const {PrismaClient}=require('@prisma/client');require('dotenv').config({path:'.env'});
const p=new PrismaClient();
(async()=>{
  const u=await p.user.findUnique({where:{email:process.env.TEST_EMAIL}});
  if(!u){console.log('FAIL  user row missing');process.exit(1)}
  const ok = /^\\\$2[aby]\\\$12\\\$/.test(u.passwordHash) && !String(u.passwordHash).includes(process.env.TEST_PW);
  console.log((ok?'PASS  ':'FAIL  ')+'stored digest is bcrypt cost 12: '+u.passwordHash.slice(0,10)+'… ('+u.passwordHash.length+' chars)');
  const rows=await p.refreshToken.findMany({where:{userId:u.id},select:{revokedAt:true,revokeReason:true,familyId:true}});
  const reasons=rows.map(r=>r.revokedAt?r.revokeReason:'active').join(', ');
  console.log('INFO  session rows for this user: '+rows.length+' ['+reasons+']');
  // One active row is expected: the session minted by /register, which this
  // script never logs out of. The login->refresh chain must be fully closed.
  const active=rows.filter(r=>!r.revokedAt).length;
  const closed=new Set(rows.filter(r=>r.revokedAt).map(r=>r.revokeReason));
  console.log((active===1?'PASS  ':'FAIL  ')+'exactly one session still live (the un-logged-out register one), got '+active);
  console.log((closed.has('rotated')&&closed.has('token-reuse')?'PASS  ':'FAIL  ')+'rotation and reuse-revocation both recorded: '+[...closed].join('+'));
  await p.\$disconnect();
})().catch(e=>{console.log('FAIL  '+e.message);process.exit(1)});
" > /tmp/auth-test-db.out 2>&1
DB_RC=$?
sed 's/^/      /' /tmp/auth-test-db.out
# Count these into the tally: piped output would otherwise lose the exit status,
# and a section that cannot fail the run is not a check.
DB_PASS=$(grep -c '^PASS' /tmp/auth-test-db.out || true)
DB_FAIL=$(grep -c '^FAIL' /tmp/auth-test-db.out || true)
# A nonzero exit with no printed FAIL still has to count as one failure
# (e.g. the script threw before reaching an assertion); with a printed FAIL the
# exit code is the same event, so it must not be counted twice.
if [ "$DB_RC" -ne 0 ] && [ "$DB_FAIL" -eq 0 ]; then DB_FAIL=1; fi
pass=$((pass + DB_PASS)); fail=$((fail + DB_FAIL))
printf '      (section 5 contributed %d passed, %d failed)\n' "$DB_PASS" "$DB_FAIL"

echo; echo "=== 6. phase 1 regression ==="
s=$(code "$BASE/api/system/health"); check "system/health -> 200" 200 "$s" "db=$(field ".data.database.status")"
s=$(code "$BASE/api/system/db/tables"); check "system/db/tables -> 200" 200 "$s" "$(field ".data.tables" | head -c 60)"
s=$(code "$BASE/api/system/meta"); check "system/meta -> 200" 200 "$s" "$(details 60)"
s=$(code "$BASE/api/nope"); check "unknown route -> 404 envelope" 404 "$s" "code=$(field ".error.code")"

rm -f "$BODY" "$JAR"
echo; echo "======== $pass passed, $fail failed ========"
[ "$fail" -eq 0 ]
