#!/usr/bin/env bash
# Phase 3 acceptance run: meeting creation, code uniqueness, listing, resolve.
#
#   bash scripts/test-meetings.sh                 # starts its own API on :4300
#   bash scripts/test-meetings.sh http://:4000    # or points at a running one
#
# Uniqueness is asserted twice on purpose: through the API (the retry loop must
# never hand out a duplicate) and through a raw Prisma insert (the database itself
# must refuse a duplicate code even if the API is bypassed entirely).
cd "$(dirname "$0")/.." || exit 1
SRV=""
if [ -n "${1:-}" ]; then
  BASE="$1"
else
  PORT="${MEETING_TEST_PORT:-4300}"
  BASE="http://127.0.0.1:$PORT"
  AUTH_RATE_LIMIT_MAX=60 PORT="$PORT" node src/server.js > /tmp/meeting-test-api.log 2>&1 &
  SRV=$!
  trap '[ -n "$SRV" ] && kill "$SRV" 2>/dev/null' EXIT
  for _ in $(seq 1 80); do curl -s -o /dev/null "$BASE/api/system/health" && break; sleep 0.25; done
  curl -s -o /dev/null "$BASE/api/system/health" || { echo "FAIL  could not reach the API it started; see /tmp/meeting-test-api.log"; exit 1; }
  echo "spawned a private API on :$PORT"
fi

PW='correct horse 92'
STAMP=$(date +%s)
EMAIL_A="p3host-$STAMP@dev.meetflow.test"
EMAIL_B="p3guest-$STAMP@dev.meetflow.test"
BODY=$(mktemp)
pass=0; fail=0

check() { # name, expected, actual, evidence
  if [ "$2" = "$3" ]; then printf 'PASS  %-52s %s\n' "$1" "$4"; pass=$((pass+1));
  else printf 'FAIL  %-52s expected %s got %s | %s\n' "$1" "$2" "$3" "$4"; fail=$((fail+1)); fi
}
code() { curl -s -o "$BODY" -w '%{http_code}' "$@"; }
field() { # dotted path, array brackets allowed: .data.items[0].code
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
" 2>/dev/null || true; }
details() { head -c "${2:-120}" "$BODY" | tr -d '\n'; }

token_for() { # email -> prints access token (registers; the API returns a session)
  curl -s -X POST "$BASE/api/auth/register" -H 'Content-Type: application/json' \
    -d "{\"name\":\"$2\",\"email\":\"$1\",\"password\":\"$PW\"}" \
    | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{console.log(JSON.parse(s).data.accessToken)}catch(e){console.log('')}})"
}

echo
echo "=== 1. authentication gates the meeting API ==="
s=$(code -X POST "$BASE/api/meetings" -H 'Content-Type: application/json' -d '{}')
check "anonymous POST /api/meetings -> 401" 401 "$s" "code=$(field '.error.code')"
s=$(code "$BASE/api/meetings")
check "anonymous GET /api/meetings -> 401" 401 "$s" "code=$(field '.error.code')"
s=$(code "$BASE/api/meetings/ABC-X7K-P92")
check "anonymous GET /api/meetings/:code -> 401" 401 "$s" "401 before any code lookup — no existence oracle"

TOK_A=$(token_for "$EMAIL_A" "Alpha Host")
TOK_B=$(token_for "$EMAIL_B" "Beta Guest")
[ -n "$TOK_A" ] && [ -n "$TOK_B" ] && printf 'PASS  %-52s %s\n' "two independent accounts created" "${TOK_A:0:10}… / ${TOK_B:0:10}…" && pass=$((pass+1))

AUTH_A="Authorization: Bearer $TOK_A"
AUTH_B="Authorization: Bearer $TOK_B"

echo
echo "=== 2. creation ==="
s=$(code -X POST "$BASE/api/meetings" -H "$AUTH_A" -H 'Content-Type: application/json' -d '{"title":"Sprint review"}')
check "authenticated create -> 201" 201 "$s" "$(details 70)"
CODE=$(field '.data.code')
URL=$(field '.data.url')
PATHV=$(field '.data.path')
check "response carries a code" "yes" "$([ -n "$CODE" ] && echo yes)" "$CODE"
check "code matches ABC-X7K-P92 shape" "1" "$(printf '%s' "$CODE" | grep -cE '^[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}$')" "len=$(printf '%s' "$CODE" | wc -c | tr -d ' ')"
check "path is /meet/<code>" "/meet/$CODE" "$PATHV" "$PATHV"
check "url is PUBLIC_APP_URL + path" "yes" "$([ "${URL%/meet/$CODE}" != "$URL" ] && echo yes)" "$URL"
check "no internal id exposed" "0" "$(grep -c '"id"' "$BODY")" "body keys: $(node -e "console.log(Object.keys(JSON.parse(require('fs').readFileSync('$BODY','utf8')).data).join(','))")"
check "no host email leaked in payload" "0" "$(grep -c '@dev.meetflow.test' "$BODY")" "host is a display name only"
STATUS=$(field '.data.status')
check "new meeting starts SCHEDULED" "SCHEDULED" "$STATUS" "nothing can go live in this phase"

echo
echo "=== 3. input validation ==="
s=$(code -X POST "$BASE/api/meetings" -H "$AUTH_A" -H 'Content-Type: application/json' -d '{"title":"x","hostId":"someone-else"}')
check "hostId in body -> 400 (strict schema)" 400 "$s" "$(field '.error.details.fields.body' | head -c 46)"
s=$(code -X POST "$BASE/api/meetings" -H "$AUTH_A" -H 'Content-Type: application/json' -d "{\"title\":\"$(node -e 'console.log("t".repeat(121))')\"}")
check "title over 120 chars -> 400" 400 "$s" "$(field '.error.details.fields.title')"
s=$(code -X POST "$BASE/api/meetings" -H "$AUTH_A" -H 'Content-Type: application/json' -d '{"scheduledAt":"2001-01-01T00:00:00Z"}')
check "past scheduledAt -> 400" 400 "$s" "$(field '.error.details.fields.scheduledAt')"
s=$(code -X POST "$BASE/api/meetings" -H "$AUTH_A" -H 'Content-Type: application/json' -d '{}')
check "empty body -> 201 with default title" 201 "$s" "title=$(field '.data.title')"
s=$(code -X POST "$BASE/api/meetings" -H "$AUTH_A" -H 'Content-Type: application/json' -d 'not json')
check "malformed JSON -> 400 INVALID_JSON" 400 "$s" "code=$(field '.error.code')"

echo
echo "=== 4. code uniqueness under repeated creation ==="
ALL=$(mktemp)
printf '%s\n' "$CODE" > "$ALL"
for i in $(seq 1 14); do
  curl -s -X POST "$BASE/api/meetings" -H "$AUTH_A" -H 'Content-Type: application/json' -d '{}' | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.code))" >> "$ALL"
done
TOTAL=$(wc -l < "$ALL" | tr -d ' ')
DISTINCT=$(sort -u "$ALL" | wc -l | tr -d ' ')
check "15 codes created, all distinct" "$TOTAL" "$DISTINCT" "$(head -3 "$ALL" | tr '\n' ' ')…"
BADCHARS=$(grep -cE '[IO01]' "$ALL" || true)
check "no ambiguous characters (I O 0 1) in any code" 0 "$BADCHARS" "alphabet is Crockford-style"
grep -vE '^[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}$' "$ALL" > /tmp/badcodes.txt
check "every code matches the canonical pattern" 0 "$(wc -l < /tmp/badcodes.txt | tr -d ' ')" "strict format, always"

echo
echo "=== 5. listing, ownership and isolation ==="
s=$(code -H "$AUTH_A" "$BASE/api/meetings?limit=50")
check "GET /api/meetings -> 200" 200 "$s" "meta=$(field '.meta')"
# Read the payload before the next request overwrites $BODY.
MINE=$(node -pe "JSON.parse(require('fs').readFileSync('$BODY','utf8')).data.items.length")
NEWEST=$(field '.data.items[0].code')
# +1: the empty-body probe in section 3 created a meeting that is not in $ALL.
check "host sees every meeting they created" "$((TOTAL + 1))" "$MINE" "$MINE returned ($TOTAL logged + 1 validation probe)"
check "list is newest-first" "$(tail -1 "$ALL")" "$NEWEST" "newest created code leads the page"
s=$(code -H "$AUTH_A" "$BASE/api/meetings?limit=100")
check "limit=100 rejected (max 50)" 400 "$s" "$(field '.error.details.fields.limit')"
s=$(code -H "$AUTH_B" "$BASE/api/meetings")
check "other user's list is empty" 0 "$(node -pe "JSON.parse(require('fs').readFileSync('$BODY','utf8')).data.items.length")" "cannot see Alpha's meetings"
s=$(code "$BASE/api/meetings?limit=999" -H "$AUTH_A")
check "limit above 50 -> 400" 400 "$s" "$(field '.error.details.fields.limit')"
s=$(code "$BASE/api/meetings?limit=abc" -H "$AUTH_A")
check "non-numeric limit -> 400" 400 "$s" "$(field '.error.details.fields.limit')"
s=$(code "$BASE/api/meetings?limit=2" -H "$AUTH_A")
check "limit honoured" 2 "$(node -pe "JSON.parse(require('fs').readFileSync('$BODY','utf8')).data.items.length")" "returned=$(field '.meta.returned')"
s=$(code "$BASE/api/meetings?extra=1" -H "$AUTH_A")
check "unknown query key -> 400" 400 "$s" "extra=$(field '.error.details.fields.extra' | head -c 40)"

echo
echo "=== 6. resolving a code (the join path) ==="
s=$(code "$BASE/api/meetings/$CODE" -H "$AUTH_B")
check "valid code resolves for a non-host" 200 "$s" "title=$(field '.data.title')"
check "non-host sees isHost=false" "false" "$(field '.data.isHost')" "and a host sees true below"
s=$(code "$BASE/api/meetings/$CODE" -H "$AUTH_A")
check "creator sees isHost=true" "true" "$(field '.data.isHost')" "$(details 40)"
check "resolve exposes no hostId/userId" "0" "$(grep -cE '"hostId"|"userId"' "$BODY")" "$(node -e "console.log(Object.keys(JSON.parse(require('fs').readFileSync('$BODY','utf8')).data).join(','))")"
s=$(code "$BASE/api/meetings/$(printf '%s' "$CODE" | tr 'A-Z' 'a-z' | tr -d '-')" -H "$AUTH_B")
check "messy input (lowercase, no dashes) resolves" 200 "$s" "$(field '.data.code')"
s=$(code "$BASE/api/meetings/ZZZ-ZZZ-ZZZ" -H "$AUTH_A")
check "well-formed but absent code -> 404 MEETING_NOT_FOUND" 404 "$s" "code=$(field '.error.code')"
s=$(code "$BASE/api/meetings/HELLO" -H "$AUTH_A")
check "malformed code -> 400, not 404" 400 "$s" "$(field '.error.details.fields.code')"
s=$(code "$BASE/api/meetings/AAA-AAA-AA0" -H "$AUTH_A")
check "code containing 0 rejected at validation" 400 "$s" "$(field '.error.details.fields.code')"

echo
echo "=== 7. database-level guarantees (Prisma + MySQL, no mocks) ==="
CODE_A="$CODE" node -e "
const {PrismaClient}=require('@prisma/client');require('dotenv').config({path:'.env'});
const p=new PrismaClient();
(async()=>{
  const ok=(name,cond,ev='')=>{console.log((cond?'PASS  ':'FAIL  ')+name+(ev?'  · '+ev:''));if(!cond)process.exitCode=1};

  const row=await p.meeting.findUnique({where:{code:process.env.CODE_A},include:{host:true}});
  ok('row exists with the code the API returned', Boolean(row), row? 'host='+row.host.email : 'missing');
  const me=await p.user.findUnique({where:{email:'$EMAIL_A'}});
  ok('hostId belongs to the authenticated creator', row?.hostId===me?.id, 'foreign-key check, not a payload claim');
  ok('status default is SCHEDULED', row?.status==='SCHEDULED', String(row?.status));
  ok('createdAt and updatedAt present', row?.createdAt instanceof Date && row?.updatedAt instanceof Date);

  const idx=await p.\$queryRawUnsafe(\"SELECT COUNT(*) AS c FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name='meetings' AND column_name='code' AND NON_UNIQUE=0\");
  ok('UNIQUE index on meetings.code exists in MySQL', Number(idx[0].c)>0, 'the API retry loop is defence in depth, not the guarantee');

  // Bypass the API entirely: the constraint must be what stops a duplicate.
  let rejected=false;
  try { await p.meeting.create({data:{code:process.env.CODE_A,title:'collide',hostId:me.id}}); }
  catch(e){ rejected=e.code==='P2002'; }
  ok('direct duplicate insert is refused by the database', rejected, rejected?'P2002':'accepted — uniqueness is not enforced!');

  const dupes=await p.\$queryRawUnsafe('SELECT code, COUNT(*) AS n FROM meetings GROUP BY code HAVING COUNT(*)>1');
  ok('no duplicate codes among the '+ (await p.meeting.count()) +' stored meetings', dupes.length===0, JSON.stringify(dupes).slice(0,60));
  await p.\$disconnect();
})().catch(e=>{console.log('FAIL  '+e.message);process.exit(1)});
" 2>&1 | sed 's/^/      /' | tee /tmp/meeting-db.out
DB_PASS=$(grep -c '^      PASS' /tmp/meeting-db.out || true)
DB_FAIL=$(grep -c '^      FAIL' /tmp/meeting-db.out || true)
pass=$((pass + DB_PASS)); fail=$((fail + DB_FAIL))

echo
echo "=== 8. phase 1 + 2 regression ==="
s=$(code "$BASE/api/system/health"); check "system/health -> 200" 200 "$s" "db=$(field '.data.database.status')"
s=$(code "$BASE/api/system/meta"); check "system/meta -> 200 (phase marker is asserted in test-share)" 200 "$s" "phase=$(field '.data.phase') endpoints=$(node -pe "JSON.parse(require('fs').readFileSync('$BODY','utf8')).data.endpoints.length")"
s=$(code "$BASE/api"); check "GET /api index -> 200" 200 "$s" "meetings=$(field '.data.meetings[0]')"
s=$(code -X POST "$BASE/api/auth/login" -H 'Content-Type: application/json' -d "{\"email\":\"$EMAIL_A\",\"password\":\"wrong on purpose\"}")
check "phase 2: bad password still 401" 401 "$s" "code=$(field '.error.code')"
s=$(code -H "$AUTH_A" "$BASE/api/auth/me"); check "phase 2: /auth/me still 200" 200 "$s" "$(field '.data.user.name')"

echo
echo "=== cleanup ==="
node -e "
const {PrismaClient}=require('@prisma/client');require('dotenv').config({path:'.env'});
const p=new PrismaClient();
(async()=>{
  const emails=['$EMAIL_A','$EMAIL_B'];
  await p.meeting.deleteMany({where:{host:{email:{in:emails}}}});
  const u=await p.user.deleteMany({where:{email:{in:emails}}});
  console.log('      removed test meetings and '+u.count+' accounts');
  await p.\$disconnect();
})();" 2>&1 | tail -1

rm -f "$BODY" "$ALL"
echo; echo "======== $pass passed, $fail failed ========"
[ "$fail" -eq 0 ]
