// The public view controls. Keep package props independent of the settings
// and menu components that draw them. A command gets services on gamma,
// while a view also gets this stable set of React components as `ui`.
import React, { useId, useRef, useState } from "react";
import { t } from "../shared/i18n/i18n.js";
import { composing } from "../shared/lib/hotkeys.js";
import { stepIndex } from "../shared/ui/listKeys.js";
import { ActionMenu } from "../shared/ui/Menus";
import { Field as SettingsField } from "../settings/DialogKit";
import { FormNotice, Toggle as SettingsToggle } from "../settings/SettingsKit";
import { SearchSelect } from "../settings/SearchSelect";
import { choiceOptions, EmptyState, MultiSelect, Table, Tree } from "./ExtensionData";
import { Markdown, SplitPane } from "./ExtensionContent";
import "./extension-ui.css";

const classes = (...names) => names.filter(Boolean).join(" ") || undefined;

// Keep the hint and the error out of the name, and keep the same element
// mounted as feedback comes and goes. The child can be a native control.
function Field({ label, hint, error, children }) {
  const id = useId();
  const child = React.Children.only(children);
  const control = React.cloneElement(child, {
    "aria-labelledby": child.props["aria-labelledby"] || (label && !child.props["aria-label"] ? id : undefined),
    "aria-describedby": classes(child.props["aria-describedby"], hint && id + "-hint", error && id + "-error"),
    "aria-invalid": error ? true : child.props["aria-invalid"],
  });
  const help = hint ? <span id={id + "-hint"}>{hint}</span> : null;
  const problem = error ? <span className="settingDesc aiKeysError" role="alert" id={id + "-error"}>{error}</span> : null;
  if (!label) return <>{help}{control}{problem}</>;
  return (
    <SettingsField label={<span id={id}>{label}</span>} hint={help}>
      {control}
      {problem}
    </SettingsField>
  );
}

const textChange = (change) => change && ((event) => change(event.currentTarget.value));

function Input({ label, hint, error, onChange, onEnter, onKeyDown, className, ...props }) {
  return (
    <Field label={label} hint={hint} error={error}>
      <input {...props} className={classes("aiKeyInput", "extUiInput", className)} onChange={textChange(onChange)}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          if (onEnter && !event.defaultPrevented && event.key === "Enter" && !composing(event)) {
            event.preventDefault();
            onEnter(event.currentTarget.value);
          }
        }} />
    </Field>
  );
}

function TextArea({ label, hint, error, onChange, className, ...props }) {
  return (
    <Field label={label} hint={hint} error={error}>
      <textarea rows={3} {...props} className={classes("aiKeyInput", "extUiArea", className)} onChange={textChange(onChange)} />
    </Field>
  );
}

function DatePicker(props) {
  return <Input {...props} type="date" />;
}

// SearchSelect owns placement, keyboard navigation and filtering. A named
// choice participates in FormData like a text field. Disabling an open
// selector also removes the list it placed outside the view.
function Select({ label, hint, error, value, options, onChange, disabled = false, name, searchAt,
  placeholder, className, style, "aria-label": ariaLabel }) {
  const choices = choiceOptions(options);
  const current = choices.find((item) => item.value === value);
  const unavailable = current ? current.disabled : !!value;
  return (
    <Field label={label} hint={hint} error={error || (unavailable && t("Unavailable"))}>
      <span role="group" className={classes("extUiSelect", className)} style={style}>
        <SearchSelect key={disabled} label={ariaLabel || label} value={value} onChange={onChange}
          options={choices} disabled={disabled} searchAt={searchAt} display={placeholder} />
        {name && current && !current.disabled ? <input type="hidden" name={name} value={value} disabled={disabled} /> : null}
      </span>
    </Field>
  );
}

function PagePicker({ pages, ...props }) {
  const options = pages.map(({ id, title, folders = [] }) => ({
    value: id, label: title || id, detail: folders[0], keywords: [id, ...folders],
  }));
  return <Select searchAt={0} {...props} options={options} />;
}

function PaperPicker({ papers, ...props }) {
  const options = papers.map(({ id, title, authors = [], year, doi, arxivId, folders = [] }) => ({
    value: id, label: title || id, detail: [authors[0], year].filter(Boolean).join(" · "),
    keywords: [id, ...authors, doi, arxivId, ...folders],
  }));
  return <Select searchAt={0} {...props} options={options} />;
}

function Toggle({ name, checked, onChange, disabled, label, hint, className, style, "aria-label": ariaLabel }) {
  return <>
    <SettingsToggle label={label} hint={hint} checked={checked} onChange={onChange} disabled={disabled}
      aria-label={ariaLabel} className={className} style={style} />
    {name && checked ? <input type="hidden" name={name} value="on" disabled={disabled} /> : null}
  </>;
}

function Spinner({ label = t("Loading…"), className }) {
  return (
    <span className={classes("extUiSpinner", className)} role={label ? "status" : undefined} aria-hidden={!label || undefined}>
      <span className="pillSpin" aria-hidden="true" />{label}
    </span>
  );
}

function Button({ variant = "default", size, busy, disabled, className, children, ...props }) {
  return (
    <button type="button" {...props} disabled={disabled || busy} aria-busy={busy || undefined}
      className={classes("uiBtn", variant !== "default" && variant, size, className)}>
      {busy ? <Spinner label="" /> : null}{children}
    </button>
  );
}

function Notice({ tone = "info", className, children }) {
  const kind = { info: "info", error: "error", warning: "warn", success: "info" }[tone];
  return (
    <FormNotice tone={kind} role={tone === "error" ? "alert" : "status"}
      className={classes("extUiNotice", tone === "success" && "aiTestOk", className)}>{children}</FormNotice>
  );
}

function AsyncButton({ run, onError, busy, ...props }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const running = useRef(false);
  async function start() {
    if (running.current) return;
    running.current = true;
    setPending(true);
    setError("");
    try { await run(); }
    catch (err) {
      if (onError) onError(err);
      else setError(err?.message || String(err));
    } finally {
      running.current = false;
      setPending(false);
    }
  }
  return <>
    <Button {...props} type="button" busy={busy || pending} onClick={start} />
    {error ? <Notice tone="error">{error}</Notice> : null}
  </>;
}

function Menu({ label, items, disabled = false }) {
  return <ActionMenu key={disabled} label={label} items={items} disabled={disabled} />;
}

function Progress({ label, value, max = 100, className, ...props }) {
  return <progress {...props} aria-label={label} value={value} max={max} className={classes("extUiProgress", className)} />;
}

function Section({ title, children, className, ...props }) {
  const id = useId();
  return (
    <section aria-labelledby={title ? id : undefined} {...props} className={classes("extUiSection", className)}>
      {title ? <h3 id={id}>{title}</h3> : null}
      {children}
    </section>
  );
}

function Tabs({ label, items, value, onChange, className, style }) {
  const id = useId();
  const enabled = items.filter((item) => !item.disabled);
  const active = enabled.find((item) => item.value === value) || enabled[0];
  function move(event) {
    if (event.altKey || event.ctrlKey || event.metaKey || composing(event)) return;
    const next = stepIndex(event.key, enabled.indexOf(active), enabled.length, { axis: "x", wrap: true });
    if (next == null) return;
    event.preventDefault();
    const item = enabled[next];
    document.getElementById(id + "-" + items.indexOf(item))?.focus();
    if (item !== active) onChange(item.value);
  }
  return (
    <div className={classes("extUiTabs", className)} style={style}>
      <div role="tablist" aria-label={label} onKeyDown={move}>
        {items.map((item, i) => (
          <Button key={item.value} id={id + "-" + i} role="tab" disabled={item.disabled} size="sm"
            aria-selected={item === active} aria-controls={id + "-panel-" + i} tabIndex={item === active ? 0 : -1}
            variant={item === active ? "default" : "ghost"} className={item === active ? "on" : ""}
            onClick={() => { if (item !== active) onChange(item.value); }}>
            {item.label}
          </Button>
        ))}
      </div>
      {items.map((item, i) => (
        <div key={item.value} role="tabpanel" id={id + "-panel-" + i} aria-labelledby={id + "-" + i}
          tabIndex={0} hidden={item !== active}>{item === active ? item.content : null}</div>
      ))}
    </div>
  );
}

// These fields also serve the automatic form of a package without views.
// The form owns the draft, the revision to save against and the submit.
function ScheduleFields({ actions, state, disabled }) {
  return <>
    <h3>{t("Custom schedule (cron)")}</h3>
    <p>{t("Leave a schedule empty to run that action manually.")}</p>
    <Input label={t("Time zone")} name="zone" required defaultValue={state.zone} disabled={disabled} />
    {actions.map(({ id, title }) => (
      <Input key={id} label={title} name={"action." + id} placeholder="0 8 * * 1-5"
        defaultValue={state.schedules[id] || ""} disabled={disabled} />
    ))}
  </>;
}

export const extensionUI = Object.freeze({
  Field, Input, TextArea, DatePicker, Select, MultiSelect, PagePicker, PaperPicker,
  Toggle, Button, AsyncButton, Menu, Notice, Spinner, Progress, EmptyState, Table,
  Tree, Markdown, Section, SplitPane, Tabs, ScheduleFields,
});
