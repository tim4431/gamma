// Help topic "What your agent did" (docs/dev/help.md "Topics";
// docs/dev/local_agents.md "The client"): a computer agent's turn in the
// chat, its steps pill pressed open, a command's chip opened to what it
// ran, its exit code and its output (what it printed so far while it
// runs), an edit's to the lines it changed
// (agent-steps). Each step's beat is an index into its clip's data-beats;
// the edit's step has none (the clip opens the command).
import { T } from "../../shared/i18n/i18n.js";
import { TITLES } from "../titles.js";

export default {
  id: "agent-steps",
  group: "ai",
  ...TITLES["agent-steps"],
  keywords: T("Codex, Claude Code, Antigravity, agent, local agent, steps, command, ran, output, log, terminal, exit code, error, build, latexmk, diff, edit, changes, lines, search, pattern, copy, what it did, plan, to-do, checklist, running, live, progress"),
  since: "0.4.17",
  needs: [
    { text: T("Codex, Claude Code or Antigravity turned on in Local agents, in the desktop app") },
  ],
  parts: [
    { clip: "agent-steps", title: T("See what it ran"),
      steps: [
        { beat: 0, text: T("When a turn ends, press its steps under your message to list them") },
        { beat: 1, text: T("Open a command: the line it ran, with **Copy**, its exit code and its output, which grows while it runs") },
        { text: T("Open an edit: the lines it took out and the lines it put in") },
        { text: T("While it works, its plan ticks off under its steps (Codex's and Antigravity's plan, Claude Code's to-do list)") },
      ] },
  ],
  show: {
    missing: T("Open a chat with Codex, Claude Code or Antigravity that has a reply, then press Show me again."),
    steps: [
      { anchor: "chat.steps", placement: "top", title: T("Its steps are here"),
        body: T("Press them to list every step; a command or an edit opens to what it ran or changed.") },
    ],
  },
  guide: "what-it-did",
  related: ["local-agents", "agent-comments", "ai-chat"],
};
