# Decision models

Reviewed 2026-12-26 for [Gamma's decision API](../dev/ai.md#decisions); the
protocol's bounds read 2026-12-27.

A connection can mix general-purpose models and models dedicated to classification.
[OpenAI Decisions](https://developers.openai.com/api/docs/guides/decisions)
currently accepts `gpt-6-luna` on the Platform endpoint. The same model can
serve other tasks. [Vercel AI Gateway](https://vercel.com/docs/ai-gateway/sdks-and-apis/openai-decisions)
uses a dedicated slug such as `openai/gpt-6-luna-decisions` or
`typesafe-ai/jev`. Model names alone cannot tell us which endpoint to use.
This motivated the per-model **Decisions only** setting and a separate
list that older chat clients can safely ignore.

[OpenAI's reference](https://developers.openai.com/api/reference/resources/decisions/methods/create)
defines ordered answers, including individual refusals. A predicate estimates
the probability of a condition. A choice selects a typed value. A native
score weights the zero-based indices of the levels by their probabilities.
Gateways can omit the distribution and confidence. A chat model asked for a
number estimates it directly, so a threshold chosen for one model needs
testing on the other.

[ChatGPT and API billing](https://help.openai.com/en/articles/9039756-managing-billing-for-chatgpt-and-the-api-platform)
are separate. Gamma keeps ChatGPT sign-in on its existing Responses connection.
For native OpenAI usage, the [Decisions rate](https://developers.openai.com/api/docs/guides/decisions#pricing-and-availability)
has free output, with [standard caching and long-context rates](https://developers.openai.com/api/docs/pricing).
The chat catalog alone cannot estimate that cost. Gateway tariffs depend on
the deployment and remain unknown in Gamma.

## The protocol's bounds

[OpenAI's reference](https://developers.openai.com/api/reference/resources/decisions/methods/create),
read on 2026-12-27, bounds one request as follows.

| What | Bound |
|---|---|
| Questions | 400 |
| Choices of a question | 255 |
| Levels of a score | 10 |
| A name, a choice value, a description, a level label | `maxLength` 1,048,576 characters |
| An input string, an `input_text` part | `maxLength` 10,485,760 characters |
| Input messages | 131,072 |
| Parts of one message | 16,384 |
| An `input_json` part | "32 container levels, 10,000 values, and 256 KiB of compact UTF-8 JSON" |
| An `input_image` part's `image_url` | `maxLength` 1,073,741,824 characters |

The reference states no image formats, number of images or total size of
a request.

What Gamma keeps ([ai_decisions.py](../../backend/gamma/ai_decisions.py),
`limits()`):

- **The protocol's bounds** for questions, choices, levels, labels, texts,
  messages and parts, on the native and the chat path alike, so a request
  fits whichever decision model the person picks. Instructions share the
  label bound. Before this, Gamma had stricter bounds of its own, with no
  reason: 1,024 characters a label, 200,000 a text, 256 messages, 128 parts.
- **The `input_json` bounds are published, not checked.** A native provider
  refuses past them, and a chat model has no such bound.
- **12,000,000 characters a whole request**, serialized, for
  `/api/ai/decisions` alone: it reads a request from a network body, which
  the server holds in memory while it checks it. An extension's request,
  already in memory, has no total.
- **PNG, JPEG, GIF and WebP, and 10,000,000 characters an image.** OpenAI and
  Anthropic list these four formats inline, and Anthropic takes at most
  10 MB of base64 an image. The protocol's own image bound is far above it.
  An extension's picture is measured as it is sent, after scaling, so a
  larger photo passes when its scaled copy fits.
- **1,568 pixels on the long side** for an extension's pictures, as the
  chat scales its own: every provider scales down past it. A part with
  `"detail": "original"` is sent as it is.
