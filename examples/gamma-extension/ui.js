// One handler for the palette and the view. It needs no server action.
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
  const [digest, setDigest] = React.useState(null);
  const [error, setError] = React.useState("");
  // The assistant and other windows write too. Read again after each write.
  React.useEffect(() => {
    let alive = true;
    Promise.all([gamma.storage.get("count"), gamma.storage.get("digest")]).then(([value, written]) => {
      if (!alive) return;
      setCount(value ?? state.settings.count ?? 0);
      setDigest(written);
    }).catch((err) => { if (alive) setError(err.message); });
    return () => { alive = false; };
  }, [gamma, state.storageVersion, state.settings.count]);

  const button = (text, run, more) => h("button", { className: "uiBtn", ...more, onClick: async () => {
    setError("");
    try { await run(); }
    catch (err) { setError(err.message); }
  } }, text);

  return h("section", { className: "readingCount" },
    h("h2", null, count === null ? "…" : count === 1 ? "1 page read" : count + " pages read"),
    error && h("p", { role: "alert" }, error),
    viewId === "summary"
      ? h(React.Fragment, null,
        digest && h("p", null, digest.text),
        digest?.note && h("small", null, digest.note),
        // A background action. The new digest arrives with the next storageVersion.
        button("Write a digest", () => gamma.backend.call("digest"), { disabled: busy }),
        // An app older than the server has no gamma.permissions.
        !state.permissions?.ai && gamma.permissions
          && button("Use my AI for the digest", () => gamma.permissions.request("ai")),
        button("Done", close))
      : h(React.Fragment, null,
        button("I finished a page", () => gamma.commands.execute("increment"), { className: "uiBtn primary", disabled: busy }),
        button("Show summary", () => gamma.views.open("summary"))));
}
