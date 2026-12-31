// Tools contribute their controls to the same header, whether alone or
// grouped. Outside a dock the same content stays inline (e.g. a page).
import React, { createContext, useContext, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { HelpFor } from "../help/HelpButton.jsx";
import { t } from "../shared/i18n/i18n.js";
import { CheckIcon, MoreIcon } from "../shared/ui/Icons";
import { ContextMenu, MenuItem, MenuLabel, SubMenuItem, useMenuTrigger } from "../shared/ui/Menus";
import { visibleActionCount } from "./dockLayout.js";

const HeaderSlot = createContext(undefined);
const Folded = createContext(false);
export const useDockFolded = () => useContext(Folded);

export function DockContent({ hidden, slot, children }) {
  return (
    <Folded.Provider value={hidden}>
      <HeaderSlot.Provider value={hidden ? null : slot}>{children}</HeaderSlot.Provider>
    </Folded.Provider>
  );
}

// A leading action stays beside the other buttons even when they fold into More.
export function InWindowHeader({ children, actions = [], leadingAction, help }) {
  const header = useContext(HeaderSlot);
  if (header === undefined) return <>{children}{leadingAction}</>;
  if (!header) return null;
  return createPortal(
    <div className="dockHeaderTools">
      {children}
      <HelpFor help={help} />
      {actions.length ? <DockActions actions={actions} leadingAction={leadingAction} guideAnchor={header.guideAnchor} /> : leadingAction}
    </div>, header.el);
}

// CSS gives the row the room left after the title and custom controls,
// independently of the number of buttons in it. Measure the actual cell
// (including touch sizing) so folding cannot feed back into the width.
function useActionCount(count, hasLeading) {
  const rowRef = useRef(null);
  const [visible, setVisible] = useState(0);
  useLayoutEffect(() => {
    const row = rowRef.current;
    const header = row.closest(".dockWindowHeader");
    const fit = () => {
      const gap = parseFloat(getComputedStyle(row).columnGap) || 0;
      const width = row.firstElementChild.getBoundingClientRect().width;
      const room = row.clientWidth - (hasLeading ? width + gap : 0);
      if (width) setVisible(visibleActionCount(count, room, header.clientWidth, width, gap));
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(row);
    observer.observe(header);
    return () => observer.disconnect();
  }, [count, hasLeading]);
  return [visible, rowRef];
}

// An action's name: a choice's says what is chosen ("All comments — Notify me").
function actionName(a) {
  if (!a.choice) return a.label;
  const current = a.choice.options.find(([value]) => value === a.choice.value);
  return current ? `${current[1]} — ${a.label}` : a.label;
}

// A choice's rows: one of a set, the chosen one checked.
function choiceRows(choice, done) {
  return choice.options.map(([value, label]) => (
    <MenuItem key={value} role="menuitemradio" aria-checked={value === choice.value}
      trailing={value === choice.value ? <CheckIcon size={14} className="ctxMenuCheck" /> : null}
      onClick={() => { done(); choice.onChange(value); }}>{label}</MenuItem>
  ));
}

function itemRows(items, done) {
  return items.map((it) => (
    <MenuItem key={it.label} icon={it.icon} title={it.title} disabled={it.disabled}
      onClick={() => { done(); it.onClick(); }}>{it.label}</MenuItem>
  ));
}

// Actions follow the visual order of the toolbar. Keep the trailing
// buttons in place and move the leading ones to More, preserving their
// toggles, choices, submenus, popovers and disabled states.
function DockActions({ actions, leadingAction, guideAnchor }) {
  const [count, rowRef] = useActionCount(actions.length, !!leadingAction);
  // A tour must be able to point at and operate its actual button.
  const guided = guideAnchor && actions.find((a) => a.guide === guideAnchor);
  const visible = actions.slice(Math.max(0, actions.length - count));
  if (guided && !visible.includes(guided)) visible.splice(0, 1, guided);
  const away = actions.filter((a) => !visible.includes(a));
  const { kind, trigger, menu, close } = useMenuTrigger();
  const open = visible.find((a) => a.id === kind);
  const hasTrigger = kind === "fold" ? !!away.length : !!open;
  const popOpen = actions.some((a) => a.popover && a.open);
  useLayoutEffect(() => {
    if (!popOpen) return undefined;
    const el = rowRef.current.closest(".dockWindowHeader");
    const room = () => el.style.setProperty("--dock-pop-room", Math.max(160, window.innerHeight - el.getBoundingClientRect().bottom - 16) + "px");
    room();
    const observer = new ResizeObserver(room);
    observer.observe(el);
    window.addEventListener("resize", room);
    return () => { observer.disconnect(); window.removeEventListener("resize", room); };
  }, [popOpen, rowRef]);
  useLayoutEffect(() => {
    if (kind && !hasTrigger) close();
  }, [kind, hasTrigger, close]);
  const button = (a) => {
    const name = actionName(a);
    return (
      <button key={a.id} data-dock-action={a.id} type="button" className={`ctlBtn${a.on || a.open || kind === a.id ? " modeActive" : ""}${a.danger ? " danger" : ""}`}
        data-guide={a.guide} data-popover={a.popover?.name} disabled={a.disabled} title={a.title || name} aria-label={name}
        aria-pressed={a.on} aria-expanded={a.open} {...a.props}
        {...(a.items || a.choice ? trigger(a.id) : { onClick: a.onClick })}>
        {a.glyph || <a.icon size={16} />}
      </button>
    );
  };
  const foldRow = (a) => {
    if (a.items || a.choice) {
      return (
        <SubMenuItem key={a.id} id={a.id} icon={a.icon} label={a.label} title={a.title} disabled={a.disabled}>
          {a.items ? itemRows(a.items, close) : choiceRows(a.choice, close)}
        </SubMenuItem>
      );
    }
    const toggle = a.on === undefined ? {} : { role: "menuitemcheckbox", "aria-checked": a.on };
    return (
      <MenuItem key={a.id} icon={a.icon} title={a.title} danger={a.danger} disabled={a.disabled} {...toggle}
        trailing={a.on ? <CheckIcon size={14} className="ctxMenuCheck" /> : undefined}
        onClick={(e) => { close(); a.onClick(e); }}>{a.label}</MenuItem>
    );
  };
  return (
    <div className="ctlBtnRow dockHeaderActions" data-leading={leadingAction ? true : undefined} ref={rowRef}>
      {leadingAction}
      {!!away.length && (
        <button type="button" className={kind === "fold" || away.some((a) => a.open) ? "ctlBtn modeActive" : "ctlBtn"}
          data-popover={away.find((a) => a.open && a.popover)?.popover.name}
          title={t("More")} aria-label={t("More")} {...trigger("fold")}>
          <MoreIcon size={16} />
        </button>
      )}
      {visible.map(button)}
      {menu && kind === "fold" ? (
        <ContextMenu {...menu}>{away.map(foldRow)}</ContextMenu>
      ) : menu && open ? (
        <ContextMenu {...menu}>
          {open.items ? itemRows(open.items, close) : <>
            <MenuLabel>{open.label}</MenuLabel>
            {choiceRows(open.choice, close)}
          </>}
        </ContextMenu>
      ) : null}
      {actions.filter((a) => a.popover).map((a) => (
        <span key={a.id} className="dockHeaderPop" data-popover={a.popover.name}>{a.popover.content}</span>
      ))}
    </div>
  );
}
