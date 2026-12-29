// Asks for its permission from the click that needs it, and shows the
// failure of an action together with what the action saved before it, and
// which decision model picks a topic.
export default function ReadingDigest({ React, gamma, state, busy }) {
  const h = React.createElement;
  const [stored, setStored] = React.useState({});
  const [problem, setProblem] = React.useState("");
  const [topic, setTopic] = React.useState("");
  React.useEffect(() => {
    let alive = true;
    Promise.all(["pages", "tries", "digest"].map((name) => gamma.storage.get(name)))
      .then(([pages = [], tries = 0, digest = ""]) => { if (alive) setStored({ pages, tries, digest }); })
      .catch((err) => { if (alive) setProblem(err.message); });
    return () => { alive = false; };
  }, [gamma, state.storageVersion]);
  const button = (label, run) => h("button", { className: "uiBtn", disabled: busy, onClick: async () => {
    setProblem("");
    try { await run(); } catch (err) { setProblem(err.message); }
  } }, label);
  return h("section", null,
    h("p", null, state.permissions.ai ? "AI allowed" : "AI off"),
    h("p", null, `${stored.pages?.length ?? 0} pages, ${stored.tries ?? 0} tries`),
    h("p", null, stored.digest),
    state.ai?.decision?.model && h("p", null, "Decisions by " + state.ai.decision.model.label),
    topic && h("p", null, "Topic: " + topic),
    problem && h("p", { role: "alert" }, problem),
    button("Count a page", () => gamma.backend.call("count", { title: "Optical tweezers" })),
    button("Write a digest", async () => {
      if (await gamma.permissions.request("ai")) await gamma.backend.call("write");
      else setProblem("No digest without AI.");
    }),
    button("Write anyway", () => gamma.backend.call("write")),
    button("Pick a topic", async () => setTopic(await gamma.backend.call("pick"))),
    button("Ask about tweezers", () => gamma.chat.quote("**Optical tweezers**\n\nThey hold atoms with light.")),
    button("Ask about traps", () => gamma.chat.quote("**Ion traps**")),
    button("Ask about ten", () => { for (let i = 0; i < 10; i++) gamma.chat.quote("Page " + i); }));
}
