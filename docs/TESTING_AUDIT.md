# MeetFlow Testing Audit

This document provides a comprehensive testing guide for all MeetFlow features. Tests should be performed in order, and results should be documented.

## Test Environment Setup

### Prerequisites

- Node.js 20 or higher
- MySQL 8 or Docker
- Two browser windows (for multi-user testing)
- Network access (for WebRTC testing)

### Start Services

```bash
# Terminal 1: Start MySQL (if using Docker)
docker compose up -d db

# Terminal 2: Start Backend
cd server
npm install
cp .env.example .env
# Edit .env with your settings
npm run dev

# Terminal 3: Start Frontend
cd client
npm install
npm run dev
```

### Verify Services

```bash
# Backend health
curl http://localhost:4000/health
# Expected: {"status":"ok"}

# Database health
curl http://localhost:4000/health/detailed
# Expected: {"status":"ok","database":"connected","timestamp":"..."}

# Frontend
# Open http://localhost:5173 in browser
# Expected: Landing page loads
```

---

## TEST 1: Authentication

### 1.1 User Registration

**Command:** Manual UI test

**Steps:**
1. Navigate to `http://localhost:5173`
2. Click "Create account"
3. Enter email: `test1@example.com`
4. Enter password: `Test123456!`
5. Enter name: `Test User 1`
6. Submit form

**Expected Result:**
- Success message displayed
- Redirected to dashboard
- User is logged in

**Actual Result:** _________________

**Status:** PASS / FAIL

---

### 1.2 User Login

**Command:** Manual UI test

**Steps:**
1. Logout if logged in
2. Click "Sign in"
3. Enter email: `test1@example.com`
4. Enter password: `Test123456!`
5. Submit form

**Expected Result:**
- Redirected to dashboard
- User name displayed in header
- Recent meetings section visible

**Actual Result:** _________________

**Status:** PASS / FAIL

---

### 1.3 Token Refresh

**Command:** Manual UI test

**Steps:**
1. Log in as user
2. Wait 15 minutes (or modify JWT_EXPIRES_IN to 1m for testing)
3. Refresh the page
4. Navigate to a protected route

**Expected Result:**
- Session remains active
- No login prompt
- Token refreshed automatically

**Actual Result:** _________________

**Status:** PASS / FAIL

---

## TEST 2: Meeting Creation

### 2.1 Create Meeting

**Command:** Manual UI test

**Steps:**
1. Navigate to dashboard
2. Click "New Meeting"
3. Enter title: `Test Meeting`
4. Enter description: `Testing meeting creation`
5. Click "Create"

**Expected Result:**
- Meeting created successfully
- Redirected to meeting lobby
- Meeting code displayed
- QR code visible

**Actual Result:** _________________

**Status:** PASS / FAIL

---

### 2.2 Meeting Code Generation

**Command:** Manual UI test

**Steps:**
1. On meeting lobby page
2. Verify meeting code format (XXX-XXX-XXX)
3. Verify QR code is scannable

**Expected Result:**
- Code format: 3 groups of 3 characters separated by hyphens
- QR code renders without errors
- QR code contains valid URL

**Actual Result:** _________________

**Status:** PASS / FAIL

---

### 2.3 Meeting List

**Command:** Manual UI test

**Steps:**
1. Navigate to dashboard
2. Check "Recent meetings" section

**Expected Result:**
- Created meeting appears in list
- Meeting title displayed
- Meeting code displayed
- Meeting status shown

**Actual Result:** _________________

**Status:** PASS / FAIL

---

## TEST 3: Meeting Join

### 3.1 Join via Code

**Command:** Manual UI test

**Steps:**
1. Open second browser window (incognito)
2. Create second user: `test2@example.com`
3. Navigate to dashboard
4. Click "Join with a code"
5. Enter meeting code from Test 2.1
6. Enter display name: `Test User 2`
7. Click "Join"

**Expected Result:**
- Device check page loads
- Camera/microphone permission requested
- Display name accepted

**Actual Result:** _________________

**Status:** PASS / FAIL

---

### 3.2 Device Check

**Command:** Manual UI test

**Steps:**
1. On device check page
2. Allow camera and microphone access
3. Verify video preview shows
4. Verify microphone level indicator works
5. Toggle camera on/off
6. Toggle microphone on/off
7. Click "Join meeting"

**Expected Result:**
- Video preview displays user
- Microphone level reacts to sound
- Toggles work correctly
- Proceeds to meeting room

**Actual Result:** _________________

**Status:** PASS / FAIL

---

## TEST 4: Video Calling (WebRTC)

### 4.1 P2P Connection

**Command:** Manual UI test

**Steps:**
1. Both users join the same meeting
2. Wait for connection to establish
3. Check video tiles
4. Check audio

**Expected Result:**
- Both users see each other's video
- Audio flows both ways
- Connection status shows "Connected"
- No error messages

**Actual Result:** _________________

**Status:** PASS / FAIL

---

### 4.2 ICE Connection States

**Command:** Browser DevTools

**Steps:**
1. Open DevTools in both browsers
2. Go to Console
3. Look for ICE connection state logs
4. Check connection state transitions

**Expected Result:**
- States: new → checking → connected
- No "failed" state
- RTT (round-trip time) < 500ms

**Actual Result:** _________________

**Status:** PASS / FAIL

---

### 4.3 Media Controls

**Command:** Manual UI test

**Steps:**
1. User 1 toggles camera off
2. User 2 sees video stop
3. User 1 toggles microphone off
4. User 2 sees muted indicator
5. User 1 toggles both back on

**Expected Result:**
- Video stops/starts immediately
- Audio stops/starts immediately
- UI updates reflect state
- No delay in state propagation

**Actual Result:** _________________

**Status:** PASS / FAIL

---

### 4.4 Reconnection

**Command:** Manual UI test

**Steps:**
1. User 1 disconnects network (or close laptop briefly)
2. Wait 10 seconds
3. Reconnect network
4. Check if video/audio restores

**Expected Result:**
- Connection shows "Reconnecting"
- Video/audio restores automatically
- No need to rejoin meeting
- Session remains active

**Actual Result:** _________________

**Status:** PASS / FAIL

---

## TEST 5: Persistent Chat

### 5.1 Send Chat Message

**Command:** Manual UI test

**Steps:**
1. User 1 opens chat panel
2. Types: "Hello from User 1"
3. Clicks send

**Expected Result:**
- Message appears in User 1's chat
- Message shows sender name
- Message shows timestamp
- No errors

**Actual Result:** _________________

**Status:** PASS / FAIL

---

### 5.2 Real-time Chat Relay

**Command:** Manual UI test

**Steps:**
1. User 2 opens chat panel
2. User 1 sends: "Hello User 2"
3. User 2 should see message immediately

**Expected Result:**
- Message appears in User 2's chat instantly
- Sender name correct
- Timestamp correct
- Unread count increments

**Actual Result:** _________________

**Status:** PASS / FAIL

---

### 5.3 Chat Persistence

**Command:** Manual UI test + Database check

**Steps:**
1. User 1 sends: "Persistent test message"
2. User 1 leaves meeting
3. User 1 rejoins meeting
4. User 1 opens chat panel

**Expected Result:**
- Previous message still visible
- Message loaded from database
- Timestamp preserved
- Sender name preserved

**Database Verification:**
```sql
SELECT id, senderName, body, sentAt FROM Message ORDER BY sentAt DESC LIMIT 10;
```

**Expected Result:** Message exists in database

**Actual Result:** _________________

**Status:** PASS / FAIL

---

### 5.4 Chat History Loading

**Command:** Manual UI test

**Steps:**
1. Send 10 messages from different users
2. New user joins meeting
3. New user opens chat panel

**Expected Result:**
- Loading indicator shows briefly
- All previous messages load
- Messages in chronological order
- No duplicates

**Actual Result:** _________________

**Status:** PASS / FAIL

---

### 5.5 Chat Error Handling

**Command:** Manual UI test

**Steps:**
1. Stop backend server
2. User tries to send chat message
3. Restart backend
4. Reload page

**Expected Result:**
- Error message displayed
- "Reload to retry" button shown
- Reload restores chat functionality
- No data loss

**Actual Result:** _________________

**Status:** PASS / FAIL

---

## TEST 6: Meeting Recording

### 6.1 Start Recording

**Command:** Manual UI test

**Steps:**
1. User 1 clicks recording button
2. Verify recording indicator appears
3. Verify timer starts

**Expected Result:**
- Recording status: "recording"
- Red "REC" indicator visible
- Timer increments every second
- Other users see recording status

**Actual Result:** _________________

**Status:** PASS / FAIL

---

### 6.2 Stop Recording

**Command:** Manual UI test

**Steps:**
1. Recording in progress
2. User 1 clicks stop recording
3. Wait for download

**Expected Result:**
- Recording stops
- File downloads automatically
- Filename format: `meetflow-{code}-{timestamp}.webm`
- Recording status: "idle"

**Actual Result:** _________________

**Status:** PASS / FAIL

---

### 6.3 Recording Playback

**Command:** Manual test

**Steps:**
1. Open downloaded recording file
2. Play in video player

**Expected Result:**
- File plays correctly
- Video and audio present
- Duration matches recording time
- No corruption

**Actual Result:** _________________

**Status:** PASS / FAIL

---

### 6.4 Recording Error Handling

**Command:** Manual UI test

**Steps:**
1. User without camera tries to record
2. Check error message

**Expected Result:**
- Error message displayed
- Recording doesn't start
- Clear error explanation

**Actual Result:** _________________

**Status:** PASS / FAIL

---

### 6.5 Multiple Recording Prevention

**Command:** Manual UI test

**Steps:**
1. User 1 starts recording
2. User 1 tries to start another recording

**Expected Result:**
- Second attempt blocked
- Error: "A recording is already in progress"
- Only one recording at a time

**Actual Result:** _________________

**Status:** PASS / FAIL

---

## TEST 7: Host Controls

### 7.1 Lock Meeting

**Command:** Manual UI test

**Steps:**
1. Host (meeting creator) opens settings
2. Toggles "Lock meeting"
3. New user tries to join

**Expected Result:**
- Meeting locked indicator shows
- New join attempt fails
- Error: "The host has locked this meeting"

**Actual Result:** _________________

**Status:** PASS / FAIL

---

### 7.2 Unlock Meeting

**Command:** Manual UI test

**Steps:**
1. Host unlocks meeting
2. New user tries to join

**Expected Result:**
- Lock indicator removed
- New user can join
- No errors

**Actual Result:** _________________

**Status:** PASS / FAIL

---

### 7.3 Remove Participant

**Command:** Manual UI test

**Steps:**
1. Host opens participants panel
2. Host clicks "Remove" on User 2
3. User 2 is removed

**Expected Result:**
- User 2 removed from meeting
- User 2 sees removal message
- User 2 cannot rejoin unless unlocked
- Host sees updated roster

**Actual Result:** _________________

**Status:** PASS / FAIL

---

### 7.4 End Meeting

**Command:** Manual UI test

**Steps:**
1. Host clicks "End meeting for all"
2. All participants are removed

**Expected Result:**
- All users removed
- Meeting status: "ENDED"
- No one can rejoin
- Meeting marked as ended in database

**Actual Result:** _________________

**Status:** PASS / FAIL

---

## TEST 8: TURN Server (Optional)

### 8.1 TURN Configuration

**Command:** Environment check

**Steps:**
1. Check `server/.env`
2. Verify WEBRTC_ICE_SERVERS includes TURN

**Expected Result:**
- TURN server configured
- Format: `{"urls":"turn:...","username":"...","credential":"..."}`

**Actual Result:** _________________

**Status:** PASS / FAIL / N/A

---

### 8.2 TURN Connection

**Command:** Browser DevTools

**Steps:**
1. Join meeting from different networks
2. Check DevTools Console
3. Look for TURN candidate logs

**Expected Result:**
- TURN candidates appear
- Connection succeeds via TURN
- No ICE failures

**Actual Result:** _________________

**Status:** PASS / FAIL / N/A

---

## TEST 9: Health Endpoints

### 9.1 Basic Health Check

**Command:** `curl http://localhost:4000/health`

**Expected Result:**
```json
{"status":"ok"}
```

**Actual Result:** _________________

**Status:** PASS / FAIL

---

### 9.2 Detailed Health Check

**Command:** `curl http://localhost:4000/health/detailed`

**Expected Result:**
```json
{
  "status":"ok",
  "database":"connected",
  "timestamp":"..."
}
```

**Actual Result:** _________________

**Status:** PASS / FAIL

---

### 9.3 Database Health Failure

**Command:** Manual test

**Steps:**
1. Stop MySQL
2. Call detailed health endpoint
3. Restart MySQL

**Expected Result:**
```json
{
  "status":"degraded",
  "database":"disconnected",
  "timestamp":"..."
}
```

**Actual Result:** _________________

**Status:** PASS / FAIL

---

## TEST 10: Security

### 10.1 CORS Validation

**Command:** `curl -H "Origin: http://evil.com" http://localhost:4000/api/meetings`

**Expected Result:**
- 403 Forbidden or CORS error
- Request rejected

**Actual Result:** _________________

**Status:** PASS / FAIL

---

### 10.2 Authentication Required

**Command:** `curl http://localhost:4000/api/meetings`

**Expected Result:**
- 401 Unauthorized
- Error message about missing token

**Actual Result:** _________________

**Status:** PASS / FAIL

---

### 10.3 SQL Injection Protection

**Command:** Manual test

**Steps:**
1. Try to create meeting with title: `'; DROP TABLE users; --`
2. Verify database integrity

**Expected Result:**
- Request rejected or sanitized
- Database tables intact
- No SQL errors

**Actual Result:** _________________

**Status:** PASS / FAIL

---

## TEST 11: Performance

### 11.1 Page Load Time

**Command:** Browser DevTools Network tab

**Steps:**
1. Clear cache
2. Load dashboard
3. Measure load time

**Expected Result:**
- Initial load < 3 seconds
- Subsequent loads < 1 second
- No blocking resources

**Actual Result:** _________________

**Status:** PASS / FAIL

---

### 11.2 Chat Message Latency

**Command:** Manual test

**Steps:**
1. Send chat message
2. Measure time until other user sees it

**Expected Result:**
- Latency < 500ms
- Message appears instantly

**Actual Result:** _________________

**Status:** PASS / FAIL

---

### 11.3 Video Quality

**Command:** Manual observation

**Steps:**
1. Join meeting with video
2. Observe video quality
3. Check for lag/stutter

**Expected Result:**
- Smooth video (30fps)
- Clear audio
- Minimal lag (< 200ms)
- No stuttering

**Actual Result:** _________________

**Status:** PASS / FAIL

---

## TEST 12: Mobile Responsiveness

### 12.1 Mobile Layout

**Command:** Browser DevTools (Device Mode)

**Steps:**
1. Open DevTools
2. Enable device mode (iPhone 12)
3. Navigate through app

**Expected Result:**
- Layout adapts to mobile
- All controls accessible
- No horizontal scrolling
- Touch targets adequate size

**Actual Result:** _________________

**Status:** PASS / FAIL

---

### 12.2 Mobile Video Call

**Command:** Mobile device test

**Steps:**
1. Open app on mobile device
2. Join meeting
3. Test video/audio

**Expected Result:**
- Video works on mobile
- Audio works on mobile
- Controls usable on touch
- Performance acceptable

**Actual Result:** _________________

**Status:** PASS / FAIL / N/A

---

## Test Summary

| Test Category | Total Tests | Passed | Failed | N/A |
|---------------|-------------|--------|--------|-----|
| Authentication | 3 | ___ | ___ | ___ |
| Meeting Creation | 3 | ___ | ___ | ___ |
| Meeting Join | 2 | ___ | ___ | ___ |
| Video Calling | 4 | ___ | ___ | ___ |
| Persistent Chat | 5 | ___ | ___ | ___ |
| Recording | 5 | ___ | ___ | ___ |
| Host Controls | 4 | ___ | ___ | ___ |
| TURN Server | 2 | ___ | ___ | ___ |
| Health Endpoints | 3 | ___ | ___ | ___ |
| Security | 3 | ___ | ___ | ___ |
| Performance | 3 | ___ | ___ | ___ |
| Mobile | 2 | ___ | ___ | ___ |
| **TOTAL** | **39** | **___** | **___** | **___** |

---

## Critical Issues Found

List any critical issues that must be fixed before production:

1. _______________________________
2. _______________________________
3. _______________________________

---

## Recommendations

List any recommendations for improvement:

1. _______________________________
2. _______________________________
3. _______________________________

---

## Tester Notes

Additional observations or notes:

_______________________________________________________________
_______________________________________________________________
_______________________________________________________________

---

**Test Date:** _________________
**Tester Name:** _________________
**Environment:** Development / Staging / Production
**Browser/Version:** _________________
