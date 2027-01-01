# Realtime and GPT-Live in Gamma

Design and implementation, 2026-12-30. Reviewed [voice mode](../dev/ai.md#voice-mode)
at `2c03662f` against OpenAI's [voice architectures](https://developers.openai.com/api/docs/guides/voice-agents).
The comparison below is based on the protocols. We have no measurements from paid calls.

## Implementation update, 2027-01-01

The [browser setting](../../frontend/src/app/prefDefs.js) defaults to
GPT-Live and preserves existing choices. [GPT-Live](../../frontend/src/chat/liveVoice.js) uses client
delegation. Only requests sent to chat and their answers join the saved
conversation. Unclear captions prompt a repeat. A correction can steer
the active Gamma AI reply. A computer agent gets a confirmed request and
uses its own permissions. Gamma AI changes need a one-time approval even
in Reviewing. See the [implementation notes](../dev/ai.md#voice-mode).

Tests cover the [server handshake](../../backend/tests/test_realtime.py),
[transcript timing](../../frontend/tests/liveVoice.test.mjs), permissions
and [browser behavior](../../frontend/tests/e2e/scenarios/chatNavigation.mjs).
A separate Chromium loopback check used two local WebRTC peers and
synthetic audio. Provider events were simulated. Actual response timing,
speech quality and model access still need an OpenAI call.

## Which one to offer

Offer **GPT-Live** by default. Keep **Realtime** available for complete
transcripts and saved voice exchanges. In Settings → AI → Models → Voice, offer a browser-local
**Voice engine** choice and show the current choice before a call.

| Choice | What the reader experiences | Who controls the interaction |
|---|---|---|
| Realtime (`gpt-realtime-2.1`) | “Next page” can move the PDF without a spoken reply. A user can interrupt a reply. Gamma pauses the mic while Chat works. | The voice model can reason and request tools directly. Gamma waits for a final transcript before deciding whether to act locally, ask Chat or let the voice model answer. |
| GPT-Live (`gpt-live-1.2`) | “Explain Figure 3” can be followed by “just the dashed line” while Chat is still reading. The assistant can hear “mm-hmm” while it speaks. | Live manages speech continuously. It delegates work to a separate agent. Gamma must decide how a correction affects outstanding work. |

Keep **Spoken language** shared. Leave **Speech to text** and the chat model
independent. Changing engines ends the current call. Ask the user to start
the new one, showing the audio destination and charges for that engine.
If access fails, offer the other engine explicitly. A personal key alone
doesn't establish model access.

## Share the audio path, separate the protocols

Keep [the Gamma endpoint](../../backend/gamma/routers/ai.py) and accept an
allowlisted `voice_engine` (`live` or `realtime`). An omitted engine preserves
Realtime for old clients. Keep
`model_hint` for [personal key selection](../../backend/gamma/ai_settings.py).
The server owns model IDs, endpoints and prompts. Keep the existing protections
against shared keys, redirects and credential leaks. Keep voice-only models
out of [text chat listings](../../backend/gamma/ai_protocols/openai.py).

| Session | Server exchange | Browser |
|---|---|---|
| Realtime | Multipart offer to `/v1/realtime/calls`, raw SDP answer | Keep `session.created` and [realtimeTurns.js](../../frontend/src/chat/realtimeTurns.js). |
| [Live WebRTC](https://developers.openai.com/api/docs/guides/voice-webrtc?api=live) | JSON with `session` and `transport` to `/v1/live/sessions`, extract `transport.sdp` | Wait for `session.started`. Disable the mic immediately on exit, request `session.close` and allow a bounded wait for `session.closed` before releasing the peer. |

Return validated `{sdp}` for either engine. The Live standby handshake
adds a connection label and timeout. Share the peer, microphone,
speaker, meters and teardown in [voiceSession.js](../../frontend/src/chat/voiceSession.js).
Start with audio only. Keep the current policy of sending no chat history
at startup. End on tab hide or a switch of document, account or conversation.

## What changes for Live

Use [client delegation](https://developers.openai.com/api/docs/guides/live-delegation)
so the existing Gamma agent can handle documents, including when the user
chose a local agent. OpenAI's Responses delegation would simplify managing
context but introduce a second agent for selecting tools. Tell Live when
to delegate and how to speak. Keep document rules in Gamma. If no chat
agent is available, make that limitation clear before a document request.

1. **Keep listening during work.** Replace the single phase and pending
   answer in [VoiceMode.jsx](../../frontend/src/chat/VoiceMode.jsx) for Live
   with independent microphone, playback and task states. Show “Working
   in chat…” alongside captions. Stopping speech silences playback immediately.
   Cancelling a task is a separate action.
2. **Resolve the request.** [Live captions](https://developers.openai.com/api/docs/guides/live-conversations)
   have timestamps and can overlap. They lack final-turn events.
   `session.delegation.created` carries an ID and time offset, without the
   question. Keep separate speaker timelines and timestamp reader changes
   so “this page” can refer to where speech began. Match a delegation to
   the relevant words and page. Ask for clarification if the target is
   uncertain. A gap between fragments never authorizes an action.
3. **Run each request once.** Use the session and delegation IDs to deduplicate.
   Start with reversible navigation and read-only Chat questions. Reuse
   [reader permissions](../../frontend/src/chat/voiceTools.js). Require
   explicit confirmation before any Live edit, including “highlight this”.
   Recheck the selection, permissions and task version at execution.
   A correction can steer a running Chat request or supersede its answer.
   Suppress stale playback. An interruption cannot undo a completed edit.
4. **Keep one written answer.** Bind results to the specific Chat request
   instead of whichever message finished last. Keep citations and formulas
   there. Send [short prose](../../frontend/src/chat/spokenAnswer.js) via
   `session.commentary.append` with the delegation ID, respecting Live's
   500-token limit. Keep captions separate from saved answers so spoken
   summaries never duplicate a chat entry.

## Costs and verification

[Realtime](https://developers.openai.com/api/docs/models/gpt-realtime-2.1)
bills audio at $32 per million uncached input tokens and $64 per million
output tokens. Context and input transcription also cost money.
[Live](https://developers.openai.com/api/docs/models/gpt-live-1.2) costs
$0.05 per active audio minute, or $0.50 for ten active minutes, plus
backend work. [WebRTC standby](https://developers.openai.com/api/docs/guides/voice-latency-cost?voice-api=live)
costs $0.02 per minute when inference is paused. Muting alone keeps the
active rate. [The estimate](../../frontend/src/chat/liveUsage.js) follows
provider usage and counts the first 15 seconds once. Include Chat costs for both engines.

Compare the same English and Chinese requests on each engine. Measure time
to the first useful answer, command accuracy, unwanted interruptions and
total cost per completed task. Include a mid-sentence page correction,
scrolling during a question, delayed captions, two delegations for one
question, a declined highlight and closing the document during a lookup.
Check for duplicate answers, stale speech and unintended edits before
expanding Live's permissions or changing the default.

Separately, OpenAI [retires](https://developers.openai.com/api/docs/deprecations)
Gamma's Realtime input transcriber `gpt-4o-mini-transcribe` on **February 26,
2027**. Verify a replacement that preserves speech boundaries and command
routing over WebRTC. [`gpt-live-transcribe`](https://developers.openai.com/api/reference/resources/realtime/subresources/client_secrets/methods/create)
is a transcription model that disables voice activity detection. Adding
GPT-Live leaves this Realtime migration open.
