// API v2 supplies React, icons and services. This is a plain browser
// module. A clone is ready to open without bundling or installing packages.
const words = (value) => value.split(/[,，\n]/).map((v) => v.trim()).filter(Boolean);
const fields = ["categories", "topics", "authors", "exclude"];

function preferences({ React, icons, state, save, busy, text, onReload, onCancel, onDone }) {
  const h = React.createElement;
  const current = () => ({
    revision: state.revision,
    ...Object.fromEntries(fields.map((key) => [key, state.settings[key].join(", ")])),
    notify: !!state.daily, daily: state.daily || "08:00", zone: state.zone,
  });
  const [draft, edit] = React.useState(current);
  const changed = draft.revision !== state.revision;
  const set = (key, value) => edit((prev) => ({ ...prev, [key]: value }));
  const input = (key, label, placeholder, hint) => h("label", { className: "daField" },
    h("span", null, label),
    h("input", { value: draft[key], placeholder, required: key === "categories", disabled: busy,
      spellCheck: false, onChange: (event) => set(key, event.target.value) }),
    hint && h("small", null, hint));
  const submit = async (event) => {
    event.preventDefault();
    if (changed || busy) return;
    const settings = Object.fromEntries(fields.map((key) => [key, words(draft[key])]));
    if (await save({ settings, zone: draft.zone.trim(), daily: draft.notify ? draft.daily : "", revision: draft.revision })) onDone();
  };

  return h("form", { className: "daPreferences", onSubmit: submit },
    h("div", { className: "daScroll" },
      h("h2", null, text("What do you want to follow?", "你想关注什么？")),
      h("p", { className: "daSubtitle" }, text("Start with arXiv categories. Add authors or keywords to narrow your picks.",
        "先选择 arXiv 分类，再用作者或关键词筛选论文。")),
      input("categories", text("arXiv categories", "arXiv 分类"), "quant-ph, cs.LG",
        text("Separate entries with commas. You can follow up to ten categories.", "用逗号分隔，最多关注十个分类。")),
      input("topics", text("Keywords", "关键词"), "optical tweezers, Rydberg atoms",
        text("A phrase can match the title or abstract.", "在标题或摘要中查找短语。")),
      h("div", { className: "daPair" },
        input("authors", text("Followed authors", "关注的作者"), "Ada Lovelace, A. Einstein",
          text("Papers by these authors appear first.", "优先显示这些作者的论文。")),
        input("exclude", text("Muted phrases", "屏蔽短语"), "review, survey",
          text("Skip papers containing these phrases.", "忽略包含这些短语的论文。"))),
      h("div", { className: "daDelivery" },
        h("label", { className: "daSwitch" }, h(icons.Clock, { size: 18 }),
          h("span", null, text("Daily Inbox reminder", "每日收件箱提醒")),
          h("span", { className: "switch" },
            h("input", { type: "checkbox", checked: draft.notify, disabled: busy,
              onChange: (event) => set("notify", event.target.checked) }),
            h("span", { className: "switchTrack" }))),
        h("small", null, text("Gamma checks for new matches while the server is running, even with this tab closed.",
          "服务器运行时，Gamma 会每天检查新论文，关闭标签页后也可以。")),
        draft.notify && h("div", { className: "daTimes" },
          h("label", { className: "daField" }, h("span", null, text("Time", "时间")),
            h("input", { type: "time", required: true, value: draft.daily, disabled: busy,
              onChange: (event) => set("daily", event.target.value) })),
          input("zone", text("Time zone", "时区"), "America/Los_Angeles")))),
    h("footer", null,
      onCancel && h("button", { className: "uiBtn", type: "button", disabled: busy, onClick: onCancel }, text("Cancel", "取消")),
      changed && !busy && h("span", { role: "alert" }, text("Preferences changed elsewhere.", "偏好设置已在别处更改。")),
      changed && !busy ? h("button", { key: "reload", className: "uiBtn", type: "button", onClick: () => { edit(current()); onReload(); } },
        text("Reload preferences", "重新加载偏好设置"))
      : h("button", { className: "uiBtn primary", disabled: busy, type: "submit" },
        h(icons.Search, null), state.edition ? text("Save and refresh", "保存并刷新") : text("Find papers", "查找论文"))));
}

function Paper({ paper, index, React, icons, text, importPdf }) {
  const h = React.createElement;
  const url = "https://arxiv.org/abs/" + paper.id;
  const link = { href: url, target: "_blank", rel: "noopener noreferrer" };
  const reasons = [...paper.followed, ...paper.matches];
  const [expanded, setExpanded] = React.useState(false);
  const names = paper.authors.slice(0, expanded ? 20 : 5);
  const more = paper.authorCount - names.length;
  return h("article", { className: "daPaper" },
    h("span", { className: "daNumber", "aria-hidden": true }, String(index + 1).padStart(2, "0")),
    h("div", null,
      h("div", { className: "daTags" },
        h("span", null, paper.categories[0]),
        ...reasons.map((reason, i) => h("span", { key: i, className: "daReason" }, reason))),
      h("h3", null, h("a", link, paper.title)),
      h("p", { className: "daAuthors" }, names.join(", "),
        more > 0 && (!expanded ? h("button", { className: "daLink", onClick: () => setExpanded(true) },
          text(" +" + more + " more", " 另有 " + more + " 人")) : " …")),
      h("div", { className: "daActions" },
        h("button", { className: "daLink", "aria-expanded": expanded, onClick: () => setExpanded(!expanded) },
          text("Abstract", "摘要"), h(icons.ChevronDown, { size: 14 })),
        h("a", { ...link, className: "daLink" }, "arXiv", h(icons.ExternalLink, { size: 14 })),
        importPdf && h("button", { className: "uiBtn sm", onClick: () => importPdf(url) },
          h(icons.Plus, { size: 14 }), text("Add to library", "添加到文库"))),
      expanded && h("p", { className: "daAbstract" }, paper.abstract)));
}

function readingList({ React, icons, text, locale, state, busy, run, edit, selectDay, importPdf }) {
  const h = React.createElement;
  const { day, updated, data } = state.edition;
  const [query, setQuery] = React.useState("");
  const term = query.trim().toLowerCase();
  const papers = data.papers.filter((paper) =>
    [paper.title, ...paper.authors, paper.abstract, ...paper.categories].join("\n").toLowerCase().includes(term));
  const date = (value) => new Date(value + "T12:00:00").toLocaleDateString(locale,
    { month: "long", day: "numeric", year: "numeric" });
  const checked = new Date(updated).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  const count = data.papers.length;
  return h(React.Fragment, null,
    h("div", { className: "daToolbar" },
      h("label", { className: "daDate" }, h(icons.Calendar, null), date(day), h(icons.ChevronDown, { size: 14 }),
        h("select", { "aria-label": text("Edition", "日期"), tabIndex: 0, value: day, disabled: busy,
          onChange: (event) => selectDay(event.target.value) },
        ...state.days.map((value) => h("option", { value, key: value }, date(value))))),
      h("button", { className: "uiBtn sm", disabled: busy, onClick: run },
        h(icons.Refresh, { size: 14 }), text("Refresh", "刷新")),
      h("button", { className: "uiBtn sm", disabled: busy, onClick: edit },
        h(icons.Sliders, { size: 14 }), text("Preferences", "偏好设置"))),
    h("div", { className: "daScroll", key: day },
      h("div", { className: "daOverview" },
        h("div", null,
          h("h2", null, text(count === 1 ? "1 paper" : count + " papers", count + " 篇论文")),
          h("p", { className: "daSubtitle" }, text("From " + data.scanned + " new submissions · Checked " + checked,
            "来自 " + data.scanned + " 篇新投稿 · " + checked + " 更新"))),
        count > 0 && h("label", { className: "daSearch" }, h(icons.Search, { size: 14 }),
          h("input", { type: "search", placeholder: text("Filter this list", "筛选论文"),
            "aria-label": text("Filter this list", "筛选论文"), value: query, onChange: (event) => setQuery(event.target.value) }))),
      data.capped && h("p", { className: "daNote" }, text("The feed reached arXiv’s limit. Try fewer categories.",
        "订阅源已达到 arXiv 上限，请减少分类。")),
      data.matched > count && h("p", { className: "daNote" }, text("Showing the first " + count + " of " + data.matched + " matches.",
        "共匹配 " + data.matched + " 篇，显示前 " + count + " 篇。")),
      !papers.length && h("div", { className: "daEmpty" }, h(icons.Book, { size: 24 }),
        h("h3", null, count ? text("No papers match this filter", "没有符合筛选条件的论文") :
          text("No new matches", "没有新匹配")),
        h("p", null, count ? text("Try a shorter phrase.", "请尝试更短的关键词。") :
          text("Try another topic or check the next arXiv announcement.", "请尝试其他主题，或等待 arXiv 的下次更新。"))),
      ...papers.map((paper, index) => h(Paper, { key: paper.id, React, icons, paper, index, importPdf, text }))),
    h("footer", null,
      h(icons.Clock, { size: 14 }),
      h("span", null, state.daily ? text("Daily at ", "每天 ") + state.daily + " · " + state.zone :
        text("Daily reminder off", "每日提醒已关闭")),
      h("a", { href: "https://arxiv.org/", className: "daLink", target: "_blank", rel: "noopener noreferrer" },
        text("Powered by arXiv", "数据来自 arXiv"), h(icons.ExternalLink, { size: 14 }))));
}

export default function DailyArxiv({ React, gamma, state, busy, navigation, locale, icons, visible }) {
  const h = React.createElement;
  const text = (en, zh) => locale.startsWith("zh") ? zh : en;
  const [editing, edit] = React.useState(false);
  const [selected, select] = React.useState(navigation?.target || "");
  const [history, setHistory] = React.useState(null);
  const [attempt, retry] = React.useReducer((value) => value + 1, 0);
  const [error, setError] = React.useState("");
  const [pending, setPending] = React.useState(false);
  React.useEffect(() => {
    if (navigation?.target) {
      select(navigation.target);
      edit(false);
    }
  }, [navigation]);

  React.useEffect(() => {
    if (!visible) return;
    let current = true;
    async function load() {
      const entries = (await gamma.storage.list()).filter(({ key }) => /^\d{4}-\d{2}-\d{2}$/.test(key)).reverse();
      const found = entries.find((entry) => entry.key === selected);
      const entry = found || entries[0];
      const data = entry && await gamma.storage.get(entry.key);
      if (!current) return;
      setHistory({ days: entries.map(({ key }) => key),
        edition: data ? { day: entry.key, updated: entry.updated, data } : null });
      setError(selected && !found ? text("This list expired. Showing the latest one.", "该列表已过期，已显示最新列表。") : "");
    }
    load().catch((err) => { if (current) setError(err.message); });
    return () => { current = false; };
  }, [gamma.storage, selected, state.storageVersion, visible, locale, attempt]);

  async function refresh(config) {
    setPending(true);
    setError("");
    let saved = false;
    try {
      if (config) {
        const { settings, daily, zone, revision } = config;
        const [hour, minute] = daily.split(":").map(Number);
        const schedules = daily ? { refresh: [minute, hour, "*", "*", "*"].join(" ") } : {};
        await gamma.configure({ settings, zone, schedules }, { revision });
        saved = true;
      }
      await gamma.backend.call("refresh");
      select("");
      return true;
    } catch (err) {
      setError(err.message);
      return saved;
    } finally {
      setPending(false);
    }
  }
  const waiting = busy || pending || (!history && !error);
  const [minute, hour] = (state.schedules.refresh || "").split(" ");
  const daily = hour ? hour.padStart(2, "0") + ":" + minute.padStart(2, "0") : "";
  const props = { React, icons, locale, text, busy: waiting, state: { ...state, daily, ...history } };
  let view;
  if (editing || (!history?.edition && !state.running && history)) {
    view = h(preferences, { ...props, save: refresh, onReload: () => setError(""), onDone: () => edit(false),
      onCancel: history?.edition ? () => edit(false) : null });
  } else if (history?.edition) {
    view = h(readingList, { ...props, edit: () => edit(true), run: () => refresh(),
      selectDay: select, importPdf: gamma.workspace.importPdf });
  }
  return h("section", { className: "dailyArxiv", "aria-busy": waiting },
    error && h("div", { className: "daNote", role: "alert" }, error,
      !history && h("button", { className: "uiBtn sm", onClick: () => { setError(""); retry(); } },
        text("Try again", "重试"))),
    waiting && h("div", { className: "daWorking", role: "status" }, text("Checking arXiv…", "正在检查 arXiv…")), view);
}
