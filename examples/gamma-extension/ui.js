/** @typedef {{ day: string, text: string, note: string }} Digest */
/** @typedef {{ count: number, digest: Digest, pages: { title: string, day: string }[] }} Stored */
/** @typedef {import("./gamma").ViewProps<Stored, { count?: number }>} ReadingView */

// The palette and the dock share both handlers. Only record calls Python.
export const commands = {
  /** @param {ReadingView["gamma"]} gamma */
  async increment(gamma) {
    // Keep counts from the first version, which used settings.
    const before = await gamma.getState();
    const count = (await gamma.storage.get("count")) ?? before.settings.count ?? 0;
    await gamma.storage.set("count", count + 1, before);
  },
  /** @param {ReadingView["gamma"]} gamma */
  async record(gamma) {
    // An older client can still count pages and open the summary.
    if (!gamma.ui) return gamma.showMessage("Update Gamma to enter a title here.");
    const title = await gamma.ui.prompt({ title: "Count a page", label: "Page title", required: true, confirmLabel: "Count" });
    if (title === null) return;
    await gamma.backend.call("count", { title });
    gamma.ui.message({ level: "success", text: "Page counted",
      action: { label: "Show summary", run: () => gamma.views.open("summary") } });
  },
};

/** @param {ReadingView} props */
export default function ReadingCount({ React, gamma, ui, viewId, state, busy, close }) {
  const h = React.createElement;
  const { permissions } = gamma;
  const [count, setCount] = React.useState(/** @type {number | null} */ (null));
  const [digest, setDigest] = React.useState(/** @type {Digest | null | undefined} */ (null));
  const [papers, setPapers] = React.useState(/** @type {number | null} */ (null));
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

  // New in API 2.2, so this package still opens without it.
  React.useEffect(() => {
    let alive = true;
    gamma.workspace.papers?.().then((list) => { if (alive) setPapers(list.length); }, () => {});
    return () => { alive = false; };
  }, [gamma]);

  /**
   * @param {string} text
   * @param {() => unknown} run
   * @param {import("react").ButtonHTMLAttributes<HTMLButtonElement>} [more]
   */
  const button = (text, run, more) => h("button", { className: "uiBtn", ...more, onClick: async () => {
    setError("");
    try { await run(); }
    catch (err) { setError(/** @type {Error} */ (err).message); }
  } }, text);

  return h("section", { className: "readingCount" },
    h("h2", null, count === null ? "…" : count === 1 ? "1 page read" : count + " pages read"),
    error && h("p", { role: "alert" }, error),
    viewId === "summary"
      ? h(React.Fragment, null,
        papers !== null && h("p", null, papers === 1 ? "1 paper in this library" : papers + " papers in this library"),
        digest && h("p", null, digest.text),
        digest?.note && h("small", null, digest.note),
        // A background action. The new digest arrives with the next storageVersion.
        button("Write a digest", () => gamma.backend.call("digest"), { disabled: busy }),
        // An app older than the server has no gamma.permissions.
        !state.permissions?.ai && permissions
          && button("Use my AI for the digest", () => permissions.request("ai")),
        button("Done", close))
      : h(React.Fragment, null,
        button("I finished a page", () => gamma.commands.execute("increment"), { className: "uiBtn primary", disabled: busy }),
        ui && h(ui.AsyncButton, { run: () => gamma.commands.execute("record"), disabled: busy }, "Count with a title…"),
        button("Show summary", () => gamma.views.open("summary"))));
}
