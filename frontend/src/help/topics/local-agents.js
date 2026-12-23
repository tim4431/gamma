// Help topic "Agents on your computer" (docs/dev/help.md "Topics";
// docs/dev/local_agents.md): Codex, Claude Code or Antigravity on this
// computer, talked to in the chat (agent-chat, also the welcome deck's last slide), what it asks
// before it runs more (agent-ask), and turning it on in Settings › Local
// agents (agent-setup), with the directories offered there for a chat
// whose page is in no synced folder. Each step's beat is an index into its clip's
// data-beats. Local agents shipped in v0.3.19, so no `since`.
import { T } from "../../shared/i18n/i18n.js";
import { TITLES } from "../titles.js";

export default {
  id: "local-agents",
  group: "ai",
  ...TITLES["local-agents"],
  keywords: T("Codex, Claude Code, Antigravity, Gemini, Google AI, subscription, agy, agent, local agent, coding agent, CLI, this computer, desktop, sandbox, Ask first, Sandbox only, approval, allow, permission, run a command, build, latexmk, edit files, Continue in a terminal, Manage agents, directory"),
  needs: [
    { text: T("The Gamma desktop app"), fact: "desktop", fix: { url: "https://gammapdf.com/#download" } },
    { text: T("Codex, Claude Code or Antigravity installed and signed in on this computer") },
    { text: T("For Gemini, install Antigravity CLI and sign in with Google in Local agents. Google may use personal accounts’ prompts to improve its products") },
  ],
  parts: [
    { clip: "agent-chat", title: T("Chat with your agent"),
      steps: [
        { beat: 0, text: T("Pick **Codex**, **Claude Code** or **Antigravity** in the chat's header") },
        { beat: 2, text: T("Ask in your own words, and send") },
        { beat: 3, text: T("It edits the files of your synced folder, on this computer") },
        { beat: 4, text: T("It sums up its steps, and lists the files it changed: open a step to see what it ran") },
      ] },
    { clip: "agent-ask", title: T("When it asks to run more"),
      steps: [
        { beat: 0, text: T("With **Ask first** on, it asks on a card before it runs more") },
        { beat: 1, text: T("Scroll a long command to its end: **Allow** waits until you've seen it all") },
        { beat: 3, text: T("**Allow once**, **Allow in this chat**, or **Don't allow** with a note") },
        { text: T("Open **Chat settings** to choose which Gamma tools this agent can use. Choose **Ask** to review each call.") },
      ] },
    { clip: "agent-setup", title: T("Turn an agent on"),
      steps: [
        { beat: 0, text: T("In **Settings › AI › Local agents**, turn on **Codex**, **Claude Code** or **Antigravity**") },
        { beat: 1, text: T("Review what the agent can do and confirm in the desktop app") },
        { beat: 2, text: T("Choose **Ask first** to review commands outside Codex's sandbox or any command from Claude Code or Antigravity") },
        { text: T("A chat outside any synced folder works in a directory you offer under **Directories**") },
      ] },
  ],
  show: {
    requires: { desktop: true },
    missing: T("Open Settings › Local agents in the desktop app, then press Show me again."),
    steps: [
      { anchor: "settings.localAgents", title: T("Turn an agent on here"),
        body: T("Choose **Ask first** to review commands, or keep the default limits.") },
    ],
  },
  settings: "local-agents",
  guide: "agents-on-your-computer",
  related: ["agent-steps", "synced-folders", "agent-comments", "ai-chat", "skills", "assistants"],
};
