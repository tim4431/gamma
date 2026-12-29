import React, { useLayoutEffect, useRef, useState } from "react";
import { SubDialog } from "../settings/DialogKit";
import { Segmented } from "../settings/SettingsKit";
import { t } from "../shared/i18n/i18n.js";
import { copyText } from "../shared/lib/utils";
import Boundary from "./Boundary";
import { ui } from "./viewControls";
import { binding, exampleSource, samples } from "./playgroundSamples.js";
import "./playground.css";

function Sample({ name, props }) {
  const [property, change] = binding(name);
  const [value, setValue] = useState(props[property]);
  const [last, show] = useState(null);
  const [schedule, save] = useState(props.state);
  const control = { ...props };
  if (property) {
    control[property] = value;
    control[change] = (next) => { setValue(next); show(next); };
  }
  if (name === "Field") control.children = <input className="aiKeyInput" />;
  if (name === "Button") control.onClick = () => show("onClick");
  if (name === "AsyncButton") control.run = async () => {
    await new Promise((resolve) => setTimeout(resolve, 600));
    show("run");
  };
  if (name === "Form" || name === "ActionForm") control.onSubmit = show;
  if (name === "ScheduleForm") {
    control.state = schedule;
    control.gamma = { configure: async (settings) => { save({ ...schedule, ...settings }); show(settings); } };
  }
  if (name === "Menu") control.items = props.items.map((item) => ({ ...item, onClick: () => show(item.label) }));
  return <>
    {React.createElement(ui[name], control)}
    {last !== null && <output className="extPlayResult">{JSON.stringify(last)}</output>}
  </>;
}

const initialCSS = "--layout-gutter: var(--space-4);";
const format = (value) => JSON.stringify(value, null, 2);

function Editor({ name, theme, phone, status }) {
  const [source, setSource] = useState(() => format(samples[name]));
  const [css, setCSS] = useState(initialCSS);
  const [mode, setMode] = useState("ready");
  const preview = useRef(null);
  const [copied, setCopied] = useState("");
  // CSS declarations belong to this wrapper only. Never add a stylesheet
  // to the rest of Settings, even while editing incomplete CSS.
  useLayoutEffect(() => { preview.current.style.cssText = css; }, [css]);
  let props, error;
  try {
    props = JSON.parse(source);
    if (!props || typeof props !== "object" || Array.isArray(props)) throw new Error(t("Expected a JSON object."));
  } catch (err) { error = err.message; }
  const snippet = error ? "" : exampleSource(name, props);
  const scenarios = [
    ["ready", t("Ready")], ["loading", t("Loading…")], ["empty", t("Empty")],
    ["network", t("Network error")], ["denied", t("Permission denied")],
  ];
  const retry = <ui.Button size="sm" onClick={() => setMode("ready")}>{t("Retry")}</ui.Button>;
  return <div className="extPlayGrid">
    <div className="extPlayColumn">
      <div className="extPlayRule">
        <strong>{t("Properties")}</strong>
        <ui.Button variant="ghost" size="sm" onClick={() => { setSource(format(samples[name])); setCSS(initialCSS); setMode("ready"); setCopied(""); }}>
          {t("Reset")}
        </ui.Button>
      </div>
      <ui.TextArea label="JSON" spellCheck={false} rows={9} value={source} error={error} onChange={(text) => { setSource(text); setCopied(""); }} />
      <ui.TextArea label={t("Preview CSS declarations")} spellCheck={false} rows={3} value={css} onChange={setCSS} />
      <ui.Select label={t("Simulate")} options={scenarios.map(([value, label]) => ({ value, label }))} value={mode} onChange={setMode} />
    </div>
    <div className="extPlayColumn">
      <div className="extPlayRule"><strong>{t("Preview")}</strong><code>{"ui." + name}</code></div>
      <div className="extPlayStage">
        <div className="extPlayFrame" data-theme={theme} data-scheme={theme} data-phone={phone || undefined}>
          <div ref={preview}>
            {mode === "loading" ? <ui.Spinner />
              : mode === "empty" ? <ui.EmptyState title={t("No results")} action={retry} />
              : mode !== "ready" ? <ui.Notice tone="error">{scenarios.find(([key]) => key === mode)[1]} {retry}</ui.Notice>
              : error ? <ui.Notice tone="error">{error}</ui.Notice>
              : <Boundary key={source} fallback={<ui.Notice tone="error">{t("Check the widget properties or reset the example.")}</ui.Notice>}>
                <Sample name={name} props={props} />
              </Boundary>}
          </div>
        </div>
      </div>
      <div className="extPlayRule">
        <strong>ui.js</strong>
        <ui.Button size="sm" disabled={!snippet} onClick={async () => {
          const ok = await copyText(snippet);
          if (ok) setCopied(snippet);
          else status(t("Copy failed—copy manually."));
        }}>{copied && copied === snippet ? t("Copied") : t("Copy code")}</ui.Button>
      </div>
      {name === "ScheduleForm" && <p className="reportModalHint">{t("Copied code uses your extension’s schedulable actions and current settings.")}</p>}
      <pre className="extPlayCode" tabIndex={0}><code>{snippet}</code></pre>
    </div>
  </div>;
}

export default function WidgetPlayground({ close, status }) {
  const [name, choose] = useState("Input");
  const [theme, setTheme] = useState(document.documentElement.dataset.scheme === "dark" ? "dark" : "light");
  const [phone, resize] = useState("desktop");
  return <SubDialog className="extPlay" title={t("Widget playground")} onClose={close}>
    <div className="extPlayTools">
      <ui.Select label={t("Widget")} value={name} options={Object.keys(samples).sort()} onChange={choose} />
      <Segmented value={theme} onChange={setTheme} options={[["light", t("Light")], ["dark", t("Dark")]]} />
      <Segmented value={phone} onChange={resize} options={[["desktop", t("Desktop")], ["phone", t("Phone")]]} />
    </div>
    <Editor key={name} name={name} theme={theme} phone={phone === "phone"} status={status} />
  </SubDialog>;
}
