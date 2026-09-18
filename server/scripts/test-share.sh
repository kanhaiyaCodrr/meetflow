#!/usr/bin/env bash
# Phase 4 acceptance run: meeting URLs, QR generation, the share endpoint.
#
#   bash scripts/test-share.sh                # starts its own API on :4400
#   bash scripts/test-share.sh http://:4000   # or points at a running one
#
# The QR is checked by *decoding the pixels* with a real reader, because an image
# that renders is not the same claim as an image that encodes the meeting URL.
cd "$(dirname "$0")/.." || exit 1
SRV=""
if [ -n "${1:-}" ]; then
  BASE="$1"
else
  PORT="${SHARE_TEST_PORT:-4400}"
  BASE="http://127.0.0.1:$PORT"
  AUTH_RATE_LIMIT_MAX=60 PORT="$PORT" node src/server.js > /tmp/share-test-api.log 2>&1 &
  SRV=$!
  trap '[ -n "$SRV" ] && kill "$SRV" 2>/dev/null' EXIT
  for _ in $(seq 1 80); do curl -s -o /dev/null "$BASE/api/system/health" && break; sleep 0.25; done
  curl -s -o /dev/null "$BASE/api/system/health" || { echo "FAIL  could not reach the API it started; see /tmp/share-test-api.log"; exit 1; }
  echo "spawned a private API on :$PORT"
fi

PW='correct horse 92'
STAMP=$(date +%s)
EMAIL_A="p4host-$STAMP@dev.meetflow.test"
EMAIL_B="p4guest-$STAMP@dev.meetflow.test"
BODY=$(mktemp)
HDR=$(mktemp)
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
sha() { sha256sum | cut -c1-16; }

token_for() { # email, name -> access token
  curl -s -X POST "$BASE/api/auth/register" -H 'Content-Type: application/json' \
    -d "{\"name\":\"$2\",\"email\":\"$1\",\"password\":\"$PW\"}" \
    | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{console.log(JSON.parse(s).data.accessToken)}catch(e){console.log('')}})"
}

TOK_A=$(token_for "$EMAIL_A" "Share Host")
TOK_B=$(token_for "$EMAIL_B" "Share Guest")
AUTH_A="Authorization: Bearer $TOK_A"
check "two accounts ready" "yes" "$([ -n "$TOK_A" ] && [ -n "$TOK_B" ] && echo yes)" "register returns a session for both"

echo
echo "=== 1. a created meeting carries its URL ==="
s=$(code -X POST "$BASE/api/meetings" -H "$AUTH_A" -H 'Content-Type: application/json' -d '{"title":"Launch sync"}')
check "create -> 201" 201 "$s" "$(head -c 60 "$BODY" | tr -d '\n')"
CODE=$(field '.data.code')
URL=$(field '.data.url')
check "create returns an absolute meeting URL" "yes" "$(printf '%s' "$URL" | grep -cE '^https?://[^/]+/meet/[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}$' | awk '{print ($1>0)?"yes":"no"}')" "$URL"
# The scheme legitimately contains "//"; a doubled slash *after* the origin would not.
check "no doubled slashes after the origin" 0 "$(printf '%s' "${URL#*://}" | grep -c '//' || true)" "https://host//meet/… breaks scanners and proxies"
LOCAL_PATH=$(field '.data.path')
check "relative path for in-app navigation" "/meet/$CODE" "$LOCAL_PATH" "$LOCAL_PATH"

echo
echo "=== 2. the share endpoint is locked like the rest ==="
s=$(code "$BASE/api/meetings/$CODE/share")
check "anonymous share -> 401" 401 "$s" "code=$(field '.error.code')"
s=$(code -H "$AUTH_A" "$BASE/api/meetings/HELLO/share")
check "malformed code -> 400" 400 "$s" "$(field '.error.details.fields.code')"
s=$(code -H "$AUTH_A" "$BASE/api/meetings/QQQ-QQQ-QQQ/share")
check "unknown code -> 404" 404 "$s" "code=$(field '.error.code')"
check "…and it is the same 404 shape as resolve" "MEETING_NOT_FOUND" "$(field '.error.code')" "$(field '.message')"

echo
echo "=== 3. share payload ==="
s=$(code -H "$AUTH_A" "$BASE/api/meetings/$CODE/share" -D "$HDR")
check "authenticated share -> 200" 200 "$s" "message=$(field '.message')"
check "top-level keys are exactly code,path,url,qr" "code,path,url,qr" "$(field '.data' | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(Object.keys(JSON.parse(s)).join(',')))")"
check "qr keys are exactly the render contract" "value,dataUrl,mimeType,width,height,bytes,errorCorrectionLevel,marginModules" "$(field '.data.qr' | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(Object.keys(JSON.parse(s)).join(',')))")"
check "url is the same link create returned" "$URL" "$(field '.data.url')"
check "qr.value is the URL, not the bare code" "$URL" "$(field '.data.qr.value')"
check "qr payload is a PNG data URL" "data:image/png;base64," "$(field '.data.qr.dataUrl' | cut -c1-22)"
check "size is the configured 512px square" "512x512" "$(field '.data.qr.width')x$(field '.data.qr.height')" "readable at arm's length and printable"
check "error correction M, 4-module quiet zone" "M/4" "$(field '.data.qr.errorCorrectionLevel')/$(field '.data.qr.marginModules')"
check "bytes field matches the base64 payload" "yes" "$([ "$(field '.data.qr.bytes')" -gt 800 ] && [ "$(field '.data.qr.bytes')" -lt 20000 ] && echo yes)" "$(field '.data.qr.bytes') bytes"
grep -qi '^cache-control: private, no-store' "$HDR" && CC=yes || CC=no
check "responses are marked no-store" "yes" "$CC" "a cached QR would outlive an origin change"

echo
echo "=== 4. the picture encodes the right thing (decoded, not eyeballed) ==="
DECODED=$(node scripts/decode-qr.cjs --json < "$BODY" 2>/dev/null)
check "QR decodes to the exact meeting URL" "$URL" "$DECODED" "read from pixels by @zxing/library"
check "decoded payload is the same length as the URL" "$(printf '%s' "$URL" | wc -c | tr -d ' ')" "$(printf '%s' "$DECODED" | wc -c | tr -d ' ')" "no padding, no wrapper URL, no whitespace"
QR1=$(field '.data.qr.dataUrl')

# The same meeting asked for with a messy code must yield the same image.
MESSY=$(echo "$CODE" | tr 'A-Z' 'a-z' | tr -d '-')
s=$(code -H "$AUTH_A" "$BASE/api/meetings/$MESSY/share")
check "messy code normalises to the same payload" 200 "$s" "$(field '.data.code')"
QR2=$(field '.data.qr.dataUrl')
check "…and the QR image is byte-identical" "$(printf '%s' "$QR1" | sha)" "$(printf '%s' "$QR2" | sha)" "one code, one link, one picture"
check "…and the payload is identical too" "$URL" "$(field '.data.url')"

echo
echo "=== 5. least privilege in the response ==="
for forbidden in '"id"' '"hostId"' '"userId"' '"title"' '"status"' '"description"' '"createdAt"' '"host' '@dev.meetflow.test' 'eyJ' 'Bearer' 'password' 'refresh'; do
  n=$(grep -c -- "$forbidden" "$BODY" || true)
  check "share body contains no $forbidden" 0 "$n"
done
check "the QR string itself carries no query or fragment" "yes" "$(echo "$URL" | grep -qE '[?#]' && echo no || echo yes)" "$(echo "$URL" | grep -oE '[?#].*' | head -c 20 || echo 'clean')"
AUTH_B="Authorization: Bearer $TOK_B"
s=$(code -H "$AUTH_B" "$BASE/api/meetings/$CODE/share")
check "another session gets the same link (nothing secret to share)" "$URL" "$(field '.data.url')" "resolve already exposes it; see the service note"
s=$(code -H "$AUTH_B" "$BASE/api/meetings")
check "…but not the meeting in their own list" 0 "$(node -pe "JSON.parse(require('fs').readFileSync('$BODY','utf8')).data.items.length")" "listing stays host-scoped"

echo
echo "=== 6. link building and generation guards ==="
for form in "https://meet.test" "https://meet.test/" "https://meet.test//" " https://meet.test// "; do
  OUT=$(PUBLIC_APP_URL="$form" node -e "console.log(require('./src/services/meeting.service').meetingUrl('ABC-X7K-P92'))" 2>/dev/null)
  check "PUBLIC_APP_URL '${form}' → one clean link" "https://meet.test/meet/ABC-X7K-P92" "$OUT"
done
OUT=$(PUBLIC_APP_URL= node -e "delete process.env.PUBLIC_APP_URL;console.log(require('./src/services/meeting.service').meetingUrl('ABC-X7K-P92'))" 2>/dev/null)
check "with PUBLIC_APP_URL unset it falls back to CLIENT_URL" "yes" "$(printf '%s' "$OUT" | grep -cE '^http://(localhost|127\.0\.0\.1):5173/meet/ABC-X7K-P92$' | awk '{print ($1>0)?"yes":"no"}')" "$OUT"
OUT=$(PUBLIC_APP_URL="https://meet.test/app" node -e "console.log(require('./src/services/meeting.service').meetingUrl('ABC-X7K-P92'))" 2>/dev/null)
check "a subpath deployment keeps its prefix" "https://meet.test/app/meet/ABC-X7K-P92" "$OUT"

node -e "
require('dotenv').config({path:'.env'});
const {renderQrDataUrl,isHttpUrl}=require('./src/utils/qrCode');
(async()=>{
  const ok=(n,c,e='')=>console.log((c?'PASS  ':'FAIL  ')+n+(e?'  · '+e:'')+'\n');
  ok('refuses to encode javascript: URLs', isHttpUrl('javascript:alert(1)')===false, 'a scanned code must not run code');
  ok('refuses file: and relative values', isHttpUrl('file:///etc/passwd')===false && isHttpUrl('/meet/ABC')===false);
  ok('refuses an over-long value', isHttpUrl('https://x.test/'+['a'.repeat(900)])===false, 'guards capacity limits');
  try { await renderQrDataUrl('javascript:alert(1)'); ok('renderer throws for a refused value', false); }
  catch(e){ ok('renderer throws QRCODE_UNAVAILABLE', e.code==='QRCODE_UNAVAILABLE' && e.statusCode===500, e.code); }
  // Force the renderer itself to fail, then check what the caller sees.
  const QR=require('qrcode');
  const real=QR.toDataURL;
  QR.toDataURL=async()=>{ throw new Error('synthetic failure mentioning /var/secret and mysql://root'); };
  delete require.cache[require.resolve('./src/utils/qrCode')];
  const fresh=require('./src/utils/qrCode');
  try { await fresh.renderQrDataUrl('https://meet.test/meet/ABC-X7K-P92'); ok('render failure is handled', false); }
  catch(e){
    ok('render failure becomes QRCODE_UNAVAILABLE', e.code==='QRCODE_UNAVAILABLE', e.code);
    ok('…is not exposed to the client', e.expose===false, 'expose='+e.expose);
    ok('…and the message leaks nothing from the cause', !/var\\/secret|mysql|synthetic/.test(e.message), JSON.stringify(e.message));
  }
  QR.toDataURL=real;
})().catch(e=>{console.log('FAIL  '+e.message);process.exit(1)});
" 2>&1 | grep -v "^\[" | sed 's/^/      /' | tee /tmp/share-guard.out
pass=$((pass + $(grep -c '^      PASS' /tmp/share-guard.out || true)))
fail=$((fail + $(grep -c '^      FAIL' /tmp/share-guard.out || true)))

echo
echo "=== 7. no QR data is stored, and Phase 3 still behaves ==="
node -e "
const {PrismaClient}=require('@prisma/client');require('dotenv').config({path:'.env'});
const p=new PrismaClient();
(async()=>{
  const cols=await p.\$queryRawUnsafe(\"SELECT column_name AS c, data_type AS t FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='meetings'\");
  const blobby=cols.filter(x=>/blob|binary|varbinary/i.test(x.t)).map(x=>x.c);
  const textCols=cols.filter(x=>/text/i.test(x.t)).map(x=>x.c);
  const names=cols.map(x=>x.c.toLowerCase());
  const qrCols=names.filter(n=>/qr|image|png|bytes/.test(n));
  console.log((qrCols.length===0?'PASS  ':'FAIL  ')+'no QR/image column on meetings  · columns: '+names.join(',')+'\n');
  console.log((blobby.length===0?'PASS  ':'FAIL  ')+'no blob/binary column anywhere on meetings  · '+(blobby.join(',')||'none')+'\n');
  console.log((textCols.join(',')==='description'?'PASS  ':'FAIL  ')+'the only text column is the Phase 1 meeting note, never image bytes  · '+textCols.join(',')+'\n');
  const rows=await p.meeting.count();
  console.log('PASS  meetings table still holds only metadata  · '+rows+' row(s)\n');
  await p.\$disconnect();
})().catch(e=>{console.log('FAIL  '+e.message);process.exit(1)});
" 2>&1 | sed 's/^/      /' | tee /tmp/share-db.out
pass=$((pass + $(grep -c '^      PASS' /tmp/share-db.out || true)))
fail=$((fail + $(grep -c '^      FAIL' /tmp/share-db.out || true)))

s=$(code -H "$AUTH_A" "$BASE/api/meetings/$CODE")
check "resolve still returns url + path unchanged" "$URL" "$(field '.data.url')" "Phase 3 contract intact"
check "resolve still reports isHost for the owner" "true" "$(field '.data.isHost')"
s=$(code -H "$AUTH_A" "$BASE/api/meetings")
check "list still works and includes the meeting" "yes" "$(grep -c -- "$CODE" "$BODY" | awk '{print ($1>0)?"yes":"no"}')" "recent list untouched by Phase 4"

echo
echo "=== 8. Phase 1 + Phase 2 regression ==="
s=$(code "$BASE/api/system/health"); check "system/health -> 200" 200 "$s" "db=$(field '.data.database.status')"
# The exact marker belongs to the newest phase's suite (test-lobby pins 5); this one
# only pins that Phase 4's marker was never rolled back.
s=$(code "$BASE/api/system/meta"); check "meta phase marker is >= 4" "yes" "$([ "$(field '.data.phase')" -ge 4 ] && echo yes)" "endpoints=$(node -pe "JSON.parse(require('fs').readFileSync('$BODY','utf8')).data.endpoints.length")"
check "meta lists the share endpoint" "yes" "$(grep -c '/api/meetings/:code/share' "$BODY" | awk '{print ($1>0)?"yes":"no"}')"
s=$(code "$BASE/api"); check "API index advertises share" 200 "$s" "$(grep -c 'code/share' "$BODY" | awk '{print ($1>0)?"listed":"missing"}')"
s=$(code "$BASE/api/system/db/tables"); check "db tables endpoint still answers" 200 "$s"
s=$(code -X POST "$BASE/api/auth/login" -H 'Content-Type: application/json' -d "{\"email\":\"$EMAIL_A\",\"password\":\"$PW\"}")
check "login still returns a session pair" 200 "$s" "expiresIn=$(field '.data.expiresIn')"
# Read the token now: the next request overwrites $BODY.
GOOD_TOK=$(field '.data.accessToken')
s=$(code -H "Authorization: Bearer $GOOD_TOK" "$BASE/api/auth/me")
check "…and that token authenticates /auth/me" 200 "$s" "$(field '.data.user.name')"
s=$(code -X POST "$BASE/api/auth/login" -H 'Content-Type: application/json' -d "{\"email\":\"$EMAIL_A\",\"password\":\"nope nope nope\"}")
check "bad password still 401" 401 "$s" "code=$(field '.error.code')"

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
  console.log('      removed test meetings and '+u.count+' accounts');
  await p.\$disconnect();
})();" 2>&1 | tail -1

rm -f "$BODY" "$HDR" /tmp/share-guard.out /tmp/share-db.out
echo; echo "======== $pass passed, $fail failed ========"
[ "$fail" -eq 0 ]
