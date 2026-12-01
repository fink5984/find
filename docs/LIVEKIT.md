# Live video with LiveKit (Phase 04 + 04.6)

The application talks to a `MediaProvider` interface (`apps/api/src/modules/live/media/media-provider.ts`).
Implementations: `LiveKitMediaProvider` (LiveKit Cloud **or** self-hosted LiveKit — same API) and
`DisabledMediaProvider` (no provider configured; never pretends a stream exists).

## Configuration (API server environment only)

| Variable | Meaning |
|---|---|
| `LIVEKIT_URL` | Server API URL (`https://<project>.livekit.cloud` or your server) |
| `LIVEKIT_PUBLIC_URL` | WebSocket URL browsers connect to (`wss://…`); defaults to `LIVEKIT_URL` with `ws` |
| `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | API credentials — never sent to browsers, logs or Git |
| `LIVEKIT_INGRESS_ENABLED` | `true` when the deployment has Ingress (OBS via RTMP/WHIP) |
| `LIVEKIT_RECORDING_ENABLED` | `true` when Egress (recording) is available |
| `LIVE_ROOM_PREFIX` | Separates environments' rooms (`dev`, `test`, `prod`) |

Browsers only receive short-lived room tokens:
- **Viewer tokens:** subscribe only. They cannot publish media or data.
- **Publisher tokens:** issued only to staff with `live.broadcast`, for camera and microphone only.
- **OBS stream keys:** fetched on demand for `live.ingress` and never stored.

## Administration (Super Admin → Broadcasting, `/management/platform/broadcasts`)

The page shows:
- the provider;
- whether each setting is configured (values are never shown);
- a real connection test (`?test=1`, lists a room through the provider API);
- active broadcasts and history (house, auction, status, source, start, duration);
- the measured viewer count (≤ 60 s old, otherwise "not measured");
- interruptions (RECONNECTING / OFFLINE transitions);
- 30-day usage per house.

Keys cannot be entered in the browser: there is no secret manager. Set them in the deployment
environment and redeploy the API.

## Usage measurement

The broadcast reconcile job (every 5 s) asks the provider for the room state. At most every
30 s per broadcast it records a `broadcast_usage_sample`:
- the viewer count;
- whether the publisher is connected;
- the seconds since the previous sample, capped at 120 s and never extrapolated.

Totals per house:
- broadcast minutes: the sum of intervals with the publisher connected;
- viewer minutes: the sum of viewer count × interval;
- peak viewers.

This is the basis for later per-house video pricing. Nothing is billed.

## What still needs a real provider

- Real video and audio, OBS ingress and recording have **not been verified end to end**: no
  LiveKit credentials are configured in this environment.
- The Windows security tooling also blocked the local LiveKit server binary.
- Everything else (token rules, status reconciliation, failure policies, admin page) is covered
  by unit and integration tests with the provider disabled or mocked.

To finish verification:
1. Create a LiveKit Cloud project (or run `livekit-server` on Linux or Docker).
2. Set the variables above.
3. Run the broadcast test from the admin page.
4. Run a rehearsal session from the Broadcast Studio.
