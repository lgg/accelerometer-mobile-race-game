# Manual acceptance checks

- [ ] Pages root loads with no console errors and all relative assets resolve.
- [ ] Default dark theme, light toggle, reload persistence, mobile layout and keyboard focus.
- [ ] Solo: start/countdown, mobile motion / desktop Space and Boost, bots, win/tie/timeout, rematch and leave. Block network after loading the app; solo still works.
- [ ] Host on desktop: QR scans on Android/iOS; invite link opens Join with room prefilled; manual code and copy fallback work.
- [ ] 1–4 controllers; fifth is rejected; late join rejected until next lobby; host can start with one player.
- [ ] Each controller sees correct player score; malformed/stale messages and excessive pulses do not add arbitrary points.
- [ ] Disconnect one controller and reconnect while another player remains; disconnect all during race; host leaves; retry failure is understandable.
- [ ] Test same Wi-Fi and different networks; document NAT/TURN failures.
- [ ] Android Chrome: grant motion, deny permission, unsupported sensor, continuous rhythmic movement, stationary device, vibration, Wake Lock.
- [ ] iPhone Safari: motion permission from direct tap, sensor readings, native switches, audio after interaction, no claim of automatic vibration.
- [ ] Background/foreground restores Wake Lock where supported; leaving releases it.
- [ ] Reduced motion, narrow landscape, keyboard and screen-reader labels.

Automated tests: `npm test` (Node 20+); syntax check: `npm run check`.

Additional regression cases: paste a full invitation link; leave during countdown; disconnect without a close event; reconnect while another player remains; reject old rounds and malformed snapshots; suspend and resume the browser; deny the sensor permission and retry.

Connection regressions: delay ICE establishment past 8 and 12 seconds; allow registration only after DataChannel open; verify three attempts then stop; test automatic/direct/custom TURN modes and inspect redacted diagnostics.

Compatibility mode: create a fresh relay room, join from the QR code, test separate networks, movement, rematch, invalid invite, broker outage and return to normal WebRTC. Verify encrypted payloads and no retained MQTT messages.

- [ ] Android and iPhone join the same compatibility room; drop the first open/accept/welcome packet, verify registration retry and no duplicate player; simulate broker disconnect and reconnect.
- [ ] Mobile Boost hidden; sustained moderate and stronger motion yield different cumulative scores without returning to zero; stationary phone earns zero; desktop Boost and Space remain functional.

- [ ] Two-way confirmation: drop client heartbeat; host must not mark player online, start or accept moves before acknowledgement.
- [ ] Disconnect the only player mid-race and reconnect within 60 seconds: score and identity retained, clock continues. Expired lobby reservations free capacity.
- [ ] Broker reconnect creates a fresh MQTT client; delayed encrypted messages from previous epoch are discarded; close-before-open does not resurrect a channel.

- [ ] Explicit leave releases slot without waiting; host shutdown tells clients the room has closed; no automatic retry after deliberate shutdown.

- [ ] Transient broker failure during initial host creation/join recovers before startup timeout; no retry after explicit rejection.
- [ ] Simulate a silent link outage and visibility/network resume; movement stays disabled until fresh state arrives. Replay earlier state and reliable control after a newer volatile packet; no rollback or dropped terminal control.

- [ ] Keep a reliable MQTT acknowledgement outstanding while newer messages continue: watchdog reconnects at the original deadline. New broker generation does not wait on abandoned crypto queue.
- [ ] Offline for longer than the ordinary retry interval; reconnect after online without consuming retries while offline. Wrong-ID heartbeat cannot confirm registration.

- [ ] PeerJS initial failure emits error before destroy/disconnected; a later attempt creates a fresh peer. Reconnection clears disconnected before open, but application waits for open. A hung signaling attempt expires; stale peer events are ignored.
- [ ] Relay rejects late retries of retired channels; synchronous send failure during handshake does not leak timers.

- [ ] Exhaust automatic retries, restore connectivity, click Retry connection; same room and player token, no duplicate slots or stale callbacks. A rematch preserves only still-reserved disconnected players.
- [ ] Close the channel synchronously during registration confirmation or host snapshot broadcast; no false connected state, leaked timeout or stale broadcast.

- [ ] Initial signaling unavailable for the full retry window, then recovers on explicit retry; host cannot start while browser is offline.

- [ ] Exhaust host signaling retries, restore connectivity and click Restore room connection; the original invite code and game remain intact. Test destroyed signaling peer recovery and old callback isolation.
- [ ] Close a WebRTC channel before it opens: ICE diagnostic listeners are removed even if PeerJS does not emit close.

- [ ] Android with available sensor: no enable button; motion scores immediately at race start. iOS already granted: no prompt; iOS not granted: highlighted action above lanes. Denied/stalled sensors show retry; late readings recover automatically.
- [ ] Identical motion traces at 20/30/60/100 Hz and jittered intervals score similarly; stationary and stale samples do not score. Test physical devices side by side; compare local sensor diagnostics.
- [ ] Race panel above controller on narrow screens; vibration test shows API result; Android start/finish vibration and audio/visual fallback; iOS automatic vibration unavailable.

- [ ] Join via eight digits with leading zeros, spaces or no separators, full link/QR, either transport. Directory unavailable does not stop a full-link connection. Verify host exit removes the live lookup; collision prompts QR fallback.
- [ ] Expand all panels in dark/light themes at mobile and desktop widths; keyboard focus and native open/close semantics. Vibration test visible on mobile even when unsupported.

- [ ] Winner and loser see different result banners above Live Race; no-winner round shows a neutral result; new round clears the banner. Check mobile/desktop and both themes.
- [ ] Empty and whitespace-only nicknames receive distinct themed names; explicit names are unchanged and reconnect preserves the assigned name.
