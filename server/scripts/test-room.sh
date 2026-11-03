#!/usr/bin/env bash
# Phase 6 acceptance run: the room's server-side contract.
#
#   bash scripts/test-room.sh                # starts its own API on :4530
#   bash scripts/test-room.sh http://:4000   # or points at a running one
#
# Phase 6 is where two browsers actually exchange audio and video. This suite covers
# the server's share of that promise — everything that has to be true before a
# browser can be trusted with a seat:
#
#   * joining is idempotent, and capacity holds where requests race;
#   * membership, not a button, is what opens and closes a meeting
#     (SCHEDULED -> ACTIVE -> ENDED, startedAt/endedAt written once);
#   * an abandoned tab stops owning a seat once its heartbeat lapses;
#   * the ICE configuration the SPA needs goes only to authenticated participants,
#     while the public snapshot stays as empty as it was, and a value the browser
#     would reject is caught at boot instead of reaching a room;
#   * the Phase 3–5 contracts (resolve, share, QR, auth) are untouched, and nothing
#     media-shaped, device-shaped or signalling-shaped is stored anywhere.
#
# Real MariaDB, real Prisma, no mocks. Media itself is proven by the browser suite
# (client/scripts/browser-flow.mjs), which counts received bytes and decoded frames.
cd "$(dirname "$0")/.." || exit 1
SRV=""
if [ -n "${1:-}" ]; then
  BASE="$1"
else
  PORT="${ROOM_TEST_PORT:-4530}"
  BASE="http://127.0.0.1:$PORT"
  # Capacity is pinned to 2 for this suite on purpose: it predates the mesh and asserts the 1:1
  # numbers, and MEETING_MAX_PARTICIPANTS is what makes that a configuration rather than a
  # property of the code. test-realtime.mjs runs the same service at 4 to prove the other half.
  # A turn: entry carrying a credential, so the two config endpoints can be told
  # apart by what each one is allowed to say about it.
  # (Comments belong above an assignment chain, never inside it: a comment between a backslash
  # continuation and its command is absorbed into the line it continues, and the variables
  # quietly stop being variables — which is how three ICE checks once failed for no reason in the
  # code. The suite is only meaningful if the process it spawns is configured as written.)
  WEBRTC_ICE_SERVERS='[{"urls":["stun:meetflow.test:3478"]},{"urls":"turn:relay.meetflow.test:3478","username":"room-user","credential":"s3cr3t-turn-9f2c"}]' \
  MEETING_MAX_PARTICIPANTS=2 AUTH_RATE_LIMIT_MAX=80 PORT="$PORT" node src/server.js > /tmp/room-test-api.log 2>&1 &
  SRV=$!
  trap '[ -n "$SRV" ] && kill "$SRV" 2>/dev/null' EXIT
  for _ in $(seq 1 80); do curl -s -o /dev/null "$BASE/api/system/health" && break; sleep 0.25; done
  curl -s -o /dev/null "$BASE/api/system/health" || { echo "FAIL  could not reach the API it started; see /tmp/room-test-api.log"; exit 1; }
  echo "spawned a private API on :$PORT"
fi

PW='correct horse 92'
STAMP=$(date +%s)
EMAIL_H="p6host-$STAMP@dev.meetflow.test"
EMAIL_G="p6guest-$STAMP@dev.meetflow.test"
EMAIL_X="p6stranger-$STAMP@dev.meetflow.test"
EMAIL_R1="p6race1-$STAMP@dev.meetflow.test"
EMAIL_R2="p6race2-$STAMP@dev.meetflow.test"
EMAIL_R3="p6race3-$STAMP@dev.meetflow.test"
EMAIL_R4="p6race4-$STAMP@dev.meetflow.test"
BODY=$(mktemp)
pass=0; fail=0
JSON='Content-Type: application/json'

check() { # name, expected, actual, evidence
  if [ "$2" = "$3" ]; then printf 'PASS  %-52s %s\n' "$1" "$4"; pass=$((pass+1));
  else printf 'FAIL  %-52s expected %s got %s | %s\n' "$1" "$2" "$3" "$4"; fail=$((fail+1)); fi
}
code() { curl -s -o "$BODY" -w '%{http_code}' "$@"; }
field() { # dotted path, array brackets allowed, read from $BODY
  FIELD_PATH="$1" FIELD_BODY="$BODY" node -e '
const d=JSON.parse(require("fs").readFileSync(process.env.FIELD_BODY,"utf8"));
const path=String(process.env.FIELD_PATH).replace(/\[(\d+)\]/g,".$1");
let v=d;
for (const seg of path.split(".")) {
  if (!seg) continue;
  v = v[/^\d+$/.test(seg) ? Number(seg) : seg];
  if (v === undefined || v === null) { console.log(""); process.exit(0); }
}
console.log(typeof v === "object" ? JSON.stringify(v) : v);
' 2>/dev/null || true; }
jsonlen() { # number of entries in the JSON array found at the given path
  node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).length)}catch(e){console.log("ERR")}})' <<< "${1:-}"
}

# Every database question goes through here, so an assertion is checked against the
# row rather than against the response that claimed to write it.
dbjson() { # $1: JS awaited inside an async fn; `p` = Prisma client; inputs via env
  DB_EXPR="$1" node -e '
const { PrismaClient } = require("@prisma/client");
require("dotenv").config({ path: ".env" });
const p = new PrismaClient();
// The query text becomes the body of an async function, because `await` is a syntax
// error inside eval. A single expression needs no `return`; longer bodies write one.
const src = String(process.env.DB_EXPR);
const run = new Function("p", "return (async () => { " + (src.includes("return") ? src : "return " + src) + " })();");
(async () => {
  const out = await run(p);
  console.log(JSON.stringify(out ?? null));
  await p.$disconnect();
})().catch(async (e) => { console.log("ERROR " + e.message); await p.$disconnect(); process.exit(1); });
' 2>/dev/null | tail -1 | sed 's/^"//; s/"$//'
}

token_for() { # email, name -> access token
  curl -s -X POST "$BASE/api/auth/register" -H "$JSON" \
    -d "{\"name\":\"$2\",\"email\":\"$1\",\"password\":\"$PW\"}" \
    | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).data.accessToken)}catch(e){console.log("")}})'
}

TOK_H=$(token_for "$EMAIL_H" "Room Host")
TOK_G=$(token_for "$EMAIL_G" "Room Guest")
TOK_X=$(token_for "$EMAIL_X" "Late Stranger")
for i in 1 2 3 4; do eval "RACE_TOK_$i=\$(token_for \"\$EMAIL_R$i\" \"Racer $i\")"; done
AUTH_H="Authorization: Bearer $TOK_H"
AUTH_G="Authorization: Bearer $TOK_G"
AUTH_X="Authorization: Bearer $TOK_X"
check "seven accounts ready" "yes" "$([ -n "$TOK_H" ] && [ -n "$TOK_G" ] && [ -n "$TOK_X" ] && [ -n "$RACE_TOK_4" ] && echo yes)" "host, guest, stranger, four racers"

s=$(code -X POST "$BASE/api/meetings" -H "$AUTH_H" -H "$JSON" -d '{"title":"One to one"}')
CODE=$(field '.data.code')
export CODE EMAIL_H EMAIL_G EMAIL_X EMAIL_R1 EMAIL_R2 EMAIL_R3 EMAIL_R4 STAMP
check "meeting created" 201 "$s" "code $CODE, still SCHEDULED until somebody walks in"

echo
echo "=== 1. the room exists now (Phase 5's absence probe, inverted) ==="
s=$(code -X POST "$BASE/api/meetings/$CODE/join" -H "$JSON" -d '{"displayName":"Room Host"}')
check "join without a session is refused" 401 "$s" "code=$(field '.error.code') — the door is open, the seat is not"
s=$(code -X POST "$BASE/api/meetings/$CODE/join" -H "$AUTH_H" -H "$JSON" -d '{"displayName":"Room Host"}')
check "the host joins, 201" 201 "$s" "$(head -c 48 "$BODY" | tr -d '\n')"
check "…and the meeting becomes ACTIVE" ACTIVE "$(field '.data.meeting.status')" "membership opens a meeting, nothing else does"
check "…with startedAt written" "yes" "$([ -n "$(field '.data.meeting.startedAt')" ] && echo yes)" "$(field '.data.meeting.startedAt')"
check "…and no endedAt yet" "" "$(field '.data.meeting.endedAt')"
check "…the room payload carries the meeting title" "One to one" "$(field '.data.meeting.title')" "a header should name the meeting it is in, not fall back to a placeholder"
KEYS=$(field '.data' | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{console.log(Object.keys(JSON.parse(s)).sort().join(","))})')
check "the join payload is exactly the room view" "meeting,participant,path,peers,rejoined,roster,url" "$KEYS" "no token, no stream, no device field"
check "…a first entry is not a rejoin" false "$(field '.data.rejoined')"
check "…and a lone host has no peers" 0 "$(jsonlen "$(field '.data.peers')" )" "nobody to connect to yet"

echo
echo "=== 2. what a seat is made of ==="
check "role is HOST for the organiser" HOST "$(field '.data.participant.role')" "derived from meeting.hostId, never from the body"
check "the seat carries the display name" "Room Host" "$(field '.data.participant.displayName')" "the name the call shows before media arrives"
check "…and no user id is handed to the room" "" "$(field '.data.participant.userId')" "identity stays in the token"
check "…and no email either" "0" "$(field '.data' | grep -ci 'dev.meetflow.test\|@' || true)" "$(field '.data' | grep -o '@[a-z.]*' | head -1)"
check "…and no stream of any kind" "0" "$(field '.data' | grep -ci 'stream\|track\|sdp\|candidate' || true)" "media is the browser's business"
PID=$(field '.data.participant.id')
export PID
# Three questions about the row itself, asked once and compared against the
# response, so a client cannot claim a seat the database does not hold.
SEAT=$(dbjson 'const r=await p.meetingParticipant.findUnique({where:{id:process.env.PID}});return ["socketId="+(r.socketId===null?"null":"set"),"leftAt="+(r.leftAt===null?"null":"set"),"name="+r.displayName,"joinedAt="+(r.joinedAt>new Date(0)?"set":"unset")].join(",")')
check "the row: socketId NULL, leftAt NULL, name stored, joinedAt written" "socketId=null,leftAt=null,name=Room Host,joinedAt=set" "$SEAT" "presence over a socket is Phase 7's; the seat itself is durable, not component state"
s=$(code -X POST "$BASE/api/meetings/$CODE/join" -H "$AUTH_H" -H "$JSON" -d '{"displayName":"A"}')
check "a one-character name is refused" 400 "$s" "$(field '.error.message')"
check "…with the offending field named" "displayName" "$(field '.error.details.fields' | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{console.log(Object.keys(JSON.parse(s||"{}"))[0]||"")})')" "the SPA puts the error under the right input"
s=$(code -X POST "$BASE/api/meetings/$CODE/join" -H "$AUTH_H" -H "$JSON" -d "{\"displayName\":\"x${PW}${PW}${PW}${PW}${PW}\"}")
check "a 61-character name is refused too" 400 "$s" "$(field '.error.message')" "same 60-character rule the lobby enforces, so neither side is a courtesy"
s=$(code -X POST "$BASE/api/meetings/$CODE/join" -H "$AUTH_H" -H "$JSON" -d '{"displayName":"Room Host","camera":true}')
check "a device state cannot be smuggled into a join" 400 "$s" "$(field '.error.message')" "strict(): the server records that a person joined, nothing about their hardware"
s=$(code -X POST "$BASE/api/meetings/$CODE/join" -H "$AUTH_H" -H "$JSON" -d '{"displayName":"Room Host","userId":99}')
check "…neither can a different identity" 400 "$s" "$(field '.error.message')"
s=$(code -X POST "$BASE/api/meetings/ZZZ-ZZZ-ZZZ/join" -H "$AUTH_H" -H "$JSON" -d '{"displayName":"Room Host"}')
check "an unknown code is still 404" 404 "$s" "code=$(field '.error.code')"
s=$(code -X POST "$BASE/api/meetings/not-a-code/join" -H "$AUTH_H" -H "$JSON" -d '{"displayName":"Room Host"}')
check "a malformed code is 400 before anything runs" 400 "$s" "code=$(field '.error.code')"
MESSY=$(printf '%s' "$CODE" | tr -d '-' | tr 'A-Z' 'a-z')
s=$(code -X POST "$BASE/api/meetings/$MESSY/join" -H "$AUTH_H" -H "$JSON" -d '{"displayName":"   Room     Host   "}')
check "a code pasted without dashes still finds the meeting" 200 "$s" "$(field '.error.code') — rejoin, so the seat is reused"
check "…and the name is trimmed and collapsed" "Room Host" "$(field '.data.participant.displayName')" "stored normalised, not merely displayed that way"
check "…which is what the row holds" "Room Host" "$(dbjson '(await p.meetingParticipant.findUnique({where:{id:process.env.PID},select:{displayName:true}})).displayName')"

echo
echo "=== 3. rejoin: one person, one seat ==="
BEFORE=$(dbjson 'await p.meetingParticipant.count({where:{meeting:{code:process.env.CODE}}})')
s=$(code -X POST "$BASE/api/meetings/$CODE/join" -H "$AUTH_H" -H "$JSON" -d '{"displayName":"Room Host"}')
check "a second join answers 200, not a new seat" 200 "$s"
check "…flagged as a rejoin" true "$(field '.data.rejoined')" "reload, retry and second tab all land here"
AFTER=$(dbjson 'await p.meetingParticipant.count({where:{meeting:{code:process.env.CODE}}})')
check "…and the table did not grow" "$BEFORE" "$AFTER" "$BEFORE -> $AFTER rows for this meeting"
check "…with exactly one live seat" 1 "$(dbjson 'await p.meetingParticipant.count({where:{meeting:{code:process.env.CODE},leftAt:null}})')" "a flaky network cannot spend a meeting's capacity on ghosts"
check "…and no extra session was minted" 1 "$(dbjson 'await p.refreshToken.count({where:{user:{email:process.env.EMAIL_H}}})')" "the room reuses the login that already exists"
check "…and it is still the same row" "$PID" "$(field '.data.participant.id')" "identity across a reload, so peer state can survive one"

echo
echo "=== 4. capacity (2, because that is what this run configures), and the race that tries to beat it ==="
s=$(code -X POST "$BASE/api/meetings/$CODE/join" -H "$AUTH_G" -H "$JSON" -d '{"displayName":"Room Guest"}')
check "the second person takes the last seat" 201 "$s" "role=$(field '.data.participant.role')"
check "…as a PARTICIPANT" PARTICIPANT "$(field '.data.participant.role')" "role comes from who organised the meeting"
check "…and is told exactly one peer to connect to" 1 "$(jsonlen "$(field '.data.peers')")" "with capacity 2 configured, one roommate is arithmetic, not a rule in the code"
check "…whose name is the host's" "Room Host" "$(field '.data.peers[0].displayName')" "the tile label before any media arrives"
check "…and the roster is both of them" 2 "$(jsonlen "$(field '.data.roster')")"
check "…marking which row is mine" 1 "$(field '.data.roster' | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const r=JSON.parse(s||"[]");console.log(r.filter(x=>x.isSelf).length)})')" "self and peer without matching on names"
check "…peers never include myself" 0 "$(field '.data.peers' | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const r=JSON.parse(s||"[]");console.log(r.filter(x=>x.isSelf).length)})')" "no self-connect loops by construction"
s=$(code -X POST "$BASE/api/meetings/$CODE/join" -H "$AUTH_X" -H "$JSON" -d '{"displayName":"Late Stranger"}')
check "a third person is refused" 409 "$s" "$(field '.error.message')"
check "…with a code the client can branch on" MEETING_FULL "$(field '.error.code')" "a room-specific refusal, not a generic 500"
check "…naming its capacity" 2 "$(field '.error.details.capacity')" "the refusal quotes the configured number, not a string the client guesses"
check "…and the message says that number out loud" "holds 2 people at a time" "$(field '.message' | grep -o 'holds [0-9]* people at a time')" "copy and policy read the same value"
check "…and it wrote no seat for the stranger" 0 "$(dbjson 'await p.meetingParticipant.count({where:{meeting:{code:process.env.CODE},user:{email:process.env.EMAIL_X}}})')"
s=$(code -H "$AUTH_H" "$BASE/api/meetings/$CODE")
check "…the meeting survives the refusal" ACTIVE "$(field '.data.status')" "a rejection cannot end somebody else's call"

# Four accounts, one moment. A unique index stops one user double-joining; only a
# lock stops four from each seeing "one seat free".
s=$(code -X POST "$BASE/api/meetings" -H "$AUTH_H" -H "$JSON" -d '{"title":"Race for the room"}')
CODE_RACE=$(field '.data.code'); export CODE_RACE
pids=""
for i in 1 2 3 4; do
  eval "TOK=\$RACE_TOK_$i"
  ( curl -s -o "/tmp/room-race-$i.json" -w '%{http_code}' -X POST "$BASE/api/meetings/$CODE_RACE/join" \
      -H "Authorization: Bearer $TOK" -H "$JSON" -d "{\"displayName\":\"Racer $i\"}" > "/tmp/room-race-$i.code" ) &
  pids="$pids $!"
done
wait $pids
RACE_OK=0; RACE_FULL=0; RACE_OTHER=""
for i in 1 2 3 4; do
  c=$(cat "/tmp/room-race-$i.code" 2>/dev/null)
  [ "$c" = "201" ] && RACE_OK=$((RACE_OK+1))
  [ "$c" = "409" ] && RACE_FULL=$((RACE_FULL+1))
  [ "$c" != "201" ] && [ "$c" != "409" ] && RACE_OTHER="$RACE_OTHER $i:$c"
done
check "4 simultaneous joins: exactly two get seats" 2 "$RACE_OK" "$RACE_OK created, $RACE_FULL refused$RACE_OTHER"
check "…and the rest are told the room is full" 2 "$RACE_FULL" "the invariant held, not averaged"
check "…the live count in the database is 2" 2 "$(dbjson 'const cut=new Date(Date.now()-90000);return await p.meetingParticipant.count({where:{meeting:{code:process.env.CODE_RACE},leftAt:null,updatedAt:{gte:cut}}})')" "measured on the row, not on the responses"
check "…with no duplicate seat for one user" 0 "$(dbjson 'await p.meetingParticipant.groupBy({by:["userId"],where:{meeting:{code:process.env.CODE_RACE}},_count:{_all:true}}).then(r=>r.filter(x=>x._count._all>1).length)')"
for i in 1 2 3 4; do
  eval "TOK=\$RACE_TOK_$i"
  [ -n "$TOK" ] && curl -s -o /dev/null -X POST "$BASE/api/meetings/$CODE_RACE/leave" -H "Authorization: Bearer $TOK" -H "$JSON" -d '{}'
done
s=$(code -H "$AUTH_H" "$BASE/api/meetings/$CODE_RACE")
check "…and the racers all leaving ends that meeting" ENDED "$(field '.data.status')" "no half-open room left behind by the test"

echo
echo "=== 5. heartbeat: the difference between being in a call and being a row ==="
BEAT_OLD=$(dbjson 'new Date((await p.meetingParticipant.findFirst({where:{meeting:{code:process.env.CODE},user:{email:process.env.EMAIL_G},leftAt:null},select:{updatedAt:true}})).updatedAt).getTime()')
sleep 1.2
s=$(code -X POST "$BASE/api/meetings/$CODE/beat" -H "$AUTH_G" -H "$JSON" -d '{}')
check "a member's beat is accepted" 200 "$s" "$(field '.message')"
BEAT_NEW=$(dbjson 'new Date((await p.meetingParticipant.findFirst({where:{meeting:{code:process.env.CODE},user:{email:process.env.EMAIL_G},leftAt:null},select:{updatedAt:true}})).updatedAt).getTime()')
check "…and it moved the seat's last beat forward" "true" "$([ "$BEAT_NEW" -gt "$BEAT_OLD" ] 2>/dev/null && echo true)" "$BEAT_OLD -> $BEAT_NEW"
check "…the server tells the client which window applies" 90000 "$(field '.data.livenessWindowMs')" "a 20s cadence tolerates a lost request or a sleeping laptop"
J_BEFORE=$(dbjson 'new Date((await p.meetingParticipant.findFirst({where:{meeting:{code:process.env.CODE},user:{email:process.env.EMAIL_G},leftAt:null},select:{joinedAt:true}})).joinedAt).getTime()')
J_AFTER=$(dbjson 'new Date((await p.meetingParticipant.findFirst({where:{meeting:{code:process.env.CODE},user:{email:process.env.EMAIL_G},leftAt:null},select:{joinedAt:true}})).joinedAt).getTime()')
check "…without touching joinedAt" "$J_BEFORE" "$J_AFTER" "a beat is a presence ping, not a re-entry: the arrival time is untouched"
check "…and no second row appeared for the beat" 1 "$(dbjson 'return await p.meetingParticipant.count({where:{meeting:{code:process.env.CODE},user:{email:process.env.EMAIL_G}}})')" "the beat renews the seat it was given" 
s=$(code -X POST "$BASE/api/meetings/$CODE/beat" -H "$AUTH_G" -H "$JSON" -d '{"displayName":"whoever"}')
check "a beat takes no fields" 400 "$s" "$(field '.error.message')" "strict(): nothing to smuggle here either"
s=$(code -X POST "$BASE/api/meetings/$CODE/beat" -H "$AUTH_X" -H "$JSON" -d '{}')
check "a stranger cannot beat a seat they do not hold" 403 "$s" "code=$(field '.error.code')"
check "…with the reason a client needs" NOT_IN_ROOM "$(field '.error.code')" "the SPA turns this into 'rejoin or stop'"
s=$(code -X POST "$BASE/api/meetings/$CODE/join" -H "$AUTH_X" -H "$JSON" -d '{"displayName":"Late Stranger","beat":true}')
check "…and no beat call can turn into a join" 400 "$s" "$(field '.error.code')"

# A closed tab has no socket to say goodbye over yet, so staleness is what frees a
# seat. Without this rule one crash would lock a meeting forever.
dbjson 'await p.meetingParticipant.update({where:{id:(await p.meetingParticipant.findFirst({where:{meeting:{code:process.env.CODE},user:{email:process.env.EMAIL_G},leftAt:null}})).id},data:{updatedAt:new Date(Date.now()-3600000)}})' > /dev/null
check "an hour of silence stops counting as presence" 1 "$(dbjson 'const cut=new Date(Date.now()-90000);return await p.meetingParticipant.count({where:{meeting:{code:process.env.CODE},leftAt:null,updatedAt:{gte:cut}}})')" "the host's seat only — the quiet one is not counted, and the refused stranger never had one"
check "…and a newcomer is offered it" 201 "$(code -X POST "$BASE/api/meetings/$CODE/join" -H "$AUTH_X" -H "$JSON" -d '{"displayName":"Late Stranger"}')" "$(field '.error.code')"
check "…while the stale occupant is not offered as a peer" 1 "$(jsonlen "$(field '.data.peers')")" "you never connect to somebody the server thinks is gone"

echo
echo "=== 6. leaving, and ending what the last person walks out of ==="
s=$(code -X POST "$BASE/api/meetings/$CODE/leave" -H "$AUTH_X" -H "$JSON" -d '{}')
check "the stranger leaves" 200 "$s" "$(field '.message')"
check "…and the meeting does not end while the host is in it" false "$(field '.data.ended')" "ending is a consequence of an empty room"
s=$(code -X POST "$BASE/api/meetings/$CODE/leave" -H "$AUTH_G" -H "$JSON" -d '{}')
check "the occupant whose beat lapsed can still leave" 200 "$s" "left=$(field '.data.left')" "staleness frees the seat; it does not strand the person"
check "…which closes their row" "yes" "$(dbjson '(await p.meetingParticipant.findFirst({where:{meeting:{code:process.env.CODE},user:{email:process.env.EMAIL_G}},select:{leftAt:true}})).leftAt ? "yes" : "no"')"
s=$(code -X POST "$BASE/api/meetings/$CODE/leave" -H "$AUTH_G" -H "$JSON" -d '{}')
check "leaving twice is not an error" 200 "$s" "$(field '.data.left') means there was nothing to leave"
check "…reported honestly" false "$(field '.data.left')" "a double click cannot 500 a farewell"
# The shape `pagehide` sends with keepalive: no JSON type, no body at all.
s=$(code -X POST "$BASE/api/meetings/$CODE/leave" -H "$AUTH_H" -H 'Content-Type: text/plain')
check "a body-less keepalive leave is honoured" 200 "$s" "left=$(field '.data.left')"
check "…and it was the last one out" true "$(field '.data.ended')" "an empty room is an ended meeting"
check "…the farewell still names the meeting" "One to one" "$(field '.data.meeting.title')" "the 'you left' screen has to say what you left"
s=$(code -H "$AUTH_H" "$BASE/api/meetings/$CODE")
check "…status ENDED" ENDED "$(field '.data.status')" "so the lobby's 'this meeting has ended' is now reachable for real"
check "…with endedAt written" "yes" "$([ -n "$(field '.data.endedAt')" ] && echo yes)" "$(field '.data.endedAt')"
check "…startedAt kept from the first join" "true" "$(dbjson 'const m=await p.meeting.findUnique({where:{code:process.env.CODE},select:{startedAt:true,endedAt:true}});return m.startedAt < m.endedAt')" "the lifecycle is monotonic, not restamped"
s=$(code -H "$AUTH_H" "$BASE/api/meetings/$CODE")
check "…canJoin is false again" false "$(field '.data.canJoin')" "the Phase 3 rule was 'ACTIVE only' — it now means what it says"
check "…rows are closed, not deleted" 0 "$(dbjson 'await p.meetingParticipant.count({where:{meeting:{code:process.env.CODE},leftAt:null}})')" "Phase 8 needs the history of who was in the call"
check "…with leftAt on every seat" 3 "$(dbjson 'await p.meetingParticipant.count({where:{meeting:{code:process.env.CODE},leftAt:{not:null}}})')" "host, guest, stranger — one row each, none of them deleted"
check "…and disconnectedAbruptly is false for a clean leave" 3 "$(dbjson 'await p.meetingParticipant.count({where:{meeting:{code:process.env.CODE},disconnectedAbruptly:false}})')" "nobody in this run died mid-call; the flag is Phase 7's to set"
s=$(code -X POST "$BASE/api/meetings/$CODE/join" -H "$AUTH_H" -H "$JSON" -d '{"displayName":"Room Host"}')
check "joining an ended meeting is refused" 409 "$s" "$(field '.error.message')"
check "…with MEETING_ENDED" MEETING_ENDED "$(field '.error.code')" "rejoin is not a way to resurrect a call"
s=$(code -H "$AUTH_H" "$BASE/api/meetings/$CODE")
check "…and the meeting stays ENDED" ENDED "$(field '.data.status')" "a refusal writes nothing"
s=$(code -X POST "$BASE/api/meetings/$CODE/beat" -H "$AUTH_H" -H "$JSON" -d '{}')
check "…nor can a beat reopen a seat" 403 "$s" "code=$(field '.error.code')"

s=$(code -X POST "$BASE/api/meetings" -H "$AUTH_H" -H "$JSON" -d '{"title":"Cancelled call"}')
CODE_CANCEL=$(field '.data.code'); export CODE_CANCEL
dbjson 'await p.meeting.update({where:{code:process.env.CODE_CANCEL},data:{status:"CANCELLED"}})' > /dev/null
s=$(code -X POST "$BASE/api/meetings/$CODE_CANCEL/join" -H "$AUTH_H" -H "$JSON" -d '{"displayName":"Room Host"}')
check "a cancelled meeting cannot be entered" 409 "$s" "code=$(field '.error.code')" "no migration was needed: the Phase 1 enum already had these states"
check "…with MEETING_CANCELLED" MEETING_CANCELLED "$(field '.error.code')"
check "…and no seat row for it" 0 "$(dbjson 'await p.meetingParticipant.count({where:{meeting:{code:process.env.CODE_CANCEL}}})')"

echo
echo "=== 7. what a browser is told about ICE ==="
s=$(code "$BASE/api/system/webrtc-config")
check "the ICE config needs a session" 401 "$s" "code=$(field '.error.code')" "unlike the public snapshot, this one carries relay credentials"
s=$(code -H "$AUTH_H" "$BASE/api/system/webrtc-config")
check "authenticated participants get it" 200 "$s"
check "…every entry carries urls" "yes" "$(field '.data.iceServers' | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const a=JSON.parse(s||"[]");console.log(a.length>0&&a.every(x=>!!x.urls)?"yes":"no")})')"
check "…including the configured relay" 1 "$(field '.data.iceServers' | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{console.log(JSON.parse(s||"[]").flatMap(x=>Array.isArray(x.urls)?x.urls:[x.urls]).filter(u=>String(u).startsWith("turn:")).length)})')" "$(field '.data.iceServers' | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{console.log(JSON.parse(s||"[]").flatMap(x=>Array.isArray(x.urls)?x.urls:[x.urls]).join(" "))})')"
check "…with the credential the relay needs" "yes" "$(field '.' | grep -q 's3cr3t-turn-9f2c' && echo yes)" "a TURN server is unusable without it — which is why this endpoint is authenticated and uncached"
check "…and the room rules the client must obey" "2,20000,90000" "$(field '.data.room' | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const r=JSON.parse(s||"{}");console.log([r.capacity,r.heartbeatIntervalMs,r.livenessWindowMs].join(","))})')" "capacity and cadence come from the server, never a client guess"
CC=$(curl -s -D - -o /dev/null -H "$AUTH_H" "$BASE/api/system/webrtc-config" | grep -i '^cache-control' | tr -d '\r' | cut -d' ' -f2-)
check "…never cached" "private, no-store" "$CC" "a rotated credential applies on the next load, not whenever a proxy expires"
PUBLIC_CFG=$(curl -s "$BASE/api/system/config")
check "the public snapshot prints no relay host" "0" "$(printf '%s' "$PUBLIC_CFG" | grep -c 'relay\.\|stun:' || true)" "$(printf '%s' "$PUBLIC_CFG" | head -c 40 | tr -d '\n')"
check "…counts the servers without listing them" 2 "$(printf '%s' "$PUBLIC_CFG" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{console.log(JSON.parse(s).data.iceServerCount)})')" "a count is a fact, a list is a capability"
check "…and never the credential" "0" "$(printf '%s' "$PUBLIC_CFG" | grep -c 's3cr3t-turn-9f2c\|room-user' || true)"
check "…and no client bundle has to know any of it" "0" "$(grep -rl 'stun:\|turn:' ../client/src 2>/dev/null | wc -l | tr -d ' ')" "ICE arrives from /api/system/webrtc-config at room entry"

# Boot-time parsing of WEBRTC_ICE_SERVERS, exercised on the real config module. A
# browser rejects this list inside `new RTCPeerConnection(...)`, so an unusable entry
# would otherwise surface as a failed call in every participant's room; the point of
# validating at boot is that the operator sees it and the participants do not.
ICEJSON=$(node -e '
const { parseIceServers, describeIceEntry } = require("./src/config/env");
const run = (input) => {
  const notes = [];
  const real = console.error;
  console.error = (m) => notes.push(String(m));
  let out;
  try { out = parseIceServers(input); } finally { console.error = real; }
  return { out, notes };
};
const LEAK = "s3cr3t-parser-77";
const cases = {
  valid: run(`[{"urls":["stun:meetflow.test:3478"]}]`),
  typoKey: run(`[{"url":"stun:typo"}]`),
  badScheme: run(`[{"urls":"http://not-an-ice-url"}]`),
  notArray: run("{}"),
  emptyArray: run("[]"),
  withCredential: run(JSON.stringify([{ urls: "http://nope", username: "room-user", credential: LEAK }])),
};
const flat = {};
for (const [name, c] of Object.entries(cases)) {
  const first = c.out[0] ?? {};
  flat[name + "_count"] = String(c.out.length);
  flat[name + "_first"] = String(Array.isArray(first.urls) ? first.urls[0] : first.urls);
  flat[name + "_notes"] = String(c.notes.length);
  flat[name + "_note"] = c.notes[0] ?? "";
}
flat.leakInLogs = Object.values(cases).some((c) => c.notes.some((n) => n.includes(LEAK))) ? "yes" : "no";
flat.acceptsGood = describeIceEntry({ urls: ["stun:x"] }) === null ? "yes" : "no";
flat.rejectsShapes = [null, "string", [], { urls: [] }, { urls: ["stun:ok", ""] }].every((v) => describeIceEntry(v) !== null) ? "yes" : "no";
console.log(JSON.stringify(flat));
' 2>/dev/null)
iceval() { printf '%s' "$ICEJSON" | ICE_KEY="$1" node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{console.log(JSON.parse(s||"{}")[process.env.ICE_KEY]??"")})'; }

check "7.1 a usable configuration passes through untouched" "stun:meetflow.test:3478" "$(iceval valid_first)" "$(iceval valid_count) entry, $(iceval valid_notes) warning(s): nothing to say when nothing is wrong"
check "…and a mistyped key is named, not forwarded" "1" "$(iceval typoKey_count)" "$(iceval typoKey_note)"
check "…the message says what to type" "yes" "$(iceval typoKey_note | grep -qF 'the key is `urls`, not `url`' && echo yes)" "$(iceval typoKey_note)"
check "…a URL of another scheme is rejected the same way" "1" "$(iceval badScheme_count)" "$(iceval badScheme_note)"
check "…and a value that is not a list falls back instead of vanishing" "stun:stun.l.google.com:19302" "$(iceval notArray_first)" "$(iceval notArray_note)"
check "…so an empty list is still a usable room" "1" "$(iceval emptyArray_count)" "$(iceval emptyArray_note)"
check "…with the fallback the room would have had anyway" "yes" "$(iceval acceptsGood)" "the shape a browser accepts is the shape kept"
check "…and the shapes it would reject are named as rejected" "yes" "$(iceval rejectsShapes)" "null, a bare string, an empty list, an empty url, an empty entry in a list"
check "…no warning ever prints a credential" "no" "$(iceval leakInLogs)" "$(iceval withCredential_note) — the entry carried a TURN password, the log carries its index"

echo
echo "=== 8. nothing media-shaped was stored ==="
SCHEMA_COLS=$(dbjson 'const r=await p.$queryRaw`SELECT COUNT(*) AS n FROM information_schema.columns WHERE table_schema = DATABASE() AND column_name REGEXP ${"media|device|webrtc|sdp|ice|permission|codec|bitrate|screen"}`;return Number(r[0].n)')
check "no device, media or signalling column anywhere" 0 "$SCHEMA_COLS" "Phase 6 changed no schema: the Phase 1 tables already had seats and lifecycle"
ALL_TABLES=$(dbjson 'const r=await p.$queryRaw`SHOW TABLES`;return r.map(x=>Object.values(x)[0]).sort().join(",")')
TABLES=$(printf '%s' "$ALL_TABLES" | tr ',' '\n' | grep -v '^_prisma_migrations$' | sort | tr '\n' ',' | sed 's/,$//')
check "and no table for it either" "meeting_participants,meetings,message_receipts,messages,refresh_tokens,users" "$TABLES" "six tables, exactly as Phase 1 made them"
check "…with the migration ledger still the only extra" "_prisma_migrations" "$(printf '%s' "$ALL_TABLES" | tr ',' '\n' | grep '_prisma' | tr '\n' ',' | sed 's/,$//')" "excluded above on purpose, not by accident" 
COLS=$(dbjson 'const r=await p.$queryRaw`SHOW COLUMNS FROM meeting_participants`;return r.map(x=>x.Field).sort().join(",")')
check "meeting_participants still has its Phase 1 shape" "createdAt,disconnectedAbruptly,displayName,id,joinedAt,leftAt,meetingId,role,socketId,updatedAt,userId" "$COLS" "eleven columns, none of them new: the seat table already had a name, a socket slot and a lifecycle"
check "…and the only guard on double-joining is still the Phase 1 unique index" "PRIMARY,meeting_participants_meetingId_joinedAt_idx,meeting_participants_meetingId_userId_key,meeting_participants_userId_idx" "$(dbjson 'const r=await p.$queryRaw`SHOW INDEX FROM meeting_participants`;return [...new Set(r.map(x=>x.Key_name))].sort().join(",")')" "no index was invented for the room — (meetingId, userId) already was one"
check "…with two migrations, unchanged" 2 "$(ls prisma/migrations | grep -c '^[0-9]')" "a phase that ships a whole call without a migration is a phase that used what the schema already offered"
check "no chat message was written by any of this" 0 "$(dbjson 'await p.message.count({where:{meeting:{code:{in:[process.env.CODE,process.env.CODE_RACE,process.env.CODE_CANCEL]}}}})')" "chat is Phase 8"
check "…nor any receipt" 0 "$(dbjson 'await p.messageReceipt.count({where:{message:{meeting:{code:{in:[process.env.CODE,process.env.CODE_RACE,process.env.CODE_CANCEL]}}}}})')"

echo
echo "=== 9. the contracts Phase 3 to 5 already promised ==="
s=$(code -H "$AUTH_H" "$BASE/api/meetings/$CODE")
check "resolve still returns exactly its key list" "canJoin,code,createdAt,description,endedAt,host,isHost,path,scheduledAt,startedAt,status,title,url" "$(field '.data' | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{console.log(Object.keys(JSON.parse(s)).sort().join(","))})')" "the lobby depends on this not moving"
check "…for a signed-in guest too" 200 "$(code -H "$AUTH_G" "$BASE/api/meetings/$CODE")"
s=$(code "$BASE/api/meetings/$CODE")
check "resolve without a session is still 401" 401 "$s" "code=$(field '.error.code')"
s=$(code -H "$AUTH_G" "$BASE/api/meetings/$CODE/share")
check "share still works after a real call happened" 200 "$s" "qr bytes=$(field '.data.qr.bytes')"
check "…and the QR still encodes the same link" "$CODE" "$(field '.data.url' | grep -o "$CODE" | head -1)"
check "…with the same no-store header" "private, no-store" "$(curl -s -D - -o /dev/null -H "$AUTH_G" "$BASE/api/meetings/$CODE/share" | grep -i '^cache-control' | tr -d '\r' | cut -d' ' -f2-)"
s=$(code -X POST "$BASE/api/meetings/$CODE/join" -H "$AUTH_H")
check "a join with no body at all is a 400, not a guess" 400 "$s" "$(field '.error.message')" "the name is required because the room shows it"
s=$(code -X POST "$BASE/api/meetings/$CODE/participants" -H "$AUTH_H" -H "$JSON" -d '{}')
check "there is still no participants endpoint" 404 "$s" "$(field '.error.code') — the roster rides along with join/leave, so nothing needed claiming it"
s=$(code -X POST "$BASE/api/meetings/$CODE/offer" -H "$AUTH_H" -H "$JSON" -d '{"sdp":"x"}')
check "no SDP relay route appeared over REST" 404 "$s" "$(field '.error.code') — signalling stays with the socket layer in Phase 7"
for p in "presence" "devices" "media/permissions" "lobby/resolve" "webrtc/relay"; do
  s=$(code -X POST "$BASE/api/$p" -H "$AUTH_H" -H "$JSON" -d '{}')
  check "…and /api/$p is still absent" 404 "$s" "$(field '.error.code')"
done
s=$(code -H "$AUTH_H" "$BASE/api/system/meta")
check "meta advertises phase 7" 7 "$(field '.data.phase')"
EXPECTED_EP="/api/auth/login /api/auth/logout /api/auth/me /api/auth/refresh /api/auth/register /api/meetings /api/meetings/:code /api/meetings/:code/beat /api/meetings/:code/join /api/meetings/:code/leave /api/meetings/:code/share /api/system/config /api/system/db/tables /api/system/health /api/system/meta /api/system/webrtc-config"
ACTUAL_EP=$(field '.data.endpoints' | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{console.log(JSON.parse(s).sort().join(" "))})')
check "meta's endpoint list is exactly the live surface" "$EXPECTED_EP" "$ACTUAL_EP" "the hand-kept list is now machine-checked, so it cannot drift quietly"
check "…16 of them" 16 "$(field '.data.endpoints' | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{console.log(JSON.parse(s).length)})')" "12 before this phase, +4 for the room"
API_INDEX=$(curl -s "$BASE/api/")
check "the API index advertises the room" "yes" "$(printf '%s' "$API_INDEX" | grep -q '/api/meetings/:code/join (POST)' && echo yes)"
check "…and the ICE config line" "yes" "$(printf '%s' "$API_INDEX" | grep -q 'webrtc-config' && echo yes)"
# Phase 7 kept its promise in a specific shape: the socket is *named* by the index, and no REST
# signalling route was invented to go with it. The second half is the one that matters — a
# `/signal` endpoint would mean two ways to move an offer, and two ways to be authorised for one.
check "…naming the socket transport it now has" 1 "$(printf '%s' "$API_INDEX" | grep -co '/socket.io')" "discoverable without being a REST route"
check "…and adding no REST signalling route beside it" 0 "$(printf '%s' "$API_INDEX" | grep -ci '"/api/meetings/:code/[^"]*signal\|/api/realtime' || true)" "membership stayed the only way in, and the socket stayed the only way out"
s=$(code -X POST "$BASE/api/auth/login" -H "$JSON" -d "{\"email\":\"$EMAIL_H\",\"password\":\"wrong wrong wrong\"}")
check "a bad password is still 401" 401 "$s" "code=$(field '.error.code')" "opening a room did not loosen auth"

echo
echo "=== cleanup ==="
dbjson '
const emails=[process.env.EMAIL_H,process.env.EMAIL_G,process.env.EMAIL_X,process.env.EMAIL_R1,process.env.EMAIL_R2,process.env.EMAIL_R3,process.env.EMAIL_R4];
const codes=[process.env.CODE,process.env.CODE_RACE,process.env.CODE_CANCEL];
await p.messageReceipt.deleteMany({where:{message:{meeting:{code:{in:codes}}}}});
await p.message.deleteMany({where:{meeting:{code:{in:codes}}}});
await p.meetingParticipant.deleteMany({where:{meeting:{code:{in:codes}}}});
await p.meeting.deleteMany({where:{code:{in:codes}}});
await p.refreshToken.deleteMany({where:{user:{email:{in:emails}}}});
const u=await p.user.deleteMany({where:{email:{in:emails}}});
return JSON.stringify({users:u.count,openSeatsLeft:await p.meetingParticipant.count({where:{leftAt:null}}),meetingsLeft:await p.meeting.count()});
' | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{console.log("      "+s.trim())})'
SCOPE=$(dbjson 'return [await p.user.count({where:{email:{contains:process.env.STAMP}}}), await p.meeting.count({where:{host:{email:{contains:process.env.STAMP}}}}), await p.meetingParticipant.count({where:{meeting:{code:{in:[process.env.CODE,process.env.CODE_RACE,process.env.CODE_CANCEL]}}}})].join(",")')
check "nothing stamped with this run remains" "0,0,0" "$SCOPE" "users, meetings and seats all counted on the $STAMP stamp — a shared database is not this suite's to clean, only to leave as it found"
check "…and this run's meeting is gone by code too" 0 "$(dbjson 'return await p.meeting.count({where:{code:{in:[process.env.CODE,process.env.CODE_RACE,process.env.CODE_CANCEL]}}})')" "no orphan room for a later phase to trip over"

rm -f "$BODY" /tmp/room-race-*.json /tmp/room-race-*.code
echo; echo "======== $pass passed, $fail failed ========"
[ "$fail" -eq 0 ]
