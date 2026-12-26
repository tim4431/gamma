# Decision models

Reviewed 2026-12-26 for [Gamma's decision API](../dev/ai.md#decisions).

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
