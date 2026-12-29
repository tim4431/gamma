// Covers what a tool in a tab needs from Gamma: settings two devices edit,
// a job, private storage, an Inbox link, an import and every view prop.
function Preferences({ React, icons, gamma, state, busy, done }) {
  const h = React.createElement;
  const current = () => ({ topic: state.settings.topic || "", revision: state.revision });
  const [draft, edit] = React.useState(current);
  const submit = async (event) => {
    event.preventDefault();
    await gamma.configure({ settings: { topic: draft.topic } }, { revision: draft.revision });
    await gamma.backend.call("find");
    done();
  };
  return h("form", { onSubmit: submit },
    h("label", null, "Topic ", h("input", { value: draft.topic, disabled: busy, onChange: (event) => edit({ ...draft, topic: event.target.value }) })),
    draft.revision !== state.revision && !busy
      ? h("button", { key: "reload", type: "button", className: "uiBtn", onClick: () => edit(current()) }, "Reload preferences")
      : h("button", { className: "uiBtn primary", disabled: busy }, h(icons.Search, null), "Find papers"));
}

export default function ReadingList({ React, icons, locale, visible, gamma, state, busy, navigation }) {
  const h = React.createElement;
  const [list, setList] = React.useState(null);
  const [day, setDay] = React.useState(navigation?.target || "");
  const [query, setQuery] = React.useState("");
  const [editing, setEditing] = React.useState(false);
  const [error, setError] = React.useState("");
  React.useEffect(() => { if (navigation?.target) setDay(navigation.target); }, [navigation]);
  React.useEffect(() => {
    if (!visible) return undefined;
    let alive = true;
    (async () => {
      const days = (await gamma.storage.list()).map((entry) => entry.key).reverse();
      const shown = days.includes(day) ? day : days[0];
      const papers = shown ? await gamma.storage.get(shown) : [];
      if (alive) setList({ days, day: shown, papers });
    })().catch((err) => { if (alive) setError(err.message); });
    return () => { alive = false; };
  }, [gamma, day, state.storageVersion, visible]);

  if (error) return h("p", { role: "alert" }, error);
  if (!list) return null;
  if (editing || !list.days.length) return h(Preferences, { React, icons, gamma, state, busy, done: () => setEditing(false) });
  const papers = list.papers.filter((paper) => paper.title.toLowerCase().includes(query.toLowerCase()));
  return h("section", { lang: new Intl.Locale(locale).language },
    h("select", { "aria-label": "Day", value: list.day, onChange: (event) => setDay(event.target.value) },
      list.days.map((value) => h("option", { key: value }, value))),
    h("input", { type: "search", "aria-label": "Filter", value: query, onChange: (event) => setQuery(event.target.value) }),
    h("button", { className: "uiBtn", onClick: () => setEditing(true) }, h(icons.Sliders, null), "Preferences"),
    papers.map((paper) => h("article", { key: paper.id }, h("h3", null, paper.title),
      h("button", { className: "uiBtn", onClick: () => gamma.workspace.importPdf("https://arxiv.org/abs/" + paper.id) }, "Add to library"))));
}
