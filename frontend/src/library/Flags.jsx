// Flags (docs/dev/home_library.md "Flags"; the rules in flags.js): a flag's
// mark, a page's marks, the slot a row or a card sets them from, the Flag
// menu's rows and the flag editor. What they do is the owner's,
// useFlags.jsx.
import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ContextMenu, MenuDivider, MenuItem } from "../shared/ui/Menus";
import { useDragOrder } from "../shared/ui/useDragOrder.js";
import { ArrowUpIcon, CheckIcon, LabelIcon, PenIcon, PlusIcon, TrashIcon } from "../shared/ui/Icons";
import { menuPress } from "../shared/ui/press.js";
import { composing } from "../shared/lib/hotkeys.js";
import { t } from "../shared/i18n/i18n.js";
import { STRIP_GROUP_COLORS, groupTint } from "../workspace/stripGroups.js";
import { FLAG_ICONS, flagIcon, flagTint } from "./flags.js";

// A flag's mark: its glyph filled in its colour (flags.js FLAG_ICONS), 14
// inline with text, 16 in a button; `size` null for one sized by CSS (a
// label's tile). `outline`: the glyph's outline in the text's colour, what
// a slot offers on a page without a flag. The stroke is the icon set's,
// 1.6 px at any size (Icons.jsx), what is drawn on the colour a little
// heavier.
export function FlagMark({ flag, size = 14, outline = false, className = "", ...rest }) {
  const icon = flagIcon(flag?.icon);
  const width = size ? (1.6 * 24) / size : 1.5;
  return (
    <svg className={`flagMark${outline ? " outline" : ""}${className ? ` ${className}` : ""}`} viewBox="0 0 24 24"
      width={size || undefined} height={size || undefined} fill="none" strokeWidth={width} strokeLinecap="round"
      strokeLinejoin="round" style={outline ? undefined : flagTint(flag.color)} data-flag={icon.id} aria-hidden="true" {...rest}>
      {icon.parts.map(([kind, d], i) => (outline ? <path key={i} d={d} stroke="currentColor" />
        : <path key={i} d={d} fill={kind === "fill" ? "var(--flag)" : "none"}
          stroke={kind === "ink" ? "var(--flag-ink)" : "var(--flag)"} strokeWidth={kind === "ink" ? width * 1.25 : undefined} />))}
    </svg>
  );
}

// A page's flags as marks, in order ({id, name, flag}, flags.js pageFlags),
// the first `max`; nothing for none.
export function FlagMarks({ flags, size = 14, max = 3, className = "" }) {
  if (!flags?.length) return null;
  const names = flags.map((flag) => flag.name).join(", ");
  return (
    <span className={`flagMarks${className ? ` ${className}` : ""}`} role="img" title={names} aria-label={t("Flags: {names}", { names })}>
      {flags.slice(0, max).map((flag) => <FlagMark key={flag.id} flag={flag.flag} size={size} />)}
    </span>
  );
}

// At most this many marks in a slot; past it, one fewer and "+n".
const SLOT_MARKS = 3;

// A page's flags where a row or a card has them, and the open page's first
// among its header's buttons: the pin's twin. Each mark is a button that takes its flag off;
// on a page with none the outline of `first`, the default flag, sets it
// (shown where a pointer hovers the row, as an unpinned pin is; library.css).
// Past SLOT_MARKS marks the rest are "+n", which opens the Flag menu, as a
// right-click or a held finger on the slot does (`onMenu`, never the row's
// menu). Without `onSet` (a viewer) the marks are only drawn.
export function FlagSlot({ flags, first, onSet, onClear, onMenu, size = 14, className = "" }) {
  const stop = (event) => event.stopPropagation();
  const cls = `flagSlot${flags.length ? " flagged" : ""}${className ? ` ${className}` : ""}`;
  if (!onSet) return <span className={cls}><FlagMarks flags={flags} size={size} max={SLOT_MARKS} className="flagSlotMarks" /></span>;
  const shown = flags.length > SLOT_MARKS ? flags.slice(0, SLOT_MARKS - 1) : flags;
  const rest = flags.slice(shown.length);
  const open = (event) => { event.preventDefault(); event.stopPropagation(); onMenu(event); };
  return (
    <span className={cls} onDoubleClick={stop} {...menuPress(open)}>
      {flags.length ? shown.map((flag) => (
        <button key={flag.id} type="button" className="flagSlotBtn" tabIndex={-1}
          title={t("“{name}” · click to take it off, right-click for every flag", { name: flag.name })}
          aria-label={t("Take off the flag “{name}”", { name: flag.name })}
          onClick={(event) => { stop(event); onClear(flag.id); }}><FlagMark flag={flag.flag} size={size} /></button>
      )) : null}
      {rest.length ? (
        <button type="button" className="flagSlotBtn flagSlotMore" tabIndex={-1} title={rest.map((flag) => flag.name).join(", ")}
          aria-label={t("Every flag")} onClick={open}>+{rest.length}</button>
      ) : null}
      {flags.length ? null : (
        <button type="button" className="flagSlotBtn flagSlotAdd" tabIndex={-1}
          title={t("Flag as “{name}” · right-click for every flag", { name: first.name })}
          aria-label={t("Flag as “{name}”", { name: first.name })}
          onClick={(event) => { stop(event); onSet(); }}><FlagMark flag={first.flag} size={size} outline /></button>
      )}
    </span>
  );
}

// A look's mark as a menu row's icon (MenuItem takes a component), one
// component per glyph and colour, as GROUP_DOTS is one per colour.
const MARK_ICONS = new Map();
function markIcon(flag) {
  const key = `${flag.icon}:${flag.color}`;
  if (!MARK_ICONS.has(key)) MARK_ICONS.set(key, function FlagMarkIcon() { return <FlagMark flag={flag} />; });
  return MARK_ICONS.get(key);
}

// The Flag menu's rows, for the pages it acts on: each flag, checked when
// every one of them carries it (`carried(id)`), a press putting it on them
// or taking it off (`onToggle(id, on)`); then New flag and Edit flags….
// `keyed`: the menu acts on the library's selection, where the first nine
// flags have their keys 1–9 (useFlags), which the rows name.
export function FlagMenuRows({ flags, carried, onToggle, onNew, onEdit, keyed = false }) {
  return (
    <>
      {flags.map((flag, i) => {
        const on = carried(flag.id);
        const key = keyed && i < 9 ? <span className="ctxMenuKey">{i + 1}</span> : null;
        return (
          <MenuItem key={flag.id} role="menuitemcheckbox" aria-checked={on} icon={markIcon(flag.flag)}
            title={on ? t("Take the flag “{name}” off", { name: flag.name }) : undefined}
            trailing={on || key ? <span className="flagRowEnd">{on ? <CheckIcon size={14} className="ctxMenuCheck" /> : null}{key}</span> : null}
            onClick={() => onToggle(flag.id, !on)}>{flag.name}</MenuItem>
        );
      })}
      {flags.length ? <MenuDivider /> : null}
      <MenuItem icon={PlusIcon} title={t("A flag with the next icon, on these pages; its editor opens")} onClick={onNew}>{t("New flag")}</MenuItem>
      {flags.length ? <MenuItem icon={PenIcon} onClick={onEdit}>{t("Edit flags…")}</MenuItem> : null}
    </>
  );
}

// The flag editor, a small dialog in a menu's surface as a strip group's
// is (workspace/StripGroupMenu.jsx): the workspace's flags at its top in
// their order, which is their keys' (1–9 in the library), the one edited
// pressed, and + for a new one; a flag follows a mouse drag along the row,
// or a finger or pen held and then moved, and the arrow keys, Home and End
// move the focused one (shared/ui/useDragOrder.js, `onMove(id, to)`). Then
// the flag's name, kept as typed (Enter, Esc or leaving the field commits
// it), its icon and its colour; then Make it the default flag (the first,
// which one click sets), Keep as a label only and Delete flag…. A pick
// shows here at once, and everywhere once the library is read again. `at`:
// where it opens, a menu's place or a button's menuAnchor (placement.js).
export function FlagEditor({ flags, flag, at, onClose, onPick, onNew, onRename, onLook, onMove, onPlain, onDelete, onStatus }) {
  const [name, setName] = useState(flag.name);
  const [look, setLook] = useState(flag.flag);
  const field = useRef(null);
  // the name last handed on: Enter, the menu's close and the field's blur
  // may each commit the same one
  const kept = useRef(flag.name.trim());
  // focused in the frame after it opens: the menu is laid out hidden until
  // it is placed (placement.js), and a hidden field takes no focus
  useEffect(() => {
    const frame = requestAnimationFrame(() => { field.current?.focus(); field.current?.select(); });
    return () => cancelAnimationFrame(frame);
  }, []);
  const commit = () => {
    const next = name.trim();
    if (!next || next === kept.current) return;
    kept.current = next;
    onRename(next);
  };
  // only the field picked is written (`onLook(patch)`), over the flag as
  // stored, so a glyph or a colour a later release added survives a change
  // of the other
  const pick = (patch) => {
    const next = { ...look, ...patch };
    if (next.icon === look.icon && next.color === look.color) return;
    setLook(next);
    onLook(patch);
  };
  const act = (fn) => () => { commit(); onClose(); fn(); };
  const rowRef = useRef(null);
  const { sourceProps, keyProps, drag } = useDragOrder({ containerRef: rowRef, onMove, onStatus });
  const dragged = drag && flags.find((other) => other.id === drag.id);
  return (
    <ContextMenu {...at} onClose={() => { commit(); onClose(); }} role="none" className="flagEditor">
      <div role="dialog" aria-label={t("Flag")}>
        <div className="flagEditorFlags" role="group" aria-label={t("Flags")} ref={rowRef}>
          {flags.map((other) => (
            <button key={other.id} type="button" className={`ctlBtn${drag?.id === other.id ? " flagDragging" : ""}`}
              data-order-id={other.id} aria-pressed={other.id === flag.id} title={other.name} aria-label={other.name}
              {...sourceProps(other.id)} {...keyProps(other.id)}
              onClick={() => { if (other.id !== flag.id) { commit(); onPick(other.id); } }}>
              <FlagMark flag={other.id === flag.id ? look : other.flag} size={16} />
            </button>
          ))}
          <button type="button" className="ctlBtn" title={t("New flag")} aria-label={t("New flag")} onClick={() => { commit(); onNew(); }}>
            <PlusIcon size={16} />
          </button>
          {drag?.bar ? <span className="dropBar" style={drag.bar} aria-hidden="true" /> : null}
        </div>
        <p className="flagEditorHint">{t("In the library, keys 1–9 put these flags, in this order, on the selected pages or take them off. Drag one to move it.")}</p>
        <input ref={field} className="aiKeyInput" value={name} placeholder={t("Name this flag")} aria-label={t("Flag name")}
          onChange={(event) => setName(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (composing(event) || event.key !== "Enter") return;
            event.preventDefault();
            commit();
            onClose();
          }} />
        <div className="flagIconRow" role="group" aria-label={t("Flag icon")}>
          {FLAG_ICONS.map((icon) => (
            <button key={icon.id} type="button" className="ctlBtn" aria-pressed={icon.id === look.icon} title={t(icon.label)}
              aria-label={t(icon.label)} onClick={() => pick({ icon: icon.id })}>
              <FlagMark flag={{ icon: icon.id, color: look.color }} size={16} />
            </button>
          ))}
        </div>
        <div className="colorRow" role="group" aria-label={t("Flag color")}>
          {STRIP_GROUP_COLORS.map(([color, label]) => (
            <button key={color} type="button" aria-pressed={color === look.color} title={t(label)} aria-label={t(label)}
              className={`colorBtn stripGroupSwatch${color === look.color ? " selected" : ""}`} style={groupTint(color)}
              onClick={() => pick({ color })} />
          ))}
        </div>
        <MenuDivider />
        {flags[0]?.id !== flag.id ? (
          <MenuItem icon={ArrowUpIcon} title={t("The default flag is the one a click on a page's flag sets")}
            onClick={() => { commit(); onMove(flag.id, 0); }}>
            {t("Make it the default flag")}
          </MenuItem>
        ) : null}
        <MenuItem icon={LabelIcon} title={t("Its pages keep it, as a label drawn as a chip")} onClick={act(onPlain)}>{t("Keep as a label only")}</MenuItem>
        <MenuItem icon={TrashIcon} danger onClick={act(onDelete)}>{t("Delete flag…")}</MenuItem>
      </div>
      {/* the dragged flag's ghost, on the body, out of the menu's transform */}
      {dragged ? createPortal(
        <div className="dragGhost flagGhost" style={{ left: drag.x, top: drag.y }} aria-hidden="true"><FlagMark flag={dragged.flag} size={16} /></div>,
        document.body,
      ) : null}
    </ContextMenu>
  );
}
