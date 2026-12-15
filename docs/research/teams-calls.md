# Teams calls without the Teams web app

Research notes for running calls in Plenum without the hidden Teams web app. Before this work Plenum remote-controlled the web app for every call (`src/main/calls.ts`, `src/preload/engine-*.ts`) and bridged its media into its own call windows (`src/renderer/src/call/`). The goal was a client that places, receives and runs calls itself, so that no account needs the web app in the background.

Status: implemented in December 2026 from these notes. Live so far: outgoing and incoming 1:1 calls, calls to Microsoft's echo bot, meetings with camera and raised hand, and the switch from 1:1 to a group call. Since then accounts run without the web app altogether, see [Chat and presence](#chat-and-presence-without-the-web-app). Signaling lives in `src/main/calling/` (Trouter for calls, NGC sessions, TURN), media in a hidden media window (`src/renderer/src/media/host.ts`), the SDP conversion in `src/shared/calling/sdp-ngc.ts`, the data channel protocol in `src/shared/calling/media-control.ts` and the roster in `src/shared/calling/roster.ts`. `src/main/calls.ts` ties them to the existing call windows.

## Sources and confidence

- **Static.** The Teams web client loads its JavaScript from the public CDN (`teams.public.onecdn.static.microsoft/teams-modular-packages/hashed-assets/`) without sign-in. The webpack runtime lists every chunk with its hash, so all code chunks can be fetched. Container version at the time: `26110100716`. The calling stack lives in the chunk `calling-pluginless-*` ("pluginless" means browser WebRTC, no native plugin). Trouter is in `cmd-trouter-*`, the calling service wiring in `services-io-calling-*` and a large shared chunk, the per-environment settings in `config-prod-*`.
- **Live.** Planned: a structural capture of the web app during real calls between two test accounts in a Plenum dev copy on macOS (methods, hosts, redacted paths, status codes, JSON key structure, SDP line types). It did not finish in this round, see [Live capture](#live-capture).
- **Electron check.** A small test with Plenum's Electron (45.3.4) under Linux, see [Media](#does-stock-electron-webrtc-suffice).

Statements in this document are read from the code unless marked *(inferred)*. Values that the service sets at runtime (ECS flags, region URLs) can differ from the defaults found in the bundles.

## Summary

Teams calls are ordinary browser technology: HTTPS requests to a conversation service, push messages over the existing Trouter WebSocket, and a standard `RTCPeerConnection` with standard TURN. Nothing needs a native plugin. Three parts take real work:

1. **Signaling protocol ("NGC").** A link-based JSON protocol. Every response hands out the URLs for the next steps, and the client hands out callback URLs that point at its own Trouter connection. The client must answer Trouter requests, keep two keepalive timers and follow sequence numbers.
2. **SDP translation.** The service speaks `application/sdp-ngc-1.0`, a Microsoft dialect of SDP (`RTP/SAVP` in every m-line, `a=x-ssrc-range`, `a=label`, `m=x-data`, backslashes in extension URIs, no trickle ICE). The client converts Chromium's SDP to it and back. Teams does this in about 2,000 lines of JavaScript, which we can follow line by line.
3. **Meetings.** Group calls and meetings use the same join request, but video goes through a media server: the client subscribes to other people's video over an SCTP data channel with a small binary framing and JSON messages, and follows a roster pushed as deltas.

Incoming calls need one extra registrar entry on the Trouter connection Plenum already has (`appId: SkypeSpacesWeb`). The push carries everything needed to ring, including the caller and usually the SDP offer.

Authentication is not a problem. In production the browser calling stack still authenticates with the Skype token (`X-Skypetoken`), which Plenum already fetches for every account and guest tenant via `authsvc` (#90/#91). No new Entra ID audience is needed for 1:1 calls.

## Architecture

```mermaid
flowchart LR
  subgraph Plenum
    M[Main process<br/>Trouter client<br/>call signaling]
    W[Hidden media window<br/>RTCPeerConnection<br/>getUserMedia / getDisplayMedia]
    U[Call and pop-out windows]
    M <-- IPC: SDP, commands, media events --> W
    W -- media bridge --> U
    M -- call state --> U
  end
  subgraph Microsoft
    A[authsvc /authz<br/>skype token, regionGtms]
    T[Trouter<br/>go.trouter.teams.microsoft.com]
    R[Registrar<br/>teams.microsoft.com/registrar]
    C[Conversation service<br/>api.flightproxy.teams.microsoft.com/api/v2/epconv/]
    L[Call controller links<br/>URLs from responses]
    P[TRAP<br/>teams.microsoft.com/trap/tokens]
    N[TURN relay<br/>*.relay.teams.microsoft.com]
    X[Media processor<br/>meetings, group calls]
  end
  M -- token --> A
  M -- WebSocket --> T
  M -- register SkypeSpacesWeb --> R
  M -- POST start/join --> C
  M -- POST/DELETE --> L
  T -- push: incoming call, callbacks --> M
  M -- GET credentials --> P
  W -- ICE/DTLS/SRTP --> N
  N --> X
```

Signaling runs in the main process with its own Trouter connection for calls (`src/main/calling/trouter.ts`, one per account). Media must run in a renderer, because `RTCPeerConnection` and capture APIs exist only there. It runs in a hidden media window rather than the call window, so the call survives closing or compacting the window, and the media window feeds the call and pop-out windows through the existing media bridge (`src/renderer/src/call/bridge.ts`), which used to receive from the web app.

## Services and endpoints

| Purpose | URL | Source | Auth |
|---|---|---|---|
| Skype token and region URLs | `POST https://teams.microsoft.com/api/authsvc/v1.0/authz` | already in Plenum (`teams-auth.ts`) | Bearer `api.spaces.skype.com` |
| Conversation service (start, join) | default `https://api.flightproxy.teams.microsoft.com/api/v2/epconv/`; overridden by `regionGtms.calling_conversationServiceUrl` or ECS `conversationServiceUrl` | shared chunk (default), `calling-pluginless` | `X-Skypetoken` |
| Call controller | any URL from `links.*` in responses and pushes | runtime | `X-Skypetoken` |
| Trouter for calls | `regionGtms.calling_trouterUrl` or `wss://go.trouter.teams.microsoft.com/v3/c`, rewritten to `…/v4/a`; the Trouter library connects to `…/v4/c` and uses `/v4/a` only as a fallback | shared chunk `buildTrouterConfigWith`, `cmd-trouter` | `X-Skypetoken` in `user.authenticate` |
| Registrar for calls | `regionGtms.calling_registrarUrl` or `https://teams.microsoft.com/registrar/prod/V2/registrations` | same | `X-Skypetoken` |
| TURN credentials | `GET https://teams.microsoft.com/trap/tokens` (header `api-version: 2`) | `config-prod` `relayConfig` | `X-Skypetoken` |
| TURN servers | `turn:<relay>:3478?transport=udp`, `turn:<relay>:443?transport=tcp`, `turns:<relay>:443` | `relayConfig.Relay.Turn` | long-term credentials from TRAP |
| Log upload (optional) | `https://api.cc.skype.com/cc/v1/uploadlog/` | `calling-pluginless` | – |

Common request headers on call controller requests: `Content-Type: application/json`, `X-Microsoft-Skype-Chain-ID` (the call ID), `X-Microsoft-Skype-Message-ID` (unique per request), `X-Microsoft-Skype-Client` (`SkypeSpaces/<version>/os=…; osVer=…; deviceType=…; browser=…; browserVer=…`), `MS-Teams-Ring`, `MS-Teams-Region`, `MS-Teams-Partition` (from account config), and `X-MS-Migration: True` when the token API is used.

## Authentication

The calling stack never fetches tokens itself. It asks the host app with a token type mask (1 = Skype, 4 = AAD, 8 = CAE) and a "factors" object `{verb, path}`. The host decides by a list called `skypeTokenMigrationServiceInfo`. In `config-prod` that list contains `Trouter`, `CallStore`, `Slimcore` (desktop) and others as CAE, but **not** `Pluginless` and not `TrouterCallingWeb`. Sources not in the list get the Skype token. So in production the browser calling stack, its Trouter, the registrar and TRAP all use `X-Skypetoken`. Sovereign-cloud configs (`config-delos`) already list `Pluginless` and `TrouterCallingWeb` as CAE, which shows where this is heading: the CAE resource is `https://ic3.teams.office.com` (`ic3CaeResource`), the non-CAE one `https://ic3-non-cae.teams.office.com`.

If a request returns 401 with `WWW-Authenticate: … token_types="skype aad cae"`, the stack switches to the type the server asks for. Plenum should implement the same, with a Bearer token for `https://ic3.teams.office.com` as the second option, fetched through the existing `SilentAuth` (*(inferred)* the Teams web client ID can get that audience; the web app requests it today for other services).

## Incoming calls

### Registration

The web app opens a second Trouter connection just for calls and registers it at the registrar (`startTsTrouter` → `buildTrouterConfigWith` in the shared chunk). Defaults (`notificationStack`):

| Field | Value |
|---|---|
| `appId` (`pnhAppId`) | `SkypeSpacesWeb` |
| `templateKey` (`pnhTemplate`) | `SkypeSpacesWeb_2.6` in `config-prod` (code default `SkypeSpacesWeb_1.0.1`) |
| `context` | empty |
| `platform` | browser name |
| `platformUIVersion` | client version |
| `registrationId` | the calling endpoint ID (a UUID per client) |
| TTL | 3600 s, re-register 300 s before expiry |
| Trouter connect timeout | 20 s, ready timeout 60 s |

The Trouter library in `cmd-trouter` has two ways to connect, and with a Skype token it picks `v4c` unless the config forces `v4a` (`tokenTypeProtocolSelector`):

- **v4c** (default). WebSocket straight to `wss://<trouter>/v4/c?tc=…&timeout=40&epid=…&ccid=…&cor_id=…&con_num=…`, with no token and no socket.io handshake. After `1::` the client emits `user.authenticate` with `{headers: {X-Skypetoken}, connectparams}` (the connectparams of the previous connection, if they are valid for more than an hour). The server answers with the event `trouter.connected`, which carries `surl`, `ccid`, `ttl` and new `connectparams`.
- **v4a** (fallback after a v4c WebSocket failure, for the next attempt only). `POST /v4/a` for socketio, surl and connectparams, socket.io handshake `GET <socketio>socket.io/1/?…`, WebSocket to `…/socket.io/1/websocket/<sid>`.

The server sends `trouter.message_loss` with `droppedIndicators: [{tag, etag}]` several times right after connecting. The library answers each with the event `trouter.processed_message_loss` and the same indicators; without that answer the server repeats it. Pushes with `evt` 115 (`ACTIVE_CALL_STARTED_NOTIFICATION`) and 116 (`NO_ACTIVE_CALLS_NOTIFICATION`) arrive during a call and only drive the web app's "call on another device" banner.

A first live run with only v4a got HTTP 200 from the handshake but a body Plenum could not parse. Plenum connects over v4c only.

Registrar body (same format Plenum already sends for `TeamsCDLWebWorker`):

```ts
interface RegistrarBody {
  clientDescription: { appId: 'SkypeSpacesWeb'; aesKey: ''; languageId: 'en-US'; platform: string; templateKey: string; platformUIVersion: string; productContext?: string }
  registrationId: string
  nodeId: ''
  transports: { TROUTER: [{ context: ''; path: string /* surl from allocate */; ttl: number }] }
}
```

Desktop Teams uses `appId: NextGenCalling` with templates such as `DesktopNgc_2.4:SkypeNgc` and the Trouter auth suffix `/NGCallManagerWin/auth`. The browser gets `/auth`. Plenum should copy the browser variant.

The web app opens one Trouter connection per registration, and so does Plenum (`src/main/calling/trouter.ts`): one for calls and one for chat.

### Push

A Trouter request whose JSON body has `evt` (or `eventId`) 107 is an incoming 1:1 or group call. Other IDs: 109 group video call, 111 PSTN, 119 screen share with chat, 125 call queue supervisor, 126 Teams-for-life call. The URL path of the push does not matter to the handler.

```ts
interface IncomingCallPush {
  evt: 107 | 109 | 111
  gp?: string  // base64 of UTF-8 JSON
  cp?: string  // base64 of deflate-compressed JSON
}

interface IncomingCallPayload {
  callNotification: {
    from: { id: string; displayName?: string }
    to: { participantId: string; alternateId?: string }
    links: { attach: string; redirection?: string }
    mediaContent?: { blob: string /* sdp-ngc offer */; contentType: 'application/sdp-ngc-1.0'; mediaLegId?: string }
    callType?: string
    routingTimeout?: string // "hh:mm:ss"
    transferor?: object; onBehalfOf?: object; callQueueContext?: object
  }
  conversationInvitation: { conversationController: string; isMultiParty: boolean; isHostless?: boolean; subject?: string }
  debugContent: { callId: string; participantId: string }
  groupContext?: { id: string }
  groupChat?: { threadId: string; messageId: string }
  meetingInfo?: object
  meetingData?: object
}
```

The client answers the Trouter request at once with status 200 (Trouter itself answers 504 after 5 s). Duplicates are recognized by `X-Microsoft-Skype-Message-ID`.

### Ringing, accept, reject

```mermaid
sequenceDiagram
  participant T as Trouter
  participant P as Plenum
  participant C as Call controller
  T->>P: push evt 107 {gp|cp}
  P-->>T: 200
  P->>C: POST callNotification.links.attach<br/>{attach, additionalActions:[join conversationController]}
  C-->>P: callInvitation.links {progress, mediaAnswer, acceptance, callLeg, ...}<br/>(+ offer if not in push)
  P->>C: POST links.progress {callProgress: ringing}
  P->>C: POST links.mediaAnswer (provisional answer, optional)
  Note over P: UI rings
  alt user accepts
    P->>C: POST links.acceptance {callAcceptance: {mediaContent: answer, links...}}
    C-->>P: callAcceptanceAcknowledgement {callLeg, mediaRenegotiation, callKeepAliveInterval}
  else user declines
    P->>C: DELETE links.callLeg {callEnd: 603}
  else caller cancels / answered elsewhere / timeout
    T->>P: POST …/callAgent/{session}/{id}/call/end/ {callEnd: 487 | acceptedElsewhereBy | 408}
  end
```

- `attach` makes this endpoint a ringing endpoint and registers the callback for `callEnd`. Without it, Plenum never learns that the caller hung up or another device answered.
- "Answered on another device" is a `callEnd` with `acceptedElsewhereBy: { id, displayName }`. The web app shows its "call accepted elsewhere" screen when that field is present. There is no message for "declined elsewhere".
- Ring duration is set by the service. The push carries `routingTimeout`, and the service ends the call with code 408. The client keeps a 75 s fallback timer.

### Sounds

The web app plays its call sounds from the public Teams CDN: `getStaticsPath` turns `assets/audio/<file>` into `https://statics.teams.cdn.office.net/evergreen-assets/audio/<file>` (the same files are also on `teams.public.onecdn.static.microsoft`). An incoming call rings with `ring.mp3`. While an outgoing call rings, `callRingingService` loops `Teams_Call_Ringing.mp3` on the selected speaker, from the moment the call starts until it connects. In a group call it keeps ringing after the service accepts, until the first callee joins (`isGroupCallConnecting`). Both files are currently byte-identical (7.6 s, looped). The consumer variants under `tfl-tactile-sounds/` are used only when `enableRingtoneAndNotificationTactileSounds` is on, which `config-prod` leaves off. Other sounds there: `Teams_Call_Ended.mp3`, `Teams_Call_Reconnecting.mp3`, `Teams_Meet_Up_Jump_In.mp3`, `Teams_Meet_Up_Leave.mp3`.

Plenum downloads the two ring files once into its data folder and plays them with WebAudio, falling back to a synthesized tone when they can't be fetched. The files belong to Microsoft and are not in the repo.

## Outgoing 1:1 call

`POST <conversationServiceUrl>` (no path suffix) with:

```ts
interface StartCall {
  conversationRequest: {
    conversationType: null              // 1:1
    subject?: string
    suppressDialout: boolean
    applicationType?: string
    roster: { type: 'Delta'; rosterUpdate: CallbackUrl }
    properties: { allowConversationWithoutHost: boolean; enableGroupCallEventMessages?: boolean; enableGroupCallUpgradeMessage?: boolean; enableGroupCallMeetupGeneration?: boolean }
    links: { conversationEnd, conversationUpdate, localParticipantUpdate, addParticipantSuccess, addParticipantFailure, addModalitySuccess, addModalityFailure, confirmUnmute, receiveMessage: CallbackUrl }
  }
  participants: {
    from: { id: string /* 8:orgid:… */; displayName?: string; endpointId: string; participantId: string; languageId?: string }
    to: { id: string; displayName?: string }[]
  }
  callInvitation: {
    callModalities: ('Audio' | 'Video' | 'ScreenSharer' | 'ScreenViewer')[]
    replaces: null; transferor: null
    links: { progress, mediaAnswer, acceptance, redirection, end: CallbackUrl }
    clientContentForMediaController: { controlVideoStreaming: CallbackUrl; csrcInfo: CallbackUrl; dominantSpeakerInfo?: CallbackUrl } | null
    mediaContent: { blob: string /* sdp-ngc offer */; contentType: 'application/sdp-ngc-1.0' }
    voicemailSettings: {}
  }
  capabilities: null
  endpointCapabilities: number          // bitmask, see below
  clientEndpointCapabilities: number | null
  endpointMetadata: object
  groupContext: null; groupChat: { threadId: string; messageId: string | null } | null
  endpointState?: { endpointStateSequenceNumber: number; state: { isMuted: boolean } }
  contentSharing: null
}
```

Callback URLs have the form `<trouter surl>callAgent/<sessionId>/<8 hex>/<suffix>`, for example `/call/acceptance/`, `/call/mediaAnswer/`, `/call/progress/`, `/call/end/`, `/conversation/conversationUpdate/`, `/conversation/rosterUpdate/`. `sessionId` is a fresh UUID per call, the 8 hex characters are random per link. Plenum's Trouter client routes every request whose path contains `/callAgent/` to the call with that session ID.

The response body (not a `Location` header) carries `conversationController`, `sequenceNumber`, `state { isMultiParty, isHostless, conversationType }`, `roster`, `activeModalities` and `links { leave, notificationLinks, addParticipant, addModality, removeModality, mute, unmute, updateEndpointState, publishState, … }`.

```mermaid
sequenceDiagram
  participant P as Plenum
  participant S as Conversation service
  participant T as Trouter
  P->>P: TRAP credentials, createOffer, gather ICE, convert to sdp-ngc
  P->>S: POST epconv {conversationRequest, participants, callInvitation{mediaContent}}
  S-->>P: 2xx {conversationController, links, sequenceNumber}
  T->>P: /call/progress/ {callProgress: ringing}
  T->>P: /call/mediaAnswer/ {mediaAnswer: provisional answer}
  T->>P: /call/acceptance/ {callAcceptance: {mediaContent: answer, links, callKeepAliveInterval}}
  P-->>T: 200 with body {callAcceptanceAcknowledgement: {links}}
  T->>P: /conversation/conversationUpdate/ (sequenceNumber)
  loop every 0.9 × callKeepAliveInterval
    P->>S: POST links.callLeg {callParticipantUpdate:{}}
  end
```

The acknowledgement of `callAcceptance` goes back synchronously as the body of the Trouter response (`supportsSynchronousTrouterResponse`), or asynchronously to `callAcceptance.links.acknowledgement`.

`endpointCapabilities` is a bitmask (`getEndpointCapabilities` in `calling-pluginless`): 1 cloud audio/video conference (group video calls), 2 cloud screen sharing, 4 hostless group calls, 8 cloud merge, 16 implicit callback (broker), 32 auto-join on conflict, 64 server mute/unmute (always), 128 compressed pushes, 1024 (always, meaning not named), 2048/4096 watermark support, 8192/16384 batched messages, 65536 auto promotion. A first 1:1 implementation can send 64 | 1024 | 2 and add bits as features arrive.

## In-call operations

| Operation | Request | Body |
|---|---|---|
| Hang up after connect | `POST links.leave` | `{participants:{from}, conversationTransactionEnd:{reason:"noError", code:0, phrase}, callTransactionEnd:{code:0, subCode:0, phrase:"CallEndReasonLocalUserInitiated"}}` |
| Cancel while ringing | `POST links.leave` | same, `callTransactionEnd.code` 487 |
| Decline incoming | `DELETE links.callLeg` | `{callEnd:{code:603, subCode:0, phrase:"CallEndReasonLocalUserInitiated", resultCategories:["Success"]}}` |
| End for everyone | `DELETE conversationController` | – |
| Mute state | `POST links.updateEndpointState` | `{from, endpointState:{state:{isMuted}, endpointStateSequenceNumber: n+1}}` |
| Hold, resume, camera on/off, start/stop sharing | `POST links.mediaRenegotiation` | `{mediaNegotiation:{callModalities, sender, links:{mediaAnswer, rejection}, mediaContent}}`; answer arrives as `mediaAnswer` with `links.mediaAcknowledgement`, then `POST mediaAcknowledgement` |
| Renegotiation from the other side | Trouter `mediaNegotiation` | answer with `POST mediaAnswer`, refuse with `POST rejection {mediaNegotiationFailure}`; glare is 491 |
| Call keepalive | `POST links.callLeg` every 0.9 × `callKeepAliveInterval` | `{callParticipantUpdate:{}}`; a 404 stops the keepalive, not the call (`restartKeepAliveInterval`). A `mediaAcknowledgement` callback can bring a new `links.callLeg` (`saveUpdatedCallLinksIfAny`). After a meeting lobby, the `callLeg` from the first acceptance returns 404 after about 40 min |
| Conversation keepalive | `POST links.notificationLinks` every 2700 s × 0.8–0.9 | `{participants:{from}, roster, links: all conversation callbacks}`; also re-sends callbacks after a Trouter URL change. A non-retryable error drops `notificationLinks` and stops this keepalive, the call goes on |

End codes: 0 success, 408 timeout, 410 media error, 480 no endpoint, 487 cancelled, 603 declined; the `callEnd` body may also carry `subCode`, `phrase`, `resultCategories` and `callControllerTransactionEnd`.

Client timers: outgoing setup 90 s, incoming 75 s, media answer 35 s, media answer acknowledgement 15 s. HTTP retries at 200 ms, 1 s, 5 s, at most 4 attempts, 15 s per attempt. A 401 refetches the token. `conversationUpdate` and roster updates carry a `sequenceNumber`; older ones are ignored.

Optional and off by default: gzip request bodies over 1200 bytes (`compressRequestBody`). Incoming callbacks may carry `X-Microsoft-Skype-Content-Encoding: gzip` with a base64 body; Plenum must handle that if it sets capability bit 128.

There is also a "broker", a per-call HTTP long-poll channel (`callInvitation.links.subscribe`) that duplicates callbacks next to Trouter. It is optional (capability bit 16), and Plenum can leave it out.

## Media

### ICE and TURN

1. `GET https://teams.microsoft.com/trap/tokens` with `api-version: 2`, `traceparent`, `X-Skypetoken`. No body.
2. Response: `{ expires: number, tokens: [{ realm, username, password }] }` (or a single object). Teams picks the token whose `realm` is `rtcmedia`.
3. Refresh before `expires` (seconds) runs out; Teams uses `max(expires − 60 × 9720, expires × 4 %)`.
4. One `RTCIceServer` with `turn:<host>:3478?transport=udp`, `turn:<host>:443?transport=tcp`, `turns:<host>:443`. The relay host comes from `relayConfig` (`*.relay.teams.microsoft.com`; Teams prefers the configured FQDN).

This is standard TURN with long-term credentials. The `msturn` variants in the config are for the desktop stack and are not used by the browser.

Peer connection settings: `bundlePolicy: 'max-bundle'`, `rtcpMuxPolicy: 'require'`, `iceTransportPolicy: 'all'`, Unified Plan. Teams does not trickle: it gathers candidates (until the first relay candidate, the end of gathering or 20 s) and puts them all into the SDP blob. mDNS candidates are dropped, and if none are left a dummy host candidate is inserted.

### SDP dialect (`application/sdp-ngc-1.0`)

Who offers: the caller offers in `callInvitation.mediaContent`; the callee answers via `links.mediaAnswer` and `links.acceptance`. The service can send renegotiation offers later.

Before `setLocalDescription` Teams edits Chromium's own SDP: it adds `CN/48000` as the first audio payload (in answers too), moves RED to payload 97, adds `sps-pps-idr-in-keyframe` to H.264, and filters video codecs to H.264, AV1 and rtx (it edits the SDP and does not call `setCodecPreferences`). Plenum does the same in `mungeLocal`.

Outgoing (Chromium → service), in this order:

- `m=application … webrtc-datachannel` becomes `m=x-data <port> RTP/SAVP 127 126` with `a=rtpmap:127 x-data/90000`, `a=rtpmap:126 rtx/90000`, `a=fmtp:126 apt=127`, `a=x-data-protocol:sctp`. It keeps `sctp-port` and `max-message-size` and also gets an `x-ssrc-range` and a direction.
- Every m-line gets protocol `RTP/SAVP` and the session fingerprint; `a=msid-semantic: WMS *` is added.
- `a=label:` per m-line: `main-audio`, `main-video`, `applicationsharing-video`, `data`.
- `a=ssrc` lines stay; `a=x-ssrc-range:<first>-<last>` is added on top (a range of 0, or 99 on a simulcast line). `a=rid`/`a=simulcast` are removed, only on simulcast lines, which only meetings use.
- `/` in the abs-send-time and transport-cc extension URIs becomes `\`; csrc-audio-level and playout-delay extensions are removed. In 1:1 calls video-layers-allocation (VLA) is removed too; meetings keep it.
- Video rtcp-fb (goog-remb, transport-cc, ccm fir, nack, nack pli) is collapsed to `*`; audio rtcp-fb stays. `a=x-signaling-fb:* x-message app recv:dsh` on audio and `… send:src recv:src,vc` on video.
- `b=CT:<kbps>` is added (default 7000).
- H.264: `profile-level-id` is added if missing in 1:1 calls and replaced by `64001f` in meetings; `max-fs`, `max-mbps` and `max-fps` are receive limits (8160/244800/3000 for video, 8160/135000/1500 for sharing). AV1 stays in offers.
- Candidates lose `generation`, `network-id`, `network-cost`, are sorted and deduplicated per foundation and component; TCP candidates use `tcp-act`, `tcp-pass`, `tcp-so`. `c=` and the m-line port change only if `c=` is an mDNS name or matches no candidate.
- Disabled m-lines are reduced to port 0, payload `34`, mid and label.

Incoming (service → Chromium) reverses this: `RTP/SAVP` becomes `UDP/TLS/RTP/SAVPF`, `m=x-data` becomes `m=application … UDP/DTLS/SCTP webrtc-datachannel` with `a=sctp-port:5000`, `x-ssrc-range` becomes `a=ssrc` lines with msid prefixes `mainAudio-`, `mainVideo-`, `applicationsharingVideo-`, backslashes go back to slashes, labels and `x-signaling-fb` are removed, `a=extmap-allow-mixed` is added, `setup:actpass` is set on offers, Opus gets `usedtx=1`, and the first H.264 fmtp is reduced to `level-asymmetry-allowed`, `packetization-mode` and `profile-level-id 42C02A` (so Chromium sends that profile). Disabled lines are rebuilt with port 0, payload 36, `c=IN IP4 10.10.10.10` and `a=inactive`. `b=AS` is the smaller of 7000 and the remote `b=CT`, minus 90 for audio, split 0.3/0.7 when camera and sharing both send. `a=simulcast:recv` / `a=rid` lines are added when the server accepts simulcast.

m-line order: audio, video × N, screen sharing (`applicationsharing-video`), data. In 1:1 calls video and sharing are created inactive up front. In meetings N is `numVideoChannelsGvc` (`mediaAgentSettings`, default 6). Meetings on Chromium desktop also use 3-layer simulcast for the camera, RED (payload 97, written `RED/8000` in the dialect) and transport-cc for Opus; Teams starts all simulcast layers paused and resumes them through media control messages. In meetings Teams uses host candidates only.

Audio: Opus (with DTX), CN, RED in meetings. Teams can also run its own wasm codecs (SATIN, "x-much") through insertable streams, signalled as `L16/48000/2`; that path is gated by `useInsertableStreams` and Plenum should not advertise it. Video: H.264 is required (`requiredVideoCodecs: ['h264']`); an offer without a supported codec disables video. Header extensions kept: abs-send-time, transport-wide-cc, video-layers-allocation, sdes:mid, rtp-stream-id, repaired-rtp-stream-id, AV1 dependency descriptor.

### Data channel and video subscription (meetings)

The client opens one ordered, reliable channel `main-channel`. If the server opens a channel with the same label, Teams takes it only when its ID is even. Messages use a binary frame: 11 + 4·n header bytes (version/length, data ID, sequence number, fragment count, source ID, recipient list), then the payload. Data ID 18 is the "media control plane": byte `0x01` plus a JSON array. It starts with `{type:"syn", client_capabilities:["dsh","bwe","sr"]}` (`vdclc` only behind a flag) and expects `{type:"ack"}`, which also lists what the server sends and accepts. Messages:

- `sr` (source request): `{type:"sr", controlVideoStreaming:{sequenceNumber, controlInfo:{sourceId /* participant MSI, -1 unsubscribes */, streamMsid, fmtParams, subStreamIndex}}}`, the way to pick which participant's video arrives on which video m-line. `controlInfo` is an object, not an array. `streamMsid` is the number from the receive m-line's `a=x-source-streamid`, otherwise the m-line index + 10. `fmtParams` is an array with `max-fs`, `max-mbps`, `max-fps` (in 1/100 frames per second) and `profile-level-id 64001f`.
- `dsh`: dominant speaker history (list of MSIs, most recent first).
- `vdclc`: server limits for the client's send resolution, frame rate and bitrate.
- `bwe`, `heartbeat`.

If the data channel is down, the same source request goes as signaling (`POST links.applyChannelParameters`). Source IDs (MSI) of participants come from the roster (`endpoints[].call.mediaStreams[].sourceId`); the client also tells the server its own data stream MSI.

In a 1:1 peer-to-peer call none of this is needed: the remote video simply arrives on the video m-line.

The other direction, limits for the own video, arrives as the callback `controlVideoStreaming` (the link sits in `clientContentForMediaController`): `{controlVideoStreaming:{sequenceNumber, controlInfo:[{sourceId, fmtParams | fmtParamsList}]}}`, with `fmtParams` as a string like `max-fs=920;max-fps=1500;max-br=575;KeyFrame=1`. The server sends it when someone newly subscribes to the own camera or wants it at another size. Teams (`StreamConfigurationHandler`) drops older sequence numbers per source, limits the sender (`scaleResolutionDownBy` from `max-fs` over its send ladder, `maxFramerate` = `max-fps`/100, `maxBitrate` = 1200 · `max-br`) and forces a key frame unless `KeyFrame=0`. The key frame matters: Chromium's encoder only sends one on PLI/FIR, so a new viewer who gets none sees a loading tile or a frozen picture. Plenum does the same since December 2026; for its own screen share it only sends the key frame and keeps the resolution. In Electron 45, `setParameters(params, {encodingOptions:[{keyFrame:true}]})` produces a key frame at once (Teams' `useKeyFrameApi`); Teams' default, a short change of `scaleResolutionDownBy` by 1.1, also works and is the fallback.

### Screen sharing

Screen sharing is an extra video transceiver in the same peer connection (`applicationsharing-video`, sendonly when sharing), captured with `getDisplayMedia` and `contentHint: 'text'`. There is no RDP-based `m=applicationsharing` line in the browser. Incoming screen shares arrive on that m-line; in meetings they need a source request like video *(inferred)*. Starting or stopping a share is a media renegotiation with modality `ScreenSharer`. The `contentSharing` links (`ContentSharingManager`) are for PowerPoint Live style content, not for screen video.

Plenum deviates from Teams in one place, measured in a loopback test with Electron 45 (static 1080p chat window, after an audio-only phase): it uses `contentHint: 'motion'` instead of `'text'`. With `'text'` (or a screen track without a hint) WebRTC runs OpenH264 in screen-content mode, and its QP never went below 26, even with 4 Mbit/s available. Edges and small text stay smeared (PSNR 40 dB after a content change). With `'motion'` the encoder runs in camera mode and refines a still image down to QP 13 (48 dB). `degradationPreference: 'maintain-resolution'` keeps 1080p either way.

### Does stock Electron WebRTC suffice?

Yes for the default path. Test with Plenum's Electron 45.3.4 under Linux (Xvfb):

- `RTCRtpSender.getCapabilities('video')` lists H.264 (constrained baseline `42e01f`, baseline `42001f`, main `4d001f`), VP8, VP9, AV1. Audio has Opus, RED, G722, PCMU/PCMA, CN, telephone-event.
- A loopback call with H.264 only (`setCodecPreferences`), three simulcast encodings and a data channel connected and decoded 151 frames in 5 s, with H.264 as the negotiated codec.
- `createEncodedStreams`, `RTCRtpScriptTransform`, `MediaStreamTrackGenerator` and `AudioWorklet` exist.
- Chromium accepts `RTP/SAVP` in a remote description, so even a missed conversion does not throw there; the conversions matter for the service.

macOS uses VideoToolbox for H.264 in Chromium, so the same holds there *(inferred, to verify in the live test)*. Profile `42C02A` (level 4.2) that Teams asks for is not in the list; Chromium answers with what it supports, which the service accepts from Chrome users.

Not available without Teams code: Teams' noise suppression and echo cancellation in wasm (`DeepNS`, `DeepVQE`, off by default) and its background segmentation. Chromium's built-in echo cancellation and noise suppression (`googNoiseSuppression` etc.) are what Teams uses by default in the browser.

## Meetings and group calls

- **Join.** Same request as a 1:1 call, sent to the conversation service, but without `participants.to`. It carries `groupChat: { threadId, messageId }`, `meetingInfo: { tenantId, organizerId, meetingType?, replyChainMessageId? }` and, for `/meet/` links, `meetingData: { meetingUrl, meetingCode, passcode }`. Joining an existing conversation (a running group call) POSTs to its conversation URL. A "roster only" subscribe (`subscribe: true`, no `callInvitation`) is what the prejoin screen uses to show who is already there.
- **Lobby.** The acceptance arrives with `controllerName: "lobby"`, or the own roster endpoint has a `lobby` entry instead of `call`. Admission arrives only through the roster: the own endpoint moves from `lobby` to `call`; there is no separate "admitted" message. Organizers admit with `links.admit` (with success and failure callbacks) / `links.admitAll`.
- **Roster.** Pushed to `/conversation/rosterUpdate/` as deltas with `sequenceNumber`; a roster inside a `conversationUpdate` is a full roster. Participants have `details { id, displayName, tenantId }`, `role`, `endpoints { participantId, endpointCapabilities, call { mediaStreams [{ type, label, sourceId, direction, serverMuted }] } }` and `publishedStates`. In peer-to-peer calls the roster has no `mediaStreams`; who has video then follows from the media itself.
- **Mute by others.** `POST links.mute { from, scope, muteParticipants, mediaTypes:['audio'] }`; the muted person sees `serverMuted` in the roster and unmutes with `POST links.unmute { from, mediaTypes:['audio'] }`. "Hard mute" is the published state `attendeeAudioRestricted`, unmute requests use `confirmUnmute`.
- **Raise hand.** `POST links.publishState { publishedState: { stateType: 'raiseHands', … } }`, lowered with `links.removeState`. Other people's hands arrive in roster `publishedStates`. Spotlight is the state `spotlight`.
- **Reactions.** `POST links.sendMessage { messageContent: [{ type: 'Reaction', … }] }`, received at `/conversation/receiveMessage/`.
- **Recording and transcription.** The state comes from the recording bot's roster endpoint: endpoint metadata `processingModes.recording.state === 'Active'`, `realTimeTranscript` for transcription, and `__platform.recording.compliance` for compliance recording. `complianceRecordingContent` in conversation updates only carries the banner text; `consentToRecording` asks for consent. Plenum must show a notice when a recording starts; this is a legal requirement in many places.
- **Breakout rooms.** `breakoutDetails` in local participant updates plus `joinMeetingGroup` / `leaveMeetingGroup` links. The breakout room service itself is not in the bundles read.
- **Adding people / escalation.** `POST links.addParticipant` (or `addParticipantAndModality` with a chat). The body carries `participants { from, to }`, `participantInvitationData` and the callback links `addParticipantSuccess` / `addParticipantFailure`. Without the callback links the service answers 400. A 1:1 peer-to-peer call then becomes a server-mixed call: the server sends a renegotiation offer with `mediaContent.newOffer` and `isTwoPartyToMultiPartyEscalation`, then `/call/retargetCompletion/` with `retargetCompleted.code`.
  - The new offer belongs to the media processor and has the full conference layout (in the live test 13 m-lines: audio, 11 video, data channel). Chromium refuses it on the existing `RTCPeerConnection` because the m-lines come in a new order.
  - Teams answers it on a second media session (`reconnectManager.acceptReconnectStartAsync`, configured as a conference) and keeps the old one. `handleRetargetCompleted` calls `onReTargetCompletedSuccess` for code 0, which disposes the old session (`completeEscalationAsync`). Any other code calls `rejectEscalationAsync`, and the call stays on the old session. A `newOffer` without escalation (a plain reconnect) switches over once the new transport is connected.
  - While the call moves, follow-up offers go to the new session (`getCurrentSession()` returns `reconnectSession || session`). In the live test the media processor sometimes sent a second offer about a second after the first and before `retargetCompleted`, with one ICE username instead of four and `setup:passive`.
  - Adding an invalid address still escalates: the move succeeds with code 0, `addParticipantFailure` follows, and the call goes on with the original two people.
  - The media processor does not open the data channel. When the client answers an offer with a data m-line, it opens `main-channel` itself (`PluginlessDataChannel.getDataChannel` once the data modality is `sendReceive`). As DTLS client its channel gets an even ID.
  - Teams also overrides the DTLS role of incoming offers to `actpass` (`disableIncomingDtlsRoleOverride` is off), so the answer takes `setup:active`.

Difference to 1:1 in one sentence: 1:1 calls are peer-to-peer through TURN with one audio and one video stream; group calls and meetings run through a media processor, need the data channel protocol for video, follow a roster, and add the meeting features above.

## Live transcription

Live transcription is a Microsoft bot in the call. Plenum drives it the way the web app does, read from the bundle (`CallingBot`, `CallTranscriptMixinImplementation`, the bot data channel handler), not yet tested live. Code: `src/shared/calling/transcript.ts` (bodies, line parsing and merging), `Roster.transcriptBot()` and `Roster.consentMissing()` in `roster.ts`, and the "Live-Transkription" section of `src/main/calls.ts`.

- **Start.** Without a transcript bot in the roster, Plenum invites the recorder bot `28:bdd75849-e0a6-4cce-8fc1-d7c0d4da43e5` with the ordinary `addParticipant` request plus `participantInvitationData.botData` (mode `RecordingAndTranscription`, `initiatorUserToken`). Once the bot's endpoint shows a `commandUrl` in its metadata, Plenum POSTs `{ action: 'start', mode: 'transcription', processingModes: ['realTimeTranscript'], actionParameters }` there, up to three times 10 s apart. Stop is the same POST with `action: 'stop'` and no parameters; the bot stays in the call. Done is when the bot's `processingModes.realTimeTranscript.state` turns `Active` or `Inactive`; after 60 s Plenum gives up and says so.
- **Token.** Invite and commands carry an Entra token for the recorder resource `4580fd1d-e5a3-4f56-9ad1-aab0e3bf8f76`, fetched with `SilentAuth` for the main account in its home tenant. Plenum sends it only to bots on its list of Microsoft bot MRIs and only to `https` command URLs that pass `mayReceiveTokens`. The token is optional: if Entra ID refuses it, `SilentAuth` neither pauses the account's other tokens nor reports a failure, so the account stays signed in and does not ask for a new sign-in. Guest tenants and meetings in other tenants cannot start or stop; they only see the lines.
- **Lines.** The bot sends JSON on the existing `main-channel` with data ID 3, without the `0x01` prefix of data ID 18. The media window forwards `recognitionResults` and `events`; the main process keeps results whose `id` starts with the participant ID of the bot endpoint that is `Active`, merges partial results per speaker (`roomId` or `userId`) into one line, converts `timestampAudioSent` from 100 ns ticks since 1900, and takes the name from `displayName`, else from the roster. Of the events it shows `TranscriptStarted` and `TranscriptStopped`. Lines spoken before Plenum joined (RTAF backfill), language switching and recording are not built.
- **Consent.** `meetingDetails.recordingConsentDetails` in the conversation response and updates says whether a meeting needs explicit consent (`explicitRecordingConsentEnabled` and `consentActivelyRequired`). The own answer is the published state `consentToRecording` or `denyConsentToRecording` on the own roster participant. While it is missing, the call window asks, and Plenum keeps microphone and camera off and refuses to turn them on. The answer goes out through `links.publishState` like a raised hand. The server mute itself is the server's; Plenum does not try to lift it.

Open for a live test:

- Can `SilentAuth` get a token for the recorder resource with the Teams web client ID?
- Do the bot's command URLs pass `mayReceiveTokens`? If they live on a host outside the Microsoft list, start and stop fail with the "unknown address" notice.
- Does the bot send `recognitionResults` to every endpoint, or only to endpoints that publish `transcriptionPrefs.closedCaptions` with `links.updateEndpointMetadata`?
- Do partial results arrive with `intermediateLiveCaptions: false`, and does the `id` always start with `<bot participantId>/`?
- The command response for success, `UserNotInCall` and policy refusals. Plenum treats any 2xx as success and does not retry with another participant ID.
- Does the bot accept the invite with `clientInfo: 'Teams-local'` (the web app's fallback without a ring name)?
- Must the person who starts transcription in a consent meeting consent first?
- In a peer-to-peer 1:1 call the invite should escalate the call to a group call first, as with adding a person.

## Guest tenants

Calls in a guest tenant need the guest tenant's Skype token, Trouter connection, registrar entry and region URLs. Plenum gets all of that per guest tenant: `SilentAuth` with the guest tenant through the main account's session cookies, then `authz`. Nothing in the call requests names the tenant; it follows from the token. So guest tenants work like the home tenant *(inferred; the success path of guest tenant sign-in was not live-tested yet)*.

If Microsoft moves the browser calling stack to CAE, Plenum needs a Bearer token for `https://ic3.teams.office.com` per tenant. That is one more audience in the existing `SilentAuth` setup.

## Chat and presence without the web app

Calls were the last reason for the hidden web app. Two more things came from it: chat events and presence. Both come from the Teams web bundle (the shared worker `precompiled-shared-worker`).

**Chat events.** The chat layer (CDL) opens its own Trouter connection, separate from the calling one: v4c, product `TeamsCDL`, registrar `appId: TeamsCDLWebWorker`, `templateKey: TeamsCDLWebWorker_2.7`, platform `chrome`, TTL 3600 s, no `productContext`. Chat events arrive as requests to `{surl}/messaging`, one JSON event per request, uncompressed; the client answers 200. The web app skips creating a chat service endpoint (`enableSkipCNSEndpointCreation`). It authenticates this connection with a CAE Bearer token for `https://ic3.teams.office.com` plus `X-MS-Migration: True`; Plenum sends the Skype token as on the calling connection *(to verify live)*. After a reconnect or a `trouter.message_loss`, Plenum runs a delta sync, because events may be missing.

**Presence.** The web app registers an endpoint with `PUT {unifiedPresence}/v1/me/endpoints/` `{id, availability, activity, activityReporting, deviceType: "Web"}` and header `x-ms-endpoint-id`. With `activityReporting: "Transport"` activity goes over the Trouter (`user.activity`); in `"Direct"` mode the client posts `v1/me/reportmyactivity/` `{endpointId, isActive}` every 120 s. On sign-out it sends `DELETE v1/me/endpoints/{id}`. Plenum uses Direct mode (`src/main/presence-reporter.ts`): active means input in the last 5 minutes and the screen not locked.

**Fallback.** Each account starts with its own tokens. The web app starts only when the silent sign-in needs input or is refused, `authz` answers 401 or 403, a guest tenant token comes from another tenant, or the account is not ready after 90 s while online. That account then stays on the web app until the next start; the analytics event `web_app_fallback` counts these cases.

## Live capture

Not done yet. A capture run on the Mac test machine started (dev copy with two signed-in test accounts, unchanged Electron with fake media devices), but the machine stopped answering before the calls were recorded. Everything above is therefore from the bundles and the Electron test.

The capture design, for the next attempt:

- Attach over CDP to the browser target, auto-attach to every Teams page and worker, enable `Network` and record only URL (IDs replaced by `{id}`, query values by `{v}`), method, status, timing and header *names*. Request and response bodies, Trouter frames and `gp`/`cp` payloads go through a schema extractor that keeps keys and types and drops values, except enum-like strings and numbers.
- Wrap the `RTCPeerConnection` prototype methods in the Teams page and keep a summary of `getConfiguration()` (URL schemes and ports, whether credentials are set) and of each SDP (line types; no addresses, ICE credentials, fingerprints or SSRCs).
- Scenarios: A calls B (accept, mute, camera, hand, share, hang up), B declines, nobody answers (ring duration), B calls A with video, a meeting with lobby if one is at hand.

What the capture should confirm or correct:

- The `SkypeSpacesWeb` registration and whether the web app opens a second Trouter connection for it.
- The conversation service host from `regionGtms.calling_conversationServiceUrl` and the auth header name (`x-skypetoken` vs `authorization`).
- The exact `endpointCapabilities`, `endpointMetadata` keys and the SDP line types the service sends back.
- Ring duration and how cancel, decline and "answered elsewhere" arrive on the other side.

## Implementation plan

The plan below had one PR per step. Steps 1 to 6 were then built together in one PR, because each needs the others before a real call works end to end; the live tests in the last column are still to do. The "later" row is open.

| # | PR | Benefit | Effort | Risks | Live test |
|---|---|---|---|---|---|
| 1 | Incoming calls ring without the web app | With #92/#94 switched on, calls are no longer missed: Plenum shows the incoming call window, rings, declines, and stops ringing when the caller hangs up or another device answers | 4–6 days | Registrar may refuse a second registration on the same Trouter connection (fallback: second connection); `cp` compression variant; ring end without `attach` | Second account calls; ring, decline, caller cancels, answer on the phone |
| 2 | 1:1 audio calls, outgoing and incoming | Calls without any web app: start from chat, accept, mute, hold, hang up | 12–18 days | SDP conversion details the service rejects (400/488) with little feedback; ICE through TURN only; keepalives; token refresh during long calls | Both directions between the two test accounts, a call longer than 10 min, a call with Teams on a phone, network change |
| 3 | 1:1 video | Camera on/off, remote video, device switch | 4–6 days | H.264 profile negotiation with Teams desktop and mobile; renegotiation glare | Video with Teams desktop, Teams web in Chrome, Teams mobile |
| 4 | 1:1 screen sharing | Share a screen or window, see the other side's share | 4–6 days | Renegotiation adds the sharing transceiver; macOS screen recording permission | Share both ways, switch source, stop |
| 5a | Meetings and group calls: audio | Join scheduled meetings and group calls, lobby, roster, mute, leave, recording notice | 10–15 days | Larger protocol surface; meeting policies (lobby, presenter roles, E2EE meetings must fail cleanly) | Scheduled meeting with lobby, ad-hoc group call, recording on |
| 5b | Meetings: video and screen sharing | See several videos, dominant speaker, receive shares | 10–15 days | Data channel framing and source requests must be exact; number of video channels is a server setting | Meeting with 3–4 cameras and a share |
| 5c | Meeting features | Raise hand, reactions, mute others, admit from lobby, add people, 1:1 → group escalation | 6–10 days | Many small message types | Each feature against Teams desktop |
| 6 | Remove the web app from calls | `guestsWithoutWebApp` and `mainWebAppOnDemand` disappear and are always on; call remote control in `engine-main.ts` and the media bridge go away | 3–5 days | Fallback for features not yet built (backgrounds, captions, breakout rooms): "open in Teams" link instead of web app | Memory use with all accounts, every call path once |
| later | Backgrounds, noise suppression, captions, breakout rooms | Feature parity | open | Backgrounds need an own segmentation model (e.g. MediaPipe); captions use a separate service not read yet | – |

Step 1 also builds the shared base: `callAgent` routing in the Trouter client, the call controller HTTP client with the standard headers and retries, payload decoding (`gp`/`cp`, gzip), and a redacted protocol log for live tests.

Step 2 splits naturally into a signaling module in `src/main/` (pure, with injected HTTP, Trouter and clock like `TrouterClient`, unit-testable with recorded payload shapes) and a media module in the call window (peer connection, SDP conversion, devices). The SDP converter should be a pure function pair with tests built from the captured SDP structure and from Teams' own conversion rules listed above.

The existing call UI (`CallApp.tsx`, `IncomingApp.tsx`, `CallState`, `CallAction`) stays. Its data source changes from the web app remote control to the own stack, so the UI work is small until meetings.

## Risks

- **Protocol changes.** The NGC protocol is versioned by the service, not by the client, and old clients keep working for years (desktop clients update slowly). The link-based design helps: Plenum follows the URLs it gets instead of building them. The riskier parts are the SDP dialect and the data channel protocol, which change rarely but without notice.
- **CAE migration.** If `Pluginless` joins the CAE list in `config-prod`, the service may start answering Skype-token requests with 401. Plenum must follow `WWW-Authenticate token_types` from the start.
- **Feature gates.** Many behaviors depend on ECS flags (`useInsertableStreams`, `numVideoChannelsGvc`, `sendProgressFromCC`, compression). Plenum sees the same ECS config the web app sees only if it fetches it; otherwise it uses the defaults found here. *(inferred)* The service accepts the defaults because older web builds used them.
- **Detection.** The service sees Plenum as a browser client with the Teams web client ID and `X-Microsoft-Skype-Client: SkypeSpaces/…`. Plenum should send a plausible version and keep it current.
- **Quality.** Without Teams' wasm audio processing, call quality equals Teams in Chrome without those features, which is the Teams default in the browser today.
- **E2EE and policy-restricted meetings.** End-to-end encrypted calls and meetings use code not read here. Plenum must detect and refuse them with a clear message.

## Open questions

- The live capture is still missing. It should run before step 2 starts, ideally during step 1, because step 2 depends on the exact payloads the service accepts.
- Does a second registrar entry (`SkypeSpacesWeb`) on Plenum's existing Trouter connection deliver call pushes, or does it need the separate `/v4/a` connection that the web app opens? (Live test in step 1.)
- What does the service answer to an SDP produced by Plenum's converter? Only a live call can show whether the conversion rules found here are complete.
- The real values of `numVideoChannelsGvc`, `useInsertableStreams` and the other runtime media settings (ECS, not in the bundles).
- The endpoint capability bits the web app sends today (live capture).
- Breakout rooms, captions and the meeting reactions service were not read.
- Guest tenant calls depend on the guest sign-in success path, which is still untested live (#92).

## Alternatives considered

- **Load Microsoft's calling chunk in Plenum.** The `calling-pluginless` chunk is a fairly self-contained calling SDK. Running it outside the web app would save the protocol work, but its chunk and module IDs change with every Teams deployment, it pulls in Teams' webpack runtime and host services, and redistributing or remote-loading Microsoft's code is a licensing problem. Rejected.
- **Azure Communication Services Calling SDK with Teams identity.** Public and documented, but it needs an Azure resource, an Entra app registration with admin consent in every tenant (also every guest tenant), and a token exchange through that resource. Not workable for a personal client.
- **Start the web app only for a call.** Rejected earlier by the user: it adds seconds of delay and does not solve incoming calls.
