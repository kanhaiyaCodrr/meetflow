# TURN Server Configuration Guide

## Overview

MeetFlow supports both STUN and TURN servers for WebRTC connectivity. STUN servers help peers discover their public IP addresses, while TURN servers relay media when direct peer-to-peer connections fail (e.g., due to NAT/firewall restrictions).

## Current Configuration

The application uses STUN servers by default (configured in `server/.env`):

```env
WEBRTC_ICE_SERVERS=[{"urls":["stun:stun.l.google.com:19302","stun:global.stun.twilio.com:3478"]}]
```

## Adding TURN Support

### Step 1: Choose a TURN Provider

Popular TURN providers include:
- **Twilio Network Traversal** - Commercial TURN service
- **coturn** - Open-source self-hosted TURN server
- **Xirsys** - Commercial TURN service
- **Metered TURN** - Commercial TURN service

### Step 2: Configure Environment Variables

Update `server/.env` to include your TURN server:

```env
WEBRTC_ICE_SERVERS=[{"urls":["stun:stun.l.google.com:19302","stun:global.stun.twilio.com:3478"]},{"urls":"turn:turn.example.com:3478","username":"your-username","credential":"your-credential"}]
```

Multiple TURN servers can be added for redundancy:

```env
WEBRTC_ICE_SERVERS=[
  {"urls":["stun:stun.l.google.com:19302","stun:global.stun.twilio.com:3478"]},
  {"urls":"turn:turn1.example.com:3478","username":"user1","credential":"pass1"},
  {"urls":"turn:turn2.example.com:3478","username":"user2","credential":"pass2"}
]
```

### Step 3: TURN Credential Management

**Important Security Notes:**
- Never hardcode TURN credentials in code
- Use environment variables only
- Rotate TURN credentials regularly
- Use long-lived credentials for production (TURN servers typically support time-limited credentials)

### Step 4: Testing TURN Configuration

1. Start the server with the new configuration
2. Join a meeting from two different networks
3. Check browser DevTools → Console for ICE connection state
4. Verify media flows even when direct P2P fails

## Self-Hosting coturn

If you prefer to self-host a TURN server:

### Installation (Ubuntu/Debian)

```bash
sudo apt-get update
sudo apt-get install coturn
```

### Configuration

Edit `/etc/turnserver.conf`:

```ini
listening-port=3478
fingerprint
lt-cred-mech
user=username:password
realm=yourdomain.com
```

### Start Service

```bash
sudo systemctl turnserver restart
sudo systemctl enable turnserver
```

### Configure MeetFlow

```env
WEBRTC_ICE_SERVERS=[{"urls":["stun:stun.l.google.com:19302","stun:global.stun.twilio.com:3478"]},{"urls":"turn:your-server-ip:3478","username":"username","credential":"password"}]
```

## ICE Connection States

The application monitors ICE connection states and provides user feedback:

- **new**: ICE gathering started
- **checking**: ICE candidates being tested
- **connected**: At least one candidate pair succeeded
- **completed**: ICE gathering finished
- **failed**: All candidate pairs failed (may need TURN)
- **disconnected**: ICE connection lost temporarily
- **closed**: ICE connection closed

## Troubleshooting

### Connection Fails Across Networks

1. Verify TURN server is accessible from both clients
2. Check firewall allows UDP/TCP on TURN port (default 3478)
3. Verify TURN credentials are correct
4. Check browser console for ICE errors

### TURN Server Not Responding

1. Test TURN server with `turnutils_uclient` (coturn)
2. Check TURN server logs
3. Verify network connectivity to TURN server
4. Ensure TURN server has sufficient resources

### Mixed STUN/TURN Behavior

The application automatically tries:
1. Direct peer-to-peer connection
2. STUN-assisted connection
3. TURN-relayed connection (if configured)

This ensures best performance while maintaining fallback options.

## Production Recommendations

1. **Use multiple TURN servers** for redundancy
2. **Monitor TURN server metrics** (connections, bandwidth)
3. **Set up TURN server monitoring/alerts**
4. **Use TLS for TURN** (turns://) if possible
5. **Implement credential rotation** mechanism
6. **Consider geographic distribution** of TURN servers

## Limitations

- TURN servers add latency (media is relayed)
- TURN servers consume bandwidth on the server
- Free TURN services may have limitations
- Self-hosted TURN requires server maintenance

## References

- [WebRTC ICE](https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/ICE)
- [coturn Documentation](https://github.com/coturn/coturn)
- [STUN/TURN Explained](https://webrtc.org/getting-started/turn-server)
