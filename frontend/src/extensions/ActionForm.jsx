// The manual action's inputs are independent of any arguments it offers
// to the chat. Keep the draft through polling and background work.
import React, { useLayoutEffect, useRef, useState } from "react";
import { Field, DialogButtons } from "../settings/DialogKit";
import { t } from "../shared/i18n/i18n.js";
import { extensionUI as ui } from "./ExtensionUI";
import { normalizeForm } from "./forms.js";

function parse({ type, options }, raw) {
  if (type === "toggle") return { value: raw };
  if (type === "strings") {
    const values = options ? raw : raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    return values.length ? { value: values } : {};
  }
  if (options ? !raw : !raw.trim()) return {};
  if (type === "select" && !options.some((option) => option.value === raw && !option.disabled)) {
    return { error: t("Unavailable") };
  }
  if (type === "boolean") return { value: raw === "true" };
  if (type !== "integer" && type !== "number") return { value: raw };
  const value = Number(raw);
  if (!Number.isFinite(value)) return { error: t("Enter a valid number.") };
  if (type === "integer" && !Number.isSafeInteger(value)) return { error: t("Enter a whole number.") };
  return { value };
}

function Control({ spec, value, onChange, disabled, error }) {
  const { type, options: choices, required, label, placeholder, maxLength } = spec;
  if (type === "toggle") {
    return <>
      <ui.Toggle label={label} hint={spec.hint} checked={value} onChange={onChange} disabled={disabled} />
      {error && <ui.Notice tone="error">{error}</ui.Notice>}
    </>;
  }
  const hint = spec.hint || (required ? undefined : t("Optional"));
  const props = { label, hint, value, onChange, disabled, error };
  if (type === "strings") {
    if (!choices) return <ui.TextArea {...props} required={required} placeholder={t("One value per line.")} />;
    return <Field label={label} hint={hint} group>
      {choices.map((choice) => <ui.Toggle key={choice} label={choice} checked={value.includes(choice)} disabled={disabled}
        onChange={(checked) => onChange(checked ? [...value, choice] : value.filter((v) => v !== choice))} />)}
    </Field>;
  }
  // A switch can't distinguish "no" from "use the extension's default".
  if (type === "boolean" || choices) {
    const options = choices || [{ label: t("Yes"), value: "true" }, { label: t("No"), value: "false" }];
    return <ui.Select {...props} placeholder={placeholder}
      options={required ? options : [{ label: placeholder || t("Default"), value: "" }, ...options]} />;
  }
  if (type === "textarea") return <ui.TextArea {...props} placeholder={placeholder} required={required} maxLength={maxLength} />;
  const numeric = type === "integer" || type === "number";
  return <ui.Input {...props} required={required} placeholder={placeholder} maxLength={maxLength}
    type={numeric ? "number" : type} step={numeric ? (type === "integer" ? 1 : "any") : undefined} />;
}

// All entry points share parsing, keyboard submission, pending and failure
// handling. Validation can fail the form or name individual fields.
function Fields({ fields, title, message, busy, validate, onSubmit, onCancel, confirmLabel, cancelLabel, danger, action }) {
  const [draft, setDraft] = useState({});
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState("");
  const [errors, setErrors] = useState({});
  const running = useRef(false);
  useLayoutEffect(() => () => { running.current = false; }, []);
  const locked = busy || pending;
  const args = Object.create(null);
  let invalid = false;
  let missing = "";
  const controls = Object.entries(fields).map(([key, spec]) => {
    const edit = draft[key];
    const raw = Object.hasOwn(draft, key) && edit.type === spec.type ? edit.value : spec.initial;
    const { value, error } = parse(spec, raw);
    if (error) invalid = true;
    else if (spec.required && (value === undefined || value === false && spec.type === "toggle")) missing ||= spec.label;
    else if (value !== undefined) args[key] = value;
    return <Control key={key} spec={spec} value={raw} error={error || (Object.hasOwn(errors, key) && errors[key])}
      disabled={locked} onChange={(next) => {
        setProblem("");
        setErrors({});
        setDraft((old) => ({ ...old, [key]: { type: spec.type, value: next } }));
      }} />;
  });
  const disabled = locked || invalid || !!missing;
  async function submit(event) {
    event.preventDefault();
    if (disabled || running.current) return;
    running.current = true;
    setPending(true);
    setProblem("");
    setErrors({});
    try {
      const values = { ...args };
      if (validate) {
        const issue = await validate(values);
        if (!running.current) return; // cancelled while the validator was waiting
        if (typeof issue === "string" && issue) { setProblem(issue); return; }
        if (issue && typeof issue === "object") {
          const entries = Object.entries(issue).filter(([, note]) => note);
          if (entries.some(([key, note]) => !Object.hasOwn(fields, key) || typeof note !== "string")) {
            throw new TypeError("Expected an error message for each invalid field.");
          }
          if (entries.length) { setErrors(Object.fromEntries(entries)); return; }
        } else if (issue != null && issue !== "") throw new TypeError("Expected a validation message or field errors.");
      }
      await onSubmit(values);
    }
    catch (error) { setProblem(error?.message || String(error)); }
    finally { running.current = false; setPending(false); }
  }
  return <form className={action ? "settingsForm extensionTriggers" : "settingsForm extensionForm"} aria-label={title} onSubmit={submit}>
    {title && <h3>{title}</h3>}
    {message && <p>{message}</p>}
    {controls}
    {problem && <ui.Notice tone="error">{problem}</ui.Notice>}
    <DialogButtons footnote={missing && <>{missing} · {t("Enter a value.")}</>}>
      {onCancel && <ui.Button onClick={onCancel}>{cancelLabel || t("Cancel")}</ui.Button>}
      <ui.Button type="submit" variant="primary" className={danger ? "danger" : undefined}
        disabled={disabled} busy={pending}>{confirmLabel || t("OK")}</ui.Button>
    </DialogButtons>
  </form>;
}

export function Form({ busy, onSubmit, onCancel, ...input }) {
  return <FormContents options={normalizeForm(input)} busy={busy} onSubmit={onSubmit} onCancel={onCancel} />;
}

export function FormContents({ options, busy, onSubmit, onCancel }) {
  const fields = Object.fromEntries(Object.entries(options.fields).map(([key, spec]) => [key, {
    ...spec, initial: spec.type === "toggle" ? spec.default : String(spec.default),
  }]));
  return <Fields {...options} fields={fields} busy={busy} onSubmit={onSubmit} onCancel={onCancel} />;
}

export default function ActionForm({ action, busy, onSubmit }) {
  const fields = Object.fromEntries(Object.entries(action.inputs || {}).map(([key, spec]) => [key, {
    label: spec.description, type: spec.type === "string" ? "text" : spec.type, required: spec.required,
    options: spec.choices, initial: spec.type === "strings" && spec.choices ? [] : "",
  }]));
  return <Fields fields={fields} title={action.title} confirmLabel={action.title} busy={busy} onSubmit={onSubmit} action />;
}

// The first edit pins the revision the fields showed. A poll or an
// account event may refresh the state without replacing a dirty form.
export function ScheduleForm({ actions, state, busy, gamma }) {
  const [draft, setDraft] = useState(null);
  const [saved, setSaved] = useState(null);
  const [problem, setProblem] = useState("");
  const [pending, setPending] = useState(false);
  const before = draft || state;
  const timers = actions.filter((action) => action.schedule);
  const changed = !pending && before.revision !== state.revision;
  const locked = busy || pending;
  const matches = saved && saved.zone === state.zone &&
    timers.every(({ id }) => saved.schedules[id] === state.schedules[id]);
  if (!timers.length) return null;

  function edit() {
    setDraft(before);
    setSaved(null);
    setProblem("");
  }
  async function save(event) {
    event.preventDefault();
    if (locked || changed) return;
    const data = new FormData(event.currentTarget);
    const schedules = { ...before.schedules };
    for (const { id } of timers) {
      const cron = data.get("action." + id).trim();
      if (cron) schedules[id] = cron;
      else delete schedules[id];
    }
    const changes = { zone: data.get("zone").trim(), schedules };
    setPending(true);
    setProblem("");
    try {
      await gamma.configure(changes, before);
      setDraft(null);
      setSaved(changes);
    } catch (error) { setProblem(error?.message || String(error)); }
    finally { setPending(false); }
  }
  return <form key={before.revision} className="settingsForm extensionTriggers" onSubmit={save} onChange={edit}>
    <ui.ScheduleFields actions={timers} state={before} disabled={locked} />
    {changed ? <ui.Notice tone="warning">{t("Schedules changed elsewhere. Reload to discard this draft and see the latest schedules.")}</ui.Notice>
      : problem && <ui.Notice tone="error">{problem}</ui.Notice>}
    <div className="extensionActions">
      {changed && <ui.Button disabled={locked} onClick={() => { setDraft(null); setProblem(""); }}>{t("Reload")}</ui.Button>}
      <ui.Button type="submit" variant="primary" disabled={locked || changed}>{t("Save")}</ui.Button>
      {matches && <span role="status">{t("Saved")}</span>}
    </div>
  </form>;
}
