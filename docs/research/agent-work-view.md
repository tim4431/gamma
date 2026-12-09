# What a turn shows of a computer agent's work

How the chat should show what Codex or Claude Code did in a turn on this
computer: what the coding agents' own apps show of each step, what the two
CLIs tell a program that drives them, what Gamma showed, what was built,
and what is worth building next. Surveyed December 2026, against codex-cli
0.172.0 and Claude Code 2.1.335 on the development machine. The mechanics
as built are in [dev/local_agents.md](../dev/local_agents.md) ("What a step
keeps", "The client").

## What Gamma showed

A computer agent's turn is drawn by the chat's own transcript, as Gamma
AI's reply is: one steps pill from the turn's start to its end, unfolding
to a chip a step. Gamma AI's chips unfold to the raw call and its output;
a computer agent's did not. Its stored step was `{id, kind, status, path |
program | tool}` (`runner.step_of`): a command was its program's name
("Ran latexmk"), an edit its path, a search "Searched the sources". Both
drivers already handed the runner the whole command line and its output,
and Codex its exit code, its time and each file's diff; the runner kept
none of it. The person could not see what ran, what it printed, why a step
failed, or what an edit did outside a synced folder of this server (where
the turn's card has no reviewed diff: an offered directory, one of its
own, another server's page).

## How the agents' own apps show a step

- **Codex's terminal UI** draws each command as a cell, *Ran* with the
  command line and the first lines of its output under it (the rest
  counted, *… +12 lines*), a failure marked. Read-only commands (a `cat`,
  an `rg`, an `ls`, a `sed -n`) fold into one *Explored* cell that lists
  what they read, searched and listed, from Codex's own parsing of the
  command (the `commandActions` the app-server sends, below). A patch is
  *Edited path (+N −M)* over its coloured diff. The plan tool draws a
  checklist that ticks as the steps are done, and the status line says how
  much of the context is left.
- **Codex's editor extension and desktop app** draw the same steps as rows
  that open: a command's row to its output, an edit's to its diff, and the
  turn's changes together for review.
- **Claude Code's terminal UI** draws a call as `Bash(command)` with the
  first lines of its result under it (*… +N lines*, the transcript view
  showing all), an edit as `Update(path)` with its diff and *Updated path
  with N additions and M removals*, the to-do list (its TodoWrite tool) as
  a checklist, and its thinking folded. `/context` and `/cost` say what the
  session used.
- **Cursor's agent, Copilot's agent mode, Zed's agent panel** each draw a
  terminal call as a card with the command (editable before it runs where
  it asks) and its output, an edit as a diff with Keep or Undo per file or
  hunk, and, in Cursor and Copilot, a checkpoint to go back to.

What they share: a step is one row, folded; a command opens to its exact
line, its output and how it ended; an edit to its lines out and in,
counted; exploration is folded; a plan is a checklist; and the context
used is in view. None hides a step's raw output from its own user.

## What the CLIs tell a program

Codex's app-server, read from its own schema (`codex app-server
generate-json-schema`, 0.172.0):

- a `commandExecution` item: `command`, `cwd`, `aggregatedOutput`,
  `exitCode` and `durationMs` (each null until it ends, `aggregatedOutput`
  null for a declined one), `commandActions` (`read` with a path,
  `listFiles`, `search` with a query and a path, `unknown`), `source`
  (`agent`, `userShell`, …); `item/commandExecution/outputDelta` streams
  its output as it runs (Gamma opts out of it in `initialize`);
- a `fileChange` item: `changes: [{path, kind: add | delete | update
  (move_path), diff}]`, an update's `diff` its hunks, an add's the file's
  text; `turn/diff/updated` the turn's whole diff;
- `turn/plan/updated` `{explanation, plan: [{step, status: pending |
  inProgress | completed}]}`; `reasoning` items with their `summary`;
- `thread/tokenUsage/updated` `{total, last: {inputTokens,
  cachedInputTokens, outputTokens, reasoningOutputTokens}, modelContextWindow}`;
  `account/rateLimits/updated`, and the requests `account/rateLimits/read`,
  `thread/compact/start`, `thread/revert`, `thread/fork` and `review/start`.

Claude Code's stream-json (2.1.335): an `assistant` line's `tool_use`
block carries the tool's whole input (Bash's `command`, `description`,
`timeout`; Edit's `old_string` and `new_string`; MultiEdit's `edits`;
Write's `content`; Grep's and Glob's `pattern`; TodoWrite's `todos`), a
`user` line's `tool_result` its output (`is_error` for a failure, no exit
code), the session's records a `toolUseResult` beside it (Bash's `stdout`,
`stderr`, `interrupted`, `returnCodeInterpretation`; an edit's
`structuredPatch` and `originalFile`), and the `result` its usage and
`total_cost_usd`. A turn's `--tools` named Read, Edit, Write, Glob and
Grep (and Bash where it may ask), so it had no TodoWrite and no to-do list
(it names TodoWrite now: "The plan, built after").

## What was built

Each step keeps what it did beside its words, and its chip unfolds to it
(dev/local_agents.md "What a step keeps", "The client"):

- a command: its line (the one a shell wrapper runs, with the shell named:
  Codex runs every command through PowerShell on Windows), the folder it
  ran in where that is not the directory, its exit code (Codex) and time,
  and its output's end, drawn as a reply's code block with Copy over a
  terminal's box;
- an edit: its rows of lines out and in, counted beside the chip (Codex's
  change's own hunks; Claude Code's Edit and MultiEdit diffed from their
  input with three lines of context, a Write's text whole and uncounted);
- a search: its pattern.

What decided the shape:

- **The conversation's rules hold for the new texts.** It keeps no
  directory of this computer's beyond the folder and the home (a program
  run by its path reads `…\latexmk.exe`), so the existing check that the
  vault's directory is named nowhere in it still passes. A secret of the
  agent's environment (a variable named for a key, a token, a password; a
  proxy's sign-in; the turn's own token) is masked, from the very
  environment the CLI is handed, before anything is cut, and line by line
  too, so a diff's `+` rows cannot carry a key of several lines. The log's
  precise credential rules run over them as well, not its key=value and
  long-run ones, which would hide code in a diff and every git hash.
- **A message is written whole as its turn goes and read whole at every
  poll**, so the texts are bounded: an output's last 4,000 characters, a
  diff's first 4,000, and 48,000 a message for its newest steps.
- **What another server learns stays what it learned.** A far turn's steps
  carry what they did as its words do, but a step an ask held keeps its
  words alone where that server answers no asks: what was asked is never
  its to learn.
- **A session opened from a terminal keeps its steps' words alone**: what
  its commands printed held that terminal's secrets, which Gamma does not
  know.
- The help: a topic of its own (*What your agent did*, with a clip of a
  command opening), a user guide section, and a guide section on what each
  failure says and what to do.

The plan was reviewed by GPT-6 Astra before it was built. Masking before
any cut, the secrets taken from the environment the CLI is actually
handed, a session's words alone, Codex's null output read as none (so a
refusal Gamma wrote stays), a Write shown as written rather than counted,
three lines of context, one file's diff read without headers and a
search's pattern exported as code came from that review; its proposals to
list past 200 steps and to widen the path rule were declined.

**The plan, built after.** The first of the ranked steps below is built,
for every agent of the chat rather than the computer's alone (dev/ai.md
"The plan"): a checklist under the steps pill, one shape `[{text,
status}]` for Codex's `turn/plan/updated`, Claude Code's TodoWrite (with
its Tasks tools off, `CLAUDE_CODE_ENABLE_TASKS=0`, which would stand in its
place) and Gamma AI's own `update_plan`, a tool of the chat's that changes
nothing and that the loop answers itself. Open while the reply runs, the
step under way spinning; folded to *Plan · 3 of 4 done* once it ends. Its
review (GPT-6 Astra) moved the masking before the cut, made the plan's
reading total over any JSON, named update_plan among the prompt's tools,
asked for an explicit capability from the client (`shows_plan`), took a
round that only kept the plan off the round budget, and took a TodoWrite
list only once its result accepted it. Tokens and context (2) and plan
limits (6) are declined: the chat shows no rate limits or token meters.

**A running command's output, built after** (3 below; dev/local_agents.md
"A running command's output"). While Codex's command runs, its open step
shows what it has printed so far, growing as it prints. The pieces
(`outputDelta`, which a turn with `stream` no longer opts out of) stay in
the runner's memory as a terminal leaves them, and the open detail reads
them from a route of its own every second: the message is written whole
under the pages database's write lock, so nothing of it is written while
the command prints. Its review (GPT-6 Astra) asked for the line still
coming to wait for its end (a secret half arrived in it is no secret the
masking knows yet), for each line to be rendered as it ends so a progress
bar never pushes the lines before it out of the bound, for a command a
Stop cut off to keep what it printed, for the route to read no
conversation, for a deadline on each read, and for the output to hold
still while its reader scrolls up in it; its proposal to bound the CLI's
line queue at the reader thread was declined (the runner takes a piece in
constant time and writes nothing for it).

**A command that only explored, and the turn's time, built after** (4 and 5
below; dev/local_agents.md "What a step keeps", "How long it worked").
A command Codex parses into reads, listings and searches alone reads as what
it did, *Read main.tex, refs.bib*, counted so in the steps' summary and still
opening to the command; nothing is folded into one row and Gamma parses no
command itself. The check the item asked for, one read-only turn of
codex-cli 0.172.0 on Windows: through PowerShell, `Get-Content notes.txt`
parsed as a read (its absolute path), while `Get-ChildItem`,
`Select-String`, and `ls`, `cat`, `rg` inside PowerShell all parsed as
`unknown`; on macOS and Linux Codex parses the shell's own commands. So on
Windows most commands read as *Ran …* still, and what Codex learns to parse
reaches the chat by itself. Every reply, Gamma AI's and a computer agent's,
says in its foot how long it worked from 10 s up, after its model, *· 1 min 12 s*
(*Worked for 1 min 12 s* on hover), the
time measured where the turn runs. Their review (GPT-6 Astra) had the
explored paths masked as the command is and read against the command's own
folder, the export keep its Markdown safety, a command's newest parse
replace what its start said, the explorations count in the message's
budget, the reads of one command each counted, and neither new field ever
refuse another server's write; a turn ended elsewhere keeps no time.

## Next, ranked

1. ~~**The agent's plan as a checklist**~~, built (above).
2. ~~**The turn's tokens and context in the reply's foot**: Codex's
   `tokenUsage` (the `last` reports of the turn summed, `modelContextWindow`
   for *34% of the context*), Claude Code's `result` usage. The foot already
   draws Gamma AI's `UsageLine` from `{input, output, cache_read}`; a
   subscription shows tokens, never dollars~~: declined with plan limits,
   since the UI shows no token meters.
3. ~~**A running command's output**~~, built (above). Claude Code's
   stream gives a call's result only at its end, so its commands show
   theirs then.
4. ~~**Codex's exploration folded**~~, built as its words (above), not
   folded into one row.
5. ~~**The turn's time**~~, built (above).
6. ~~**Plan limits**~~ (Codex's `account/rateLimits/read` beside ChatGPT's in
   Settings → AI → Usage › Plans): declined, the UI shows no limits or
   meters.
7. **A notice when a long turn ends** while the window is in the
   background, through the desktop shell. Small to medium.
8. **Reasoning summaries** as a folded row (Codex's `reasoning` items,
   Claude Code's thinking blocks). Medium; the plan is there now.
9. **Rewind a turn** (Codex's `thread/revert`, Claude Code's checkpoints):
   large, and the file review's Undo covers a work folder's files already.

## Still open

- The ranked list above, 7–9.
- Several explored commands in one row, as Codex's *Explored* cell; and
  PowerShell's commands worded where Codex parses them as `unknown`.
- A running command's output on another server's chat (a turn this
  computer runs for it, or one another computer runs): that server would
  ask the computer over its channel per read; it shows the output once
  the command ends.
- A plan's explanation (Codex's `explanation`, Claude Code's `activeForm`
  wording), which the list does not show.
- A path that starts with a digit or a letter outside Latin, or has a
  space and no quotes, is kept as it is, as in the reply's words; a secret
  a command read from a file shows unless it has a known shape.
- Whether the details are worth keeping for a step past the message's
  budget in a side store, read when its chip opens.
- A move's destination, which no step names.
