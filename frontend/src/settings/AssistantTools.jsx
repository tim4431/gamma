// The chat's tool permissions, drawn: the comparison table Settings › Tools
// & permissions unfolds under Each tool (AgentToolMatrix), the chat
// popover's picker for the chat's kind (AgentToolPicker), the presets both
// offer, and the name and glyph the approval card says a permission by
// (chat/ApprovalCard.jsx). The words are chat/toolCatalog.js's, what each
// permission does chat/chatSettings.js's. This module ships with the chat,
// so Settings' own overview is ToolAccess.jsx.
import React from "react";
import { T, t } from "../shared/i18n/i18n.js";
import { MenuSelect } from "../shared/ui/Menus";
import { Chevron } from "../shared/ui/MotionWidgets";
import { IconChoices } from "./DialogKit";
import { BanIcon, BookIcon, CheckIcon, CloudDownloadIcon, EyeIcon, FilePlusIcon, FileTextIcon, FolderIcon,
  FolderMinusIcon, FoldersIcon, GlobeIcon, GridIcon, HelpCircleIcon, HistoryIcon, ListIcon, LocateIcon, MessageSquareIcon, OutlineIcon,
  PagesIcon, PenIcon, PencilIcon, SearchIcon, ShapesIcon, ShieldIcon, SlashIcon, TrashIcon, UnlockIcon, ZapIcon } from "../shared/ui/Icons";
import { permGroup, permState, permStates, permissionPreset, presetPermissions, presetsForKind, toolsForKind } from "../chat/chatSettings.js";
import { CHAT_KIND_TEXT, PERMISSION_GROUPS, PERMISSION_TEXT, countsLine, permissionCounts, permissionText } from "../chat/toolCatalog.js";

const ICONS = {
  list: ListIcon, read: BookIcon, block_read: OutlineIcon, view: EyeIcon, search: SearchIcon, show: LocateIcon,
  skills: SlashIcon, web_search: GlobeIcon, web_read: CloudDownloadIcon, publisher_cookies: ShieldIcon,
  save: FilePlusIcon, create: PagesIcon, rename: PenIcon, move: FolderIcon, restore: HistoryIcon, delete: TrashIcon,
  organize: FoldersIcon, organize_delete: FolderMinusIcon, block_edit: PencilIcon, comment: MessageSquareIcon,
  draw: ShapesIcon, extension_read: GridIcon, extension_act: ZapIcon,
};
export const permissionLabel = (key) => { const text = permissionText(key); return text ? t(text.label) : key; };
export const permissionIcon = (key) => ICONS[key] || ShieldIcon;

// The chat kinds with their glyphs: {kind, Icon, label, hint, short}, the
// words T()-marked (t() them where they show).
const KIND_ICONS = { folder: FolderIcon, pdf: FileTextIcon, notes: OutlineIcon };
export const CHAT_KINDS = CHAT_KIND_TEXT.map((row) => ({ ...row, Icon: KIND_ICONS[row.kind] }));
export const chatKindName = (kind) => { const row = CHAT_KINDS.find((k) => k.kind === kind); return row ? t(row.label) : t("Chat"); };

// What a permission's state menu offers: Allow runs the tools without
// asking, Ask shows an approval card before each call, Off never offers them.
const STATE_OPTIONS = [
  ["inherit", T("Use default"), HistoryIcon],
  ["granted", T("Allowed in this chat"), CheckIcon],
  ["allow", T("Allow"), CheckIcon],
  ["auto", T("Auto review"), ShieldIcon],
  ["ask", T("Ask"), HelpCircleIcon],
  ["off", T("Off"), BanIcon],
];

export function patchPermissions(setPerms, kind, patch) {
  setPerms((previous) => ({ ...previous, [kind]: { ...previous?.[kind], ...patch } }));
}

export const changePermission = (setPerms, kind, key, state) => patchPermissions(setPerms, kind, { [key]: state });

// Journal sign-ins are part of fetching: nothing to choose while fetching is off.
const needsFetch = (key, permissions) => key === "publisher_cookies" && permState(permissions, "web_read") === "off";

export function PermissionMenu({ state, states, label, hint, disabled, ghost, onChange, labels }) {
  return <span className={`agentPermState ${state}`} title={hint}>
    <MenuSelect value={state} label={label} disabled={disabled} ghost={ghost}
      options={STATE_OPTIONS.filter(([value]) => states.includes(value))
        .map(([value, name, Icon]) => [value, labels?.[value] || name, Icon])}
      onChange={(next) => { if (!disabled && next !== state) onChange(next); }} />
  </span>;
}

function PermissionState({ permKey, label, hint, rules, onChange, disabled, ghost = false }) {
  const blocked = needsFetch(permKey, rules);
  return <PermissionMenu state={permState(rules, permKey)} states={permStates(permKey)} label={label}
    hint={blocked ? t("Enable Fetch documents first") : hint} disabled={disabled || blocked} ghost={ghost}
    onChange={(next) => onChange(permKey, next)} />;
}

// The presets (chatSettings.js presetPermissions), least first: what each
// lets the assistant do, in the words of the chat popover's tiles and of
// the menu on each of Settings' kind rows (ToolAccess.jsx). No glyph is a
// check, the mark of the one chosen.
export const PRESETS = [
  { value: "library", label: T("Read library"), hint: T("No web, no changes"), Icon: BookIcon },
  { value: "read", label: T("Read & search"), hint: T("Adds the web, no changes"), Icon: GlobeIcon },
  { value: "ask", label: T("Ask before changes"), hint: T("You approve each change"), Icon: HelpCircleIcon },
  { value: "all", label: T("Allow all"), hint: T("Changes without asking"), Icon: UnlockIcon },
];

const LOCAL_HINTS = { library: T("No comments or highlights"), ask: T("Approve comments and highlights"), all: T("Read and comment freely") };
const LOCAL_PRESETS = presetsForKind("local").map((value) => value === "off"
  ? { value, label: T("Off"), hint: T("No Gamma tools"), Icon: BanIcon }
  : { ...PRESETS.find((p) => p.value === value), hint: LOCAL_HINTS[value] });

export const applyPreset = (setPerms, kind, preset) => patchPermissions(setPerms, kind, presetPermissions(kind, preset));

// A group's permissions a kind has (every kind's, without `kind`).
const groupRows = (group, kind) => PERMISSION_TEXT.filter(({ key }) => permGroup(key) === group
  && (!kind || toolsForKind(kind).includes(key)));

// Every tool for every kind, side by side: a state menu per cell named
// "<tool> — <kind>" ("—" where a kind has no such tool), the permissions
// grouped under their headings. The presets are the kind rows' above it
// (ToolAccess.jsx), so the column heads only name the kind, beside a line
// saying what Allow, Ask and Off do; a cell carries `data-kind`, which a
// kind's count line leads to. It is drawn only while the master switch is
// on.
export function AgentToolMatrix({ perms, setPerms }) {
  return <fieldset className="agentToolMatrix">
    <legend className="srOnly">{t("Tool permissions by chat type")}</legend>
    <table className="agentToolTable">
      <caption className="srOnly">{t("Choose what each kind of chat can do")}</caption>
      <colgroup><col />{CHAT_KINDS.map(({ kind }) => <col key={kind} className="agentToolColumn" />)}</colgroup>
      <thead><tr>
        <th scope="col" className="agentToolIntro">
          <span className="settingDesc">{t("Allow runs a tool without asking. Ask shows you each call first, with what it would change. Off never offers it.")}</span>
        </th>
        {CHAT_KINDS.map(({ kind, Icon, label, hint, short }) => <th key={kind} scope="col">
          <span className="agentToolKind" title={`${t(label)} — ${t(hint)}`}><Icon size={16} />{t(short)}</span>
        </th>)}
      </tr></thead>
      {PERMISSION_GROUPS.map(([group, groupLabel]) => <tbody key={group}>
        <tr className="agentToolGroup"><th colSpan={4} scope="colgroup">{t(groupLabel)}</th></tr>
        {groupRows(group).map(({ key, label, hint, detail }) => {
          const Icon = permissionIcon(key);
          return <tr key={key}>
            <th scope="row" className="agentToolDescription" data-setting={t(label)} title={detail ? t(detail) : undefined}>
              <Icon size={16} />
              <span><span className="settingLabel">{t(label)}</span><span className="settingDesc">{t(hint)}</span></span>
            </th>
            {CHAT_KINDS.map(({ kind, label: kindLabel, short }) => <td key={kind} data-kind={kind}>
              <span className="agentToolMobileLabel" aria-hidden="true">{t(short)}</span>
              {toolsForKind(kind).includes(key)
                ? <PermissionState permKey={key} label={t("{tool} — {kind}", { tool: t(label), kind: t(kindLabel) })}
                  hint={t(hint)} rules={perms?.[kind]} onChange={(name, state) => changePermission(setPerms, kind, name, state)} />
                : <span className="agentToolUnavailable" aria-label={t("Not available for this chat type")}>—</span>}
            </td>)}
          </tr>;
        })}
      </tbody>)}
    </table>
  </fieldset>;
}

// The narrow chat popover shows the same permissions: the presets as
// tiles, two to a row (none pressed while the tools are set one by one),
// then Each tool, a disclosure that counts the tools in each state (the
// words of Settings' kind columns) and opens onto grouped, named rows; it
// starts open on a custom set.
export function AgentToolPicker({ kind, rules, onPatch, label = chatKindName(kind), disabled }) {
  const preset = permissionPreset(kind, rules);
  const options = kind === "local" ? LOCAL_PRESETS : PRESETS;
  const [each, setEach] = React.useState(preset === "custom");
  return <fieldset className="agentToolPicker" disabled={disabled}>
    <legend className="srOnly">{t("Tool permissions")}</legend>
    <IconChoices label={t("{kind} permissions", { kind: label })} value={preset} columns={2}
      onChange={(next) => { if (next !== preset) onPatch(presetPermissions(kind, next)); }} options={options} />
    <button type="button" className="uiBtn sm ghost agentToolEach" aria-expanded={each} onClick={() => setEach((v) => !v)}>
      <Chevron open={each} dir="right" />
      <span className="agentToolEachName">{preset === "custom" ? t("Custom: each tool") : t("Each tool")}</span>
      <span className="agentToolEachCount">{countsLine(permissionCounts(kind, rules))}</span>
    </button>
    {each ? <ToolRows kind={kind} control={(key, label, hint) => (
      <PermissionState permKey={key} label={label} hint={hint}
        rules={rules} onChange={(name, state) => onPatch({ [name]: state })} disabled={disabled} ghost />
    )} /> : null}
  </fieldset>;
}

// The same grouped rows in account Settings and the conversation picker.
export function ToolRows({ kind, control }) {
  return PERMISSION_GROUPS.filter(([group]) => groupRows(group, kind).length).map(([group, groupLabel]) => (
    <div key={group} className="agentToolGroupRows">
      <div className="popoverSection">{t(groupLabel)}</div>
      {groupRows(group, kind).map(({ key, label, hint }) => {
        const Icon = permissionIcon(key);
        return <div key={key} className="chatToolPermRow select">
          <Icon size={14} /><span className="chatToolPermLabel">{t(label)}</span>
          {control(key, t(label), t(hint))}
        </div>;
      })}
    </div>
  ));
}
