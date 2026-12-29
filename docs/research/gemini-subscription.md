# Gemini with a Google AI subscription

Reviewed 2026-12-22. For interactive chat, use the subscriber's installed
Antigravity CLI over ACP. For a model in Gamma AI's own tool loop or a task
such as translation, use the existing Gemini API key connection.

## What Google supports

| Route | Who can use it in Gamma | Usage |
|---|---|---|
| [Antigravity CLI over ACP](https://antigravity.google/docs/ide/extensions/acp/) | The person signed in to Antigravity on their own computer | Their Antigravity allowance. Model availability and limits depend on the account. |
| [AI Studio key with Cloud credits](https://aistudio.google.com/docs/google-ai-plans) | Eligible Pro and Ultra primary subscribers can claim credits in AI Studio and link them to billing for a paid key. | Pro currently offers $10 per month. Ultra offers $40 or $100 depending on tier. Usage beyond the credits may incur charges. |
| [Google AI Ultra in other apps](https://aistudio.google.com/docs/google-ai-plan-in-other-apps) | A limited pilot through January 9, 2027. Gamma is absent from Google's list. | A separate Ultra allowance for approved apps. Google explicitly distinguishes an ACP client such as T3 Code. |
| [Gemini CLI and Code Assist](https://developers.google.com/gemini-code-assist/docs/deprecations/code-assist-individuals) | Individual, Pro and Ultra sign-in ended June 18, 2026. [Gemini CLI terms](https://geminicli.com/docs/resources/tos-privacy/) also restrict third-party OAuth reuse. | The previous sign-in cannot deliver a personal subscription. |

[Section 6 of Google's terms](https://antigravity.google/terms/) permits a
third-party interface around the unchanged Antigravity runtime, including
custom agents and MCP integrations. It prohibits direct use of its tokens,
raw inference proxying and sharing a personal entitlement. The vendor's
[notes app example](https://github.com/google-antigravity/antigravity-cli/issues/1505)
and [FAQ](https://antigravity.google/docs/faq/) give context. Antigravity
runs the agent loop and controls authentication. Gamma identifies itself,
renders the conversation, supplies scoped tools and enforces its own
permissions. The owner can use the agent through their linked computers.
A co-author cannot borrow it.

## Setup and data

1. Install the [official CLI](https://antigravity.google/download/) on
   the computer running Gamma Desktop. Check `agy --version`.
2. In **Settings → AI → Local agents**, choose **Sign in with Google** by
   Antigravity. Confirm in the desktop window and select the account and
   plan in Google's flow. A CLI sign-in already in the OS keyring may
   be recognized automatically.
3. Turn on Antigravity separately. In the chat header choose Antigravity
   and a Gemini model offered by the CLI. Check limits with `agy usage`
   for the same account. The desktop app never calls an internal quota API.

The CLI can receive message content, attachments, names of files in the
working folder and the results of allowed tools. [Google's data settings
and terms](https://antigravity.google/terms/) cover review and model
improvement for personal accounts. Check those settings before sending
private material.

[Schema 76](../dev/migrations.md) removes the retired provider entries
and their tokens from active settings. Historical backups may retain
them. The migration makes no Google calls and cannot revoke a grant.
An old task selection may need a replacement model. Existing API keys
and usage history stay in place.

## What the CLI did in testing

The project's Linux tests with `agy` 1.6.2 informed several implementation
choices. These observations are version-specific.

- A session could start MCP servers from a folder's `.agents/mcp_config.json`
  or a parent directory up to the repository root. Gamma starts the CLI
  in a clean directory with its own repository boundary, then gives the
  agent the working folder in the prompt.
- A resumed session kept its original tools. Gamma checks permissions on
  every request, including after the user changes a setting. A refusal
  could end the prompt silently. Gamma explains the denial at most once.
- An MCP call timed out after 180 seconds. Gamma gives the user 170 seconds
  to answer a Gamma tool request, reserving ten seconds for the result.
  Native command approvals use a separate ACP exchange.
- An SSH environment could switch the CLI from the system keyring to
  file-backed credentials. A terminal's account and quota may differ
  from Gamma's. Login and readiness use the same profile as chat.

## Evidence and limits

On Linux, an isolated CLI 1.6.3 returned ACP v1, `oauth-personal`, HTTP
MCP and session resume support at initialization. Both `session/list`
and `session/new` returned `-32000` while signed out. Only the explicit
desktop action sends `authenticate`. See the [driver notes](../dev/local_agents.md#antigravity)
for session handling and tool permissions.

The success path uses a subprocess fixture in tests. A paid Google
account, browser consent with Google, live quota consumption and native
keyrings on Windows and macOS still need end-to-end verification. For
future direct provider support, revisit Google's [partner program](https://aistudio.google.com/docs/google-ai-ultra-coding-agent-interest).
