# Accelerometer Mobile Race Game

**Motion Race** — turn your smartphone into a race controller and compete with friends or bots.

[Play online (after Pages is enabled)](https://lgg.github.io/accelerometer-mobile-race-game/)

## Play

- **Host a game:** open on a big screen, choose the finish score and time limit, share a QR code or room link with up to four players, then start the round.
- **Join a game:** scan the QR code or paste the room code or invitation link on your phone. On phones, motion starts automatically if sensor data is available; grant access using the highlighted button only if prompted. Desktop players can use Boost or Space. Hold your device securely; gentle controlled movements are sufficient.
- **Solo demo:** race against one to three bots using motion on phones or Boost/Space on desktop. No external service required.
- Dark theme by default; switch to light anytime. Theme is stored locally.

## Deploy to GitHub Pages

In [Settings → Pages](https://github.com/lgg/accelerometer-mobile-race-game/settings/pages), choose **Deploy from a branch**, **master**, **/ (root)**, then Save. No build, Node server, database, or custom CI workflow needed. Enable HTTPS.

All local paths are relative to the project root. `.nojekyll` prevents Jekyll processing.

## Develop

```sh
python3 -m http.server 8000
# Open http://localhost:8000/
npm run check
npm test
```

Localhost is a secure context on the same device. For testing on a separate phone, use HTTPS (e.g. GitHub Pages); an ordinary HTTP LAN address may block motion sensors. Node 20+ is used only for tests.

## Architecture

- Vanilla HTML, CSS and JavaScript ES modules.
- Host-authoritative game engine; per-player rate limit, round validation, bounded motion-weighted score increments, a three-second countdown, timeout, winner/tie detection, reconnect and rematches. Both peers monitor connection liveness; stale controllers are removed or marked offline.
- PeerJS 1.5.5 with PeerServer Cloud for signaling; QR generation via qrcode-generator 1.4.4. Both are loaded on demand from jsDelivr with pinned versions. Solo does not load either.
- Host assigns identity per connection; random invitation ID and reconnect token. The invitation is a capability: anyone with the link may join an open lobby. This is a casual party game, not a cheat-proof competition.
- WebRTC transports game messages. No custom backend. Signaling and STUN/TURN availability are external dependencies; some networks may require a TURN relay. A host must stay open in the foreground. Public cloud availability is not guaranteed. A host disconnect is not migrated to another player. Browser suspension or a long network interruption can end a round; reconnect is best effort.
- Sensors use native DeviceMotion, permission requests, gravity fallback, smoothed continuous acceleration intensity. Screen Wake Lock is best effort. Sensor values are processed locally; only bounded movement score events are transmitted.
- iOS: WebKit supports native haptic feedback on direct interaction with an HTML switch since Safari 18. Programmatic switch-click workarounds were reportedly patched in iOS 26.5. The Feedback and Sound switches are actual native switch controls; no fake or guaranteed programmatic vibration on iOS. Android uses navigator.vibrate where available; audio and visual cues supplement start and finish. Audio requires user activation.
- No analytics or accounts. CDN/signaling providers necessarily see connection metadata.

## Browser verification

Target: current Chrome/Edge, Firefox and Safari on desktop; Chrome on Android and Safari on iOS. See [manual test matrix](TESTING.md). Real-device motion, haptics, and multi-network connections still require validation.

References: [PeerServer Cloud](https://peerjs.com/server/cloud), [DeviceMotion permission](https://developer.mozilla.org/en-US/docs/Web/API/DeviceMotionEvent/requestPermission_static), [WebKit Safari 18](https://webkit.org/blog/15865/webkit-features-in-safari-18-0/), [iOS 26.5 haptics issue](https://github.com/flarum/framework/issues/4694).

MIT licensed. All artwork in this repository is original CSS/SVG; no old project assets are required.

## Connection troubleshooting

Room creation confirms only the signaling connection. The WebRTC channel is negotiated separately. Version 1.0.2 waits up to 45 seconds for ICE/DTLS and another 10 seconds for registration, exposes connection diagnostics on both screens, and stops after three consecutive failed attempts.

- First try Automatic on both devices on the same Wi-Fi, with VPN/proxy disabled if practical. Keep the host tab open.
- If that fails, try Direct on both devices (omits PeerJS TURN servers, retains Google and Cloudflare STUN). Create a fresh room.
- For restrictive networks, configure a TURN server with valid credentials on both devices. Relay-only requires a custom TURN entry. No credentials are committed or saved to browser storage. TURN over TLS/TCP 443 may help networks blocking UDP.
- Expand Connection diagnostics on both devices: the status contains ICE/signaling states, data channel state, candidate types and error codes, not IP addresses. A room with no incoming offer indicates signaling trouble; a channel stuck in checking with no relay candidate indicates possible NAT/firewall/relay failure.
- Public PeerJS signaling and TURN availability are not guaranteed. No additional backend is required for normal operation, but reliable connectivity across every network cannot be guaranteed without working TURN.

### Experimental compatibility rooms

When WebRTC is blocked, select **Compatibility room (recommended for demo)** on the host setup screen and create a new room. Scan the new QR code; the `mr-r-` invitation automatically selects the alternative transport. This is for testing the demo with a public EMQX MQTT test broker over secure WebSockets (port 8084), not production use. MQTT.js is loaded on demand, pinned to 5.15.1. All game payloads are AES-GCM encrypted with a key derived from the high-entropy invitation; the room topic uses a separate hash. The broker still sees metadata and can interrupt or replay traffic; invited participants share the room secret and are trusted for casual play. Never share sensitive information. Availability, latency and network access are not guaranteed. Normal WebRTC and solo modes remain available without this service.

## v1.0.4

Compatibility rooms are selected by default after real-device WebRTC failures; uncheck the option to try WebRTC. The public broker is still experimental. Control messages use MQTT QoS 1; open and registration retry until accepted, and snapshots include the player's assigned ID. State updates are throttled to reduce traffic. Mobile devices have motion-only gameplay: the intensity meter is instantaneous movement feedback, not a charge bar; sustained motion scores repeatedly without returning to rest. Stronger movement earns up to four points per interval, with a safe cap. Keep a firm grip and avoid violent movements. Desktop Boost/Space remains available. Create new rooms with all devices on the same version.

## v1.0.6 network lifecycle

Registration is confirmed in both directions before the host marks a player online. Unconfirmed connections cannot score or start a race. A lost connection reserves the player's identity for 60 seconds; the host clock keeps running during a temporary outage. A fresh MQTT client is created after broker failure so stale queued controls cannot leak into a new connection. Retry budgets reset only after stable connectivity. The demo still relies on an external public broker or working WebRTC ICE/TURN; live network availability is not guaranteed.
 Protocol version 2 rejects outdated clients and superseded connection attempts.

Explicit Leave releases the slot immediately when the leave control is delivered; accidental disconnects use the 60-second grace period. A host closing the room notifies controllers. Relay shutdown flushes pending control messages for up to 1.5 seconds; page closure or a total network failure may prevent delivery.

## v1.0.7

Transient initial signaling/broker failures retry within a bounded 65-second startup window. Returning to the foreground or recovering network connectivity requires a fresh host state before movement is enabled. Host snapshots carry a monotonically increasing revision (protocol v3). Relay message types have independent duplicate/reordering guards so late reliable controls are not discarded by newer volatile messages. MQTT outgoing queues and pending QoS 1 messages are bounded. All devices must use v1.0.7 or later with protocol v3 in a new room.

Foreground resynchronization uses a fresh random challenge echoed by the host. A queued snapshot alone cannot re-enable movement after resuming.

## v1.0.8

Explicit offline events stop channel retry budgets until the browser comes online, then establish a fresh channel. Registration heartbeats include the assigned player ID (protocol v4). Unconfirmed new lobby reservations are removed when the channel closes. The relay watchdog measures the age of the oldest unacknowledged reliable packet, and encryption/decryption queues are isolated by broker connection generation. Use fresh rooms and the same version on every device.

The reliable acknowledgement watchdog uses a monotonic clock. A later successful acknowledgement cannot extend the oldest outstanding packet's deadline.

## v1.0.9

WebRTC signaling now has a PeerJS lifecycle adapter: no new data connection before the signaling open event, a bounded signaling attempt, recreation of a destroyed peer after transient startup failure, and preservation of established channels when PeerJS disconnects from signaling. Retired relay channels explicitly reject late open retries, and synchronous connection failures cannot leak retry intervals. Wire protocol v4 is unchanged. Compatibility mode remains the default; public network dependencies are not guaranteed.

## v1.0.10

After automatic connection retries are exhausted, Retry connection creates a new transport for the same room and retains the player token and monotonically increasing attempt number. A still-valid host reservation preserves identity/score; after expiration the player may only rejoin in the lobby. Old transport callbacks cannot change the active controller. Host rematches retain still-reserved offline players (with reset scores). Explicit rejection remains terminal. No protocol change.

Initial signaling failure is also recoverable from the same controller screen. Offline hosts cannot start a new round from stale online-player counts.

## v1.0.11

Hosts can explicitly restore the same room after signaling retry exhaustion or a destroyed signaling peer, without resetting the race or changing the QR code. Existing valid reservations remain subject to the 60-second expiration. Explicit diagnostic listener disposal covers PeerJS channels closed before their open event. No protocol change.

## v1.0.12 — motion and feedback

Live Race stays first on narrow screens. Motion starts by listening for sensor readings; only when readings are unavailable is a highlighted permission/retry action shown. Motion scoring integrates acceleration over elapsed time with a fixed 200 ms scoring cadence, a shared gravity-removal path, lower noise threshold, and no per-OS multiplier. Maximum 4 points per tick; delayed/stale readings cannot generate a backlog. Motion diagnostics expose sensor source, observed event frequency, level and peak locally. Start/finish vibration on supported browsers is longer, with a manual test and browser return status; iOS still has no programmatic Vibration API. Physical vibration and cross-device sensor calibration require real device testing. See [Vibration API](https://www.w3.org/TR/vibration/), [DeviceMotion](https://developer.mozilla.org/en-US/docs/Web/API/DeviceMotionEvent), [iOS 26.5 switch workaround](https://github.com/flarum/framework/issues/4694).

The sensor peak diagnostic is the unclamped estimated acceleration, whereas displayed intensity and scoring are capped. This permits comparing real phones without altering competitive sensitivity. Motion permission is not requested when valid readings arrive, even on browsers exposing requestPermission().

## v1.0.13

Hosts display a random eight-digit code in two groups of four. Players can type digits without separators, or paste the full invitation. A temporary MQTT request/reply directory resolves short codes to full room IDs for either transport; no retained mappings or extra backend. It is best effort, and duplicate active codes detected during lookup require QR/link instead. Short codes have only 100 million possibilities and are not private credentials; the full link retains its random 128-bit identifier. The existing game protocol and scoring are unchanged. All expandable panels share a responsive native disclosure style. Mobile vibration test is visible even if unsupported and reports actual API availability (not physical haptic success).

A direct native switch haptic test is shown on unsupported iOS browsers. It is not a workaround for automatic race vibration. The directory uses a domain-separated key and never retains broker records.

## v1.0.14

A separate result banner above Live Race shows the player's victory, defeat or a neutral no-winner result; the host sees the winner. The banner disappears on a new round. Empty or whitespace-only nicknames receive a randomly chosen racing character or driver name, excluding names already used in the room. Explicit nicknames are preserved. Reconnecting players retain their assigned identity. No wire protocol, motion or transport changes.

## v1.0.15

Center the icon, heading and message in all race result banners on mobile and desktop. No gameplay or networking changes.
