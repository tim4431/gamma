// The conversation's permission control stays available during a Live call.
// Account defaults remain in Chat settings and Settings → Tools & permissions.
import React, { useLayoutEffect, useRef, useState } from "react";
import { t } from "../shared/i18n/i18n.js";
import { ArrowLeftIcon, CheckIcon, ChevronRightIcon, HelpCircleIcon, SettingsIcon, ShieldIcon, SlidersIcon, UnlockIcon } from "../shared/ui/Icons";
import { ContextMenu, MenuDivider, MenuItem, MenuSelect } from "../shared/ui/Menus";
import { PermissionMenu, ToolRows, chatKindName } from "../settings/AssistantTools";
import { CHAT_MODES, chatStates } from "./chatPermissions.js";
import "./chatPermissions.css";

const icons = { ask: HelpCircleIcon, auto: ShieldIcon, full: UnlockIcon };
const modeName = (mode) => mode === "default" ? t("Default") : mode === "custom" ? t("Custom") : t(CHAT_MODES[mode].label);

function ToolChoices({ policy }) {
  return <div className="agentToolPicker chatPermissionTools">
    <p className="chatPermissionHint">{t("Overrides apply to typed and voice requests. Tools switched off in Settings stay off.")}</p>
    <ToolRows kind={policy.kind} control={(key, label, hint) => {
      const locked = !policy.accepts(key, "off");
      const needsFetch = key === "publisher_cookies" && policy.state("web_read") === "off";
      const grant = policy.granted.includes(key);
      const state = locked ? "off" : grant ? "granted" : policy.rules[key] || "inherit";
      const inherited = policy.state(key) === "allow" ? t("Allow") : t("Ask");
      return <PermissionMenu ghost label={label} state={state} disabled={locked || needsFetch}
        hint={locked ? t("Off in Settings") : needsFetch ? t("Enable Fetch documents first") : hint}
        states={["inherit", ...(grant ? ["granted"] : []), ...chatStates(key)]}
        labels={{ inherit: state === "inherit" ? t("Default · {state}", { state: inherited }) : t("Use default"),
          granted: t("Allow typed requests") }}
        onChange={(mode) => policy.apply({ keys: [key], mode })} />;
    }} />
  </div>;
}

function PermissionPanel({ at, policy, busy, live }) {
  const [view, setView] = useState("modes");
  const body = useRef(null);
  // A confirmation is only for the settings the user saw. A voice or
  // second-tab change cancels it without closing a list of individual tools.
  useLayoutEffect(() => {
    setView((old) => old === "full" ? "modes" : old);
  }, [policy.revision]);
  useLayoutEffect(() => {
    const el = body.current;
    (el.querySelector('[aria-pressed="true"]') || el.querySelector("button"))?.focus({ preventScroll: true });
  }, [view]);
  const choose = (rule) => {
    if (!policy.apply(rule)) return;
    at.onClose();
    at.ignoreRef.current?.focus({ preventScroll: true });
  };
  const option = (mode, Icon, title, hint, pick, disabled = false) => (
    <MenuItem key={mode} icon={Icon} aria-label={title} aria-description={hint} aria-pressed={policy.mode === mode} disabled={disabled}
      onClick={pick} trailing={policy.mode === mode && <CheckIcon className="ctxMenuCheck" size={14} />}>
      <strong>{title}</strong><span className="chatPermissionHint">{hint}</span>
    </MenuItem>
  );
  const label = t("Permissions in this chat");
  return <ContextMenu {...at} className="chatPermissionPanel" role="dialog" aria-label={label}>
    <div ref={body}>
      {view === "tools" ? <>
        <MenuItem icon={ArrowLeftIcon} onClick={() => setView("modes")}>{label}</MenuItem>
        <ToolChoices policy={policy} />
      </> : view === "full" ? <div className="chatPermissionConfirm">
        <strong>{t("Allow full access in this chat?")}</strong>
        <p>{t("Typed and voice requests can edit and delete without asking. This chat can find library PDFs by title. Reading and editing stay within the chat’s scope. Disabled tools and extension permissions still apply.")}</p>
        <div className="chatPermissionActions">
          <button type="button" className="uiBtn sm" onClick={() => setView("modes")}>{t("Cancel")}</button>
          <button type="button" className="uiBtn sm danger" onClick={() => choose({ preset: "full" })}>{t("Allow full access")}</button>
        </div>
      </div> : <>
        <div className="chatPermissionHead">
          <strong>{label}</strong>
          <span className="chatPermissionHint">{busy && !live ? t("Changes apply to the next message.")
            : busy && live ? t("Applies to matching pending voice actions too.") : t("Typed messages and GPT-Live")}</span>
        </div>
        {option("default", SettingsIcon, t("Use defaults"),
          t("Follow {kind} settings. GPT-Live asks before changes.", { kind: chatKindName(policy.kind) }),
          () => choose({ mode: "reset" }))}
        {Object.entries(CHAT_MODES).map(([mode, { label, hint }]) => option(mode, icons[mode], t(label), t(hint),
          () => mode === "full" && policy.mode !== "full" ? setView("full") : choose({ preset: mode }),
          !policy.prepare({ preset: mode })))}
        <MenuDivider />
        <MenuItem icon={SlidersIcon} onClick={() => setView("tools")} trailing={<ChevronRightIcon size={14} />}>
          {policy.mode === "custom" ? t("Custom: each tool") : t("Each tool")}
        </MenuItem>
        {policy.mode === "custom" && <p className="chatPermissionHint">{t("Choosing a mode replaces this chat’s individual settings.")}</p>}
      </>}
    </div>
  </ContextMenu>;
}

export default function ChatPermissionChip({ policy, busy, live, header = false }) {
  const name = modeName(policy.mode);
  const Icon = icons[policy.mode] || ShieldIcon;
  return <span className={`chatPermissionChip ${policy.mode}`}>
    <MenuSelect up={!header} label={t("Permissions in this chat · {mode}", { mode: name })} options={[]} popup="dialog"
      display={<><Icon size={14} /><span>{name}</span></>}
      listbox={(at) => <PermissionPanel {...{ at, policy, busy, live }} />} />
  </span>;
}
