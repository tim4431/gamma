// Help topic "AI chat" (docs/dev/help.md "Topics"): ask the open paper,
// a figure boxed into the question, the citations that answer it, and the
// plan a reply of several steps keeps under its steps (docs/dev/ai.md "The
// plan"). The steps' beats are chat-figure's, citation-jump's and
// chat-plan's data-beats.
import { T } from "../../shared/i18n/i18n.js";
import { TITLES } from "../titles.js";

export default {
  id: "ai-chat",
  group: "ai",
  ...TITLES["ai-chat"],
  keywords: T("AI, assistant, ask, question, answer, ChatGPT, Claude, GPT, Gemini, LLM, model, figure, region, screenshot, citation, source, quote, page, plan, checklist, to-do, progress"),
  needs: [
    { text: T("An AI service connected"), fact: "aiConfigured", fix: { settings: "ai-connections" } },
  ],
  parts: [
    { clip: "chat-figure", title: T("Ask about a figure"),
      steps: [
        { beat: 0, text: T("Hold {key:pdf.areaDrag} and drag a box around a figure") },
        { beat: 1, text: T("The box joins your next message as a picture") },
        { beat: 2, text: T("Click the message box and type your question") },
        { beat: 3, text: T("Send it: the answer cites the pages it read") },
      ] },
    { clip: "citation-jump", title: T("Follow a citation"),
      steps: [
        { beat: 0, text: T("Point at a citation to preview its quote") },
        { beat: 1, text: T("Click it, and the PDF opens at that page") },
        { beat: 2, text: T("The quoted lines are marked on the page") },
      ] },
    { clip: "chat-plan", title: T("Follow its plan"), since: "0.4.17",
      steps: [
        { beat: 0, text: T("For a task of several steps, the chat lists its plan under its steps") },
        { beat: 1, text: T("Each step ticks off as it is done; the one under way spins") },
        { beat: 2, text: T("When the reply ends, the plan folds to one row that opens it again") },
      ] },
  ],
  show: {
    missing: T("The chat isn't available here. Open a paper or your library, then press Show me again."),
    steps: [
      // no AI connected: the chat shows its setup card instead of a message box
      { anchor: "chat.setup", open: "app.toggleChat", placement: "left", requires: { aiConfigured: false },
        title: T("Connect an AI service to start"),
        body: T("Pick a service and add its key, or sign in with ChatGPT.") },
      { anchor: "chat.input", open: "app.toggleChat", placement: "top", requires: { aiConfigured: true },
        title: T("Ask here about the open paper"),
        body: T("Type **@** to bring in another paper, or **/** to run a skill."),
        scene: [{ type: "chat.input" }] },
      { anchor: "chat.model", placement: "top", optional: true, requires: { aiConfigured: true },
        title: T("Pick the model, its effort and speed"),
        scene: [{ click: "chat.model" }] },
    ],
  },
  settings: "chat-sending",
  guide: "ai-chat",
  related: ["library-agent", "skills", "ai-services"],
};
