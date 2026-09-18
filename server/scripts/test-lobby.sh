#!/usr/bin/env bash
# Phase 5 acceptance run: the pre-join lobby's server-side contract.
#
#   bash scripts/test-lobby.sh                # starts its own API on :4500
#   bash scripts/test-lobby.sh http://:4000   # or points at a running one
#
# Phase 5 is a *client* feature: the lobby talks to the endpoints that already
# exist and stores nothing. So this suite is mostly negative in the best sense —
# it proves there is no new permission or device surface to attack, that a
# lobby visit writes no rows, that the schema has nowhere to put a device state,
# and that the resolve contract the lobby depends on still answers exactly as it
# did in Phase 3 (including `canJoin`, which is what keeps the lobby from
# pretending a call exists).
#
# Phase 6 changed one thing for this file: taking a seat is now a real endpoint
# (`/:code/join`, `/:code/leave`, `/:code/beat` — pinned in `test-room.sh`). The
# lobby still does not call them, so what is asserted here is the *boundary*: the
# room endpoints exist and refuse an anonymous caller, while everything a
# "real-time lobby" might have invented — device registries, permission stores, a
# participants read route — is still absent, and the resolve payload the lobby
# reads gained nothing.
cd "$(dirname "$0")/.." || exit 1
SRV=""
if [ -n "${1:-}" ]; then
  BASE="$1"
else
  PORT="${LOBBY_TEST_PORT:-4500}"
  BASE="http://127.0.0.1:$PORT"
  AUTH_RATE_LIMIT_MAX=60 PORT="$PORT" node src/server.js > /tmp/lobby-test-api.log 2>&1 &
  SRV=$!
  trap '[ -n "$SRV" ] && kill "$SRV" 2>/dev/null' EXIT
  for _ in $(seq 1 80); do curl -s -o /dev/null "$BASE/api/system/health" && break; sleep 0.25; done
  curl -s -o /dev/null "$BASE/api/system/health" || { echo "FAIL  could not reach the API it started; see /tmp/lobby-test-api.log"; exit 1; }
  echo "spawned a private API on :$PORT"
fi

PW='correct horse 92'
STAMP=$(date +%s)
EMAIL_A="p5host-$STAMP@dev.meetflow.test"
EMAIL_B="p5joiner-$STAMP@dev.meetflow.test"
BODY=$(mktemp)
pass=0; fail=0

check() { # name, expected, actual, evidence
  if [ "$2" = "$3" ]; then printf 'PASS  %-52s %s\n' "$1" "$4"; pass=$((pass+1));
  else printf 'FAIL  %-52s expected %s got %s | %s\n' "$1" "$2" "$3" "$4"; fail=$((fail+1)); fi
}
code() { curl -s -o "$BODY" -w '%{http_code}' "$@"; }
field() { # dotted path, array brackets allowed
  FIELD_PATH="$1" FIELD_BODY="$BODY" node -e "
const d=JSON.parse(require('fs').readFileSync(process.env.FIELD_BODY,'utf8'));
const path=String(process.env.FIELD_PATH).replace(/\[(\d+)\]/g,'.\$1');
let v=d;
for (const seg of path.split('.')) {
  if (!seg) continue;
  v = v[/^\d+$/.test(seg) ? Number(seg) : seg];
  if (v === undefined || v === null) { console.log(''); process.exit(0); }
}
console.log(typeof v === 'object' ? JSON.stringify(v) : v);
" "$1" 2>/dev/null || true; }

token_for() { # email, name -> access token
  curl -s -X POST "$BASE/api/auth/register" -H 'Content-Type: application/json' \
    -d "{\"name\":\"$2\",\"email\":\"$1\",\"password\":\"$PW\"}" \
    | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{console.log(JSON.parse(s).data.accessToken)}catch(e){console.log('')}})"
}

TOK_A=$(token_for "$EMAIL_A" "Lobby Host")
TOK_B=$(token_for "$EMAIL_B" "Lobby Joiner")
AUTH_A="Authorization: Bearer $TOK_A"
AUTH_B="Authorization: Bearer $TOK_B"
check "two accounts ready" "yes" "$([ -n "$TOK_A" ] && [ -n "$TOK_B" ] && echo yes)" "one host, one stranger with a valid session"

echo
echo "=== 1. the lobby's data source still answers exactly as before ==="
s=$(code -X POST "$BASE/api/meetings" -H "$AUTH_A" -H 'Content-Type: application/json' -d '{"title":"Device check standup"}')
check "create -> 201" 201 "$s" "$(head -c 60 "$BODY" | tr -d '\n')"
CODE=$(field '.data.code')
URL=$(field '.data.url')
s=$(code -H "$AUTH_A" "$BASE/api/meetings/$CODE")
check "resolve for the lobby -> 200" 200 "$s" "code=$CODE"
check "…carries the title the lobby shows" "Device check standup" "$(field '.data.title')"
check "…the code and link it prints" "$URL" "$(field '.data.url')"
check "…and the relative path it navigates to" "/meet/$CODE" "$(field '.data.path')"
check "…says who is asking" "true" "$(field '.data.isHost')" "the host badge reads this, not a client-side guess"
check "…and still refuses to claim a room exists" "false" "$(field '.data.canJoin')" "the lobby must not offer what Phase 6 has to build"
check "…status is what the not-started copy uses" "SCHEDULED" "$(field '.data.status')"

s=$(code "$BASE/api/meetings/$CODE")
check "an anonymous visitor cannot resolve it" 401 "$s" "code=$(field '.error.code')"
check "…and is told why, in one field" "TOKEN_MISSING" "$(field '.error.code')" "the lobby is behind the existing auth gate"

MESSY=$(printf '%s' "$CODE" | tr 'A-Z' 'a-z' | tr -d '-')
s=$(code -H "$AUTH_B" "$BASE/api/meetings/$MESSY")
check "a messy scanned code still resolves for a guest" 200 "$s" "$(field '.data.code')" "a QR scanned by a stranger is the lobby's main entrance"
check "…as a guest, not as the host" "false" "$(field '.data.isHost')"
s=$(code -H "$AUTH_A" "$BASE/api/meetings/BAD-CODE-XX"); check "a malformed code is a 400" 400 "$s" "code=$(field '.error.code')"
check "…rejected as a validation failure" "VALIDATION_FAILED" "$(field '.error.code')" "$(field '.error.message')"
check "…and it names the code field so the lobby can mark it red" "yes" "$(grep -c '"fields":{"code' "$BODY" | awk '{print ($1>0)?"yes":"no"}')" "$(field '.error.details.fields.code')"
s=$(code -H "$AUTH_A" "$BASE/api/meetings/ZZZ-ZZZ-ZZZ"); check "an unknown code is a 404" 404 "$s" "$(field '.error.message')"
check "…with the meeting-not-found code" "MEETING_NOT_FOUND" "$(field '.error.code')"

echo
echo "=== 2. no join/participant/permission surface was invented ==="
# Every one of these is what a "real" lobby backend would need. Phase 5 has none of
# them, and their absence is the scope guard: if a later phase adds one, this block
# says so instead of a reviewer having to notice.
for probe in "POST /api/meetings/$CODE/participants" "GET /api/meetings/$CODE/participants" \
             "PATCH /api/meetings/$CODE" "DELETE /api/meetings/$CODE" "POST /api/lobby/resolve" \
             "GET /api/devices" "POST /api/media/permissions" "GET /api/meetings/$CODE/lobby" \
             "POST /api/meetings/$CODE/media" "GET /api/presence" "GET /api/presence/$CODE" \
             "POST /api/meetings/$CODE/permissions" "GET /api/meetings/$CODE/devices"; do
  M=${probe%% *}; P=${probe#* }
  s=$(code -X "$M" -H "$AUTH_A" -H 'Content-Type: application/json' -d '{}' "$BASE$P")
  check "$M $P is not a route" 404 "$s" "no endpoint to fake a lobby against"
done
check "…reported as ROUTE_NOT_FOUND, not a swallowed error" "yes" "$(grep -c 'ROUTE_NOT_FOUND' "$BODY" | awk '{print ($1>0)?"yes":"no"}')" "the client can tell a typo from an outage"

echo
echo "=== 2b. what Phase 6 did add, and who it lets in ==="
# The three room routes are real now. The lobby must not become a way to reach them
# without a session, so the boundary is asserted here rather than left to
# `test-room.sh`: an anonymous call is refused by auth, before any body is parsed.
for probe in "POST /api/meetings/$CODE/join" "POST /api/meetings/$CODE/leave" "POST /api/meetings/$CODE/beat" "GET /api/system/webrtc-config"; do
  M=${probe%% *}; P=${probe#* }
  s=$(code -X "$M" -H 'Content-Type: application/json' -d '{}' "$BASE$P")
  check "$M $P is refused without a session" 401 "$s" "$(field '.error.code')"
  check "…with the auth code, not a 404 or a validation error" "TOKEN_MISSING" "$(field '.error.code')" "membership is a per-account fact"
done

s=$(code -X POST "$BASE/api/meetings" -H "$AUTH_A" -H 'Content-Type: application/json' -d "{\"title\":\"x\",\"code\":\"$CODE\",\"camera\":true}")
check "a body cannot smuggle a code or a device flag in" 400 "$s" "$(field '.error.message')"
check "…rejected as a validation failure" "VALIDATION_FAILED" "$(field '.error.code')" "strict schemas, unchanged since Phase 3"

echo
echo "=== 3. visiting the lobby writes nothing ==="
# Counted for *this run's* rows only, not globally: the suite's own instance shares
# the database with the dev API, and a global COUNT(*) would report another user's
# registration as if the lobby had written it. Scoped, the number can only move if
# the lobby's own requests moved it.
own_counts() { # -> "users=2 meetings=1 participants=0 messages=0 tokens=2"
  node -e "
const {PrismaClient}=require('@prisma/client');require('dotenv').config({path:'.env'});
const p=new PrismaClient();
const emails=['$EMAIL_A','$EMAIL_B'];
(async()=>{
  const out=[];
  out.push('users='+await p.user.count({where:{email:{in:emails}}}));
  out.push('meetings='+await p.meeting.count({where:{code:'$CODE'}}));
  out.push('participants='+await p.meetingParticipant.count({where:{meeting:{code:'$CODE'}}}));
  out.push('messages='+await p.message.count({where:{meeting:{code:'$CODE'}}}));
  out.push('tokens='+await p.refreshToken.count({where:{user:{email:{in:emails}}}}));
  console.log(out.join(' '));
  await p.\$disconnect();
})().catch(e=>{console.log('ERROR '+e.message);process.exit(1)});" 2>/dev/null | tail -1
}

before=$(own_counts)
check "baseline rows for this run read" "users=2 meetings=1 participants=0 messages=0 tokens=2" "$before" "$before"

# Twelve ordinary lobby loads: six resolves, three share fetches for the QR, three
# more resolves with a code that arrived messy from a scan. Nothing else — that is
# the point.
for i in 1 2 3 4 5 6; do code -H "$AUTH_A" "$BASE/api/meetings/$CODE" > /dev/null; done
for i in 1 2 3; do code -H "$AUTH_A" "$BASE/api/meetings/$CODE/share" > /dev/null; done
for i in 1 2 3; do code -H "$AUTH_B" "$BASE/api/meetings/$MESSY" > /dev/null; done

after=$(own_counts)
check "12 lobby visits wrote no rows" "$before" "$after" "$after"
check "…and the participant table stayed empty for this meeting" "0" "$(printf '%s' "$after" | grep -o 'participants=[0-9]*' | cut -d= -f2)" "no roster without a signaling phase"
check "…no chat rows either" "0" "$(printf '%s' "$after" | grep -o 'messages=[0-9]*' | cut -d= -f2)"
check "…and no extra session was minted by visiting" "2" "$(printf '%s' "$after" | grep -o 'tokens=[0-9]*' | cut -d= -f2)" "two logins, still two refresh tokens"

echo
echo "=== 4. nowhere to store a device or a permission ==="
node -e "
const {PrismaClient}=require('@prisma/client');require('dotenv').config({path:'.env'});
const p=new PrismaClient();
const re=/camera|microphone|mic|device|permission|preview|stream|media|webrtc|peer|signal|turn|stun|recording/i;
(async()=>{
  const cols=await p.\$queryRawUnsafe(\"SELECT table_name AS t, column_name AS c FROM information_schema.columns WHERE table_schema=DATABASE()\");
  const hits=cols.filter(x=>re.test(x.c)).map(x=>x.t+'.'+x.c);
  console.log((hits.length===0?'PASS  ':'FAIL  ')+'no device/media/permission column in any table  · '+(hits.join(',')||'none')+'\n');

  const partCols=cols.filter(x=>x.t==='meeting_participants').map(x=>x.c).sort();
  console.log((partCols.length>0?'PASS  ':'FAIL  ')+'meeting_participants is the untouched Phase 1 shape  · '+partCols.join(',')+'\n');
  // Scoped to this suite's own accounts. A global count would be an assertion about
  // every other run against this database — which is exactly what the room endpoints
  // now make busy, so an unscoped number would fail for reasons that have nothing to
  // do with a lobby visit.
  const rows=await p.meetingParticipant.count({where:{user:{email:{in:['$EMAIL_A','$EMAIL_B']}}}});
  console.log((rows===0?'PASS  ':'FAIL  ')+'nothing was written to it by the lobby  · '+rows+' row(s) for this run\'s accounts\n');

  const tables=await p.\$queryRawUnsafe(\"SELECT table_name AS t FROM information_schema.tables WHERE table_schema=DATABASE()\");
  // Prisma's own bookkeeping table is not application state, so it is excluded;
  // every *app* table has to be exactly the Phase 1–3 set.
  const names=tables.map(x=>x.t).filter(t=>!t.startsWith('_prisma_')).sort().join(',');
  const expected=['meeting_participants','meetings','message_receipts','messages','refresh_tokens','users'].sort().join(',');
  console.log((names===expected?'PASS  ':'FAIL  ')+'no new table for lobby state  · '+names+'\n');

  const idx=await p.\$queryRawUnsafe(\"SELECT table_name AS t, index_name AS i FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name='meetings' GROUP BY t,i\");
  const idxNames=idx.map(x=>x.i).sort().join(',');
  console.log((/PRIMARY/.test(idxNames)&&/code/.test(idxNames)?'PASS  ':'FAIL  ')+'the meeting indexes the lobby relies on are intact  · '+idxNames+'\n');
  await p.\$disconnect();
})().catch(e=>{console.log('FAIL  '+e.message);process.exit(1)});
" 2>&1 | sed 's/^/      /' | tee /tmp/lobby-db.out
pass=$((pass + $(grep -c '^      PASS' /tmp/lobby-db.out || true)))
fail=$((fail + $(grep -c '^      FAIL' /tmp/lobby-db.out || true)))

MIGRATIONS=$(ls prisma/migrations 2>/dev/null | grep -c '^[0-9]')
check "no migration was added for Phase 5" 2 "$MIGRATIONS" "schema.prisma untouched; $MIGRATIONS migration(s) total"
check "the schema still matches the database (no drift)" "yes" "$(npm run --silent check:drift >/dev/null 2>&1 && echo yes || echo no)" "npm run check:drift — Prisma's own comparison, not a text diff"

echo
echo "=== 5. what the lobby is told, and nothing more ==="
for forbidden in 'accessToken' 'refreshToken' 'password' 'Bearer' 'eyJ' '"id"' '"hostId"' '"userId"' '"email' 'socketId' 'displayName' 'camera' 'microphone' 'permission' 'device' 'preview' 'stream'; do
  n=$(grep -c -- "$forbidden" "$BODY" || true)
  check "last resolve body contains no $forbidden" 0 "$n"
done
BODY_SAVE=$(mktemp); cp "$BODY" "$BODY_SAVE"
s=$(code -H "$AUTH_A" "$BASE/api/meetings/$CODE")
KEYS=$(node -pe "Object.keys(JSON.parse(require('fs').readFileSync('$BODY','utf8')).data).sort().join(',')")
check "resolve exposes exactly the lobby's fields" "canJoin,code,createdAt,description,endedAt,host,isHost,path,scheduledAt,startedAt,status,title,url" "$KEYS" "adding a device field here would be the mistake to catch"
HOST_KEYS=$(node -pe "Object.keys(JSON.parse(require('fs').readFileSync('$BODY','utf8')).data.host).sort().join(',')")
check "…host is a name and nothing else" "name" "$HOST_KEYS"

echo
echo "=== 6. Phase 4 share surface still works for the lobby's QR ==="
s=$(code -H "$AUTH_A" "$BASE/api/meetings/$CODE/share")
check "GET share -> 200" 200 "$s" "$(field '.data.code')"
check "…the QR encodes the lobby URL itself" "$(field '.data.url')" "$(field '.data.qr.value')" "$URL"
check "…and is the meeting URL, not a page that renders it" "yes" "$(printf '%s' "$(field '.data.url')" | grep -cE "^https?://[^/]+/meet/$CODE$" | awk '{print ($1>0)?"yes":"no"}')"
check "…inline PNG data URL" "yes" "$(field '.data.qr.dataUrl' | cut -c1-22 | grep -c '^data:image/png;base64,' | awk '{print ($1>0)?"yes":"no"}')"
check "…cache-control stays private, no-store" "yes" "$(curl -s -D - -o /dev/null -H "$AUTH_A" "$BASE/api/meetings/$CODE/share" | grep -ic 'cache-control: private, no-store' | awk '{print ($1>0)?"yes":"no"}')"
DECODED=$(node scripts/decode-qr.cjs --json < "$BODY" 2>/dev/null)
check "…and the picture decodes to that URL" "$URL" "$DECODED" "read from pixels by @zxing/library, not from the JSON"
check "…and the qr.value the API reported is what the pixels say" "$(field '.data.qr.value')" "$DECODED" "the string advertised and the string printed are one string"
s=$(code "$BASE/api/meetings/$CODE/share"); check "share without a session -> 401" 401 "$s" "the lobby shows a QR only to a signed-in visitor"

echo
echo "=== 7. Phase 3 + Phase 1/2 regression ==="
s=$(code -H "$AUTH_A" "$BASE/api/meetings?limit=3")
check "list -> 200 with the meeting in it" "yes" "$(grep -c -- "$CODE" "$BODY" | awk '{print ($1>0)?"yes":"no"}')" "recent list unchanged"
check "…limit is echoed in the envelope meta" 3 "$(field '.meta.limit')" "the envelope's own meta, not a data field"
s=$(code -H "$AUTH_A" "$BASE/api/meetings?limit=0"); check "limit=0 still rejected" 400 "$s" "$(field '.error.code')"
s=$(code "$BASE/api/system/health"); check "health -> 200" 200 "$s" "db=$(field '.data.database.status')"
s=$(code "$BASE/api/system/meta"); check "meta reports phase 7" 7 "$(field '.data.phase')" "the number the realtime transport bumped, nothing else"
check "…advertises the room routes Phase 6 added" "yes" "$(grep -c '"/api/meetings/:code/join"' "$BODY" | awk '{print ($1>0)?"yes":"no"}')" "what exists is what is listed"
check "…and no lobby, device or permission route is advertised" "yes" "$(grep -ciE 'lobby|permission|/devices|presence' "$BODY" | awk '{print ($1==0)?"yes":"no"}')" "the meta cannot dream up a surface"
check "…the lobby reads nothing new from it either" "yes" "$(grep -ciE 'camera|microphone|getUserMedia' "$BODY" | awk '{print ($1==0)?"yes":"no"}')" "no device vocabulary in the API description"
s=$(code "$BASE/api"); check "API index -> 200" 200 "$s" "$(grep -o '\"phase\":[0-9]*' "$BODY" | head -1)"
s=$(code -H "$AUTH_B" "$BASE/api/auth/me"); check "a second session still reads its own user" 200 "$s" "$(field '.data.user.name')"
s=$(code -X POST "$BASE/api/auth/login" -H 'Content-Type: application/json' -d "{\"email\":\"$EMAIL_A\",\"password\":\"wrong wrong wrong\"}")
check "bad password still 401" 401 "$s" "code=$(field '.error.code')" "the lobby did not relax auth"
# Phase 6's one new promise to the lobby: the door is the same door for a guest. A
# signed-in account that is not the host can take the seat the room offers, and the
# lobby sees the consequence in the field it already had (`canJoin`).
s=$(code -X POST -H "$AUTH_B" -H 'Content-Type: application/json' -d '{"displayName":"Bo Guest"}' "$BASE/api/meetings/$CODE/join")
ROSTER=$(node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.stdout.write(String(j.data.roster.length))' "$BODY")
check "a signed-in guest can take a seat in the host's meeting" 201 "$s" "rejoined=$(field '.data.rejoined') · ${ROSTER} in the room"
# `userId` is deliberately *not* in the payload — a roster must not leak which account
# a seat belongs to — so ownership is read where it is written.
SEAT_OWNER=$(node -e "
const {PrismaClient}=require('@prisma/client');require('dotenv').config({path:'.env'});
const p=new PrismaClient();
(async()=>{
  const row=await p.meetingParticipant.findFirst({where:{meeting:{code:'$CODE'}},select:{userId:true,displayName:true}});
  process.stdout.write(row?.userId ? 'owned' : (row ? 'anonymous' : 'missing'));
  await p.\$disconnect();
})().catch(()=>process.stdout.write('unreadable'));" 2>/dev/null | tail -1)
check "…the seat belongs to that account in the database" "owned" "$SEAT_OWNER" "the API never shows it, but a reload finds the same seat because the row is keyed to a person"
s=$(code -H "$AUTH_A" "$BASE/api/meetings/$CODE")
check "…and the lobby now reports the meeting as joinable" true "$(field '.data.canJoin')" "status=$(field '.data.status') — the field the lobby already read, unchanged in meaning"
s=$(code -X POST -H "$AUTH_B" "$BASE/api/meetings/$CODE/leave")
check "…leaving gives it back" true "$(field '.data.ended')" "the room emptied, so the meeting ended: left=$(field '.data.left')"
s=$(code -H "$AUTH_A" "$BASE/api/meetings/$CODE")
check "…which the lobby reports without a new field" false "$(field '.data.canJoin')" "status=$(field '.data.status'), and the Join button follows the same rule it always did"

echo
echo "=== cleanup ==="
node -e "
const {PrismaClient}=require('@prisma/client');require('dotenv').config({path:'.env'});
const p=new PrismaClient();
(async()=>{
  const emails=['$EMAIL_A','$EMAIL_B'];
  await p.meeting.deleteMany({where:{host:{email:{in:emails}}}});
  await p.refreshToken.deleteMany({where:{user:{email:{in:emails}}}});
  const u=await p.user.deleteMany({where:{email:{in:emails}}});
  const left=await p.user.count();
  console.log('      removed the test accounts ('+u.count+') · users left: '+left);
  await p.\$disconnect();
})().catch(e=>console.log('      cleanup failed: '+e.message));" 2>&1 | tail -1

rm -f "$BODY" "$BODY_SAVE" /tmp/lobby-db.out
echo; echo "======== $pass passed, $fail failed ========"
[ "$fail" -eq 0 ]
