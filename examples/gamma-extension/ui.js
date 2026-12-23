// One handler for the palette and the view. No server module, build or job.
export const commands = {
  async increment(gamma) {
    // Keep counts from the first version, which used settings.
    const before = await gamma.getState();
    const count = (await gamma.storage.get("count")) ?? before.settings.count ?? 0;
    await gamma.storage.set("count", count + 1, before);
  },
};

export default function ReadingCount({ React, gamma, viewId, state, busy, close }) {
  const h = React.createElement;
  const [count, setCount] = React.useState(null);
  const [error, setError] = React.useState("");
  React.useEffect(() => {
    let alive = true;
    gamma.storage.get("count").then((value) => {
      if (alive) setCount(value ?? state.settings.count ?? 0);
    }).catch((err) => { if (alive) setError(err.message); });
    return () => { alive = false; };
  }, [gamma, state.storageVersion, state.settings.count]);

  async function increment() {
    setError("");
    try { await gamma.commands.execute("increment"); }
    catch (err) { setError(err.message); }
  }

  return h("section", { className: "readingCount" },
    h("h2", null, count === null ? "…" : count === 1 ? "1 page read" : count + " pages read"),
    error && h("p", { role: "alert" }, error),
    viewId === "summary"
      ? h("button", { className: "uiBtn", onClick: close }, "Done")
      : h(React.Fragment, null,
        h("button", { className: "uiBtn primary", disabled: busy, onClick: increment }, "I finished a page"),
        h("button", { className: "uiBtn", onClick: () => gamma.views.open("summary") }, "Show summary")));
}
