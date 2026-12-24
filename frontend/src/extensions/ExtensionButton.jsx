import React, { useEffect, useId, useRef } from "react";
import { t } from "../shared/i18n/i18n.js";
import { ContextMenu, MenuGroup, MenuItem, SubMenuItem, menuGroups } from "../shared/ui/Menus";
import { ArrowLeftIcon, ArrowRightIcon, BookIcon, CheckIcon, GridIcon, SettingsIcon, UndoIcon } from "../shared/ui/Icons";
import { stepIndex, tabbables, trapDialogTab } from "../shared/ui/listKeys";
import { menuPress } from "../shared/ui/press";
import { menuAnchor } from "../shared/ui/placement";
import { useScrollEdges } from "../shared/ui/scrollEdges";
import "./extensions.css";

export const extensionIcon = (item) => item.icon === "book" ? BookIcon : GridIcon;

const check = (on) => ({
  role: "menuitemcheckbox", "aria-checked": on,
  trailing: on ? <CheckIcon size={14} className="ctxMenuCheck" /> : null,
});

// Observe the full row so adding or hiding a button updates the faded
// edges even when the space available on the bar stays the same.
export function ExtensionButtons({ host, onMenu }) {
  const ref = useRef(null);
  useScrollEdges(ref, "x");
  return <div ref={ref} className="extensionButtons" role="group" aria-label={t("Extension buttons")}>
    <div className="extensionButtonRow">
      {host.buttons.map((launcher) => (
        <ExtensionButton key={launcher.item.id} host={host} launcher={launcher} onMenu={onMenu} />
      ))}
    </div>
  </div>;
}

// Both entry points keep their ordinary activation. A held finger or the
// keyboard menu key can reach the same options as a secondary click.
export function ExtensionButton({ launcher, host, onMenu, row = false }) {
  const { item, view, closeOnRepeat } = launcher;
  const Icon = extensionIcon(item);
  const active = view.location === "dock" ? host.docks.includes(view.key) : host.tab === view.key;
  function openMenu(event) {
    event.preventDefault();
    event.stopPropagation();
    const el = event.currentTarget;
    onMenu({ pane: "extension", id: item.id, el, ...menuAnchor(el.getBoundingClientRect()) });
  }
  const trigger = {
    ...menuPress(openMenu),
    "aria-keyshortcuts": "Shift+F10",
    onKeyDown(event) {
      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) openMenu(event);
    },
  };
  if (row) return <MenuItem icon={Icon} {...trigger} onClick={() => host.open(item.id)}>{item.name}</MenuItem>;
  return (
    <button type="button" className={`iconBtn extensionButton${active ? " activeIcon" : ""}${launcher.iconOnly ? " iconOnly" : ""}`}
      data-extension={item.id} {...trigger} aria-label={item.name} title={item.name}
      onClick={() => active && closeOnRepeat ? host.close(view.key) : host.open(item.id)}
      aria-pressed={closeOnRepeat ? active : undefined} aria-haspopup={view.location === "dialog" ? "dialog" : undefined}>
      <Icon size={16} />{!launcher.iconOnly && <span>{item.name}</span>}
    </button>
  );
}

// The empty bar's menu works before there is a button to click.
export function ExtensionButtonList({ host, close }) {
  return <SubMenuItem id="extension-buttons" icon={GridIcon} label={t("Extension buttons")}>
    {host.launchers.map((launcher) => (
      <MenuItem key={launcher.item.id} icon={extensionIcon(launcher.item)} {...check(launcher.show)}
        onClick={() => { close(); host.toggleButton(launcher); }}>{launcher.item.name}</MenuItem>
    ))}
  </SubMenuItem>;
}

export function ExtensionButtonMenu({ host, menu, close, compact, customize }) {
  const id = useId();
  const launcher = host.launchers.find((entry) => entry.item.id === menu.id);
  useEffect(() => {
    if (!launcher) { close(); return undefined; }
    const frame = requestAnimationFrame(() => tabbables(document.getElementById(id))[0]?.focus());
    return () => cancelAnimationFrame(frame);
  }, [menu, id, !!launcher]);
  if (!launcher) return null;

  const { item, show, iconOnly, view, views, closeOnRepeat } = launcher;
  const index = host.buttons.indexOf(launcher);
  const onBar = show && !compact;
  const focus = (el) => (el?.isConnected ? el : document.querySelector('[data-guide="header.account"]'))?.focus({ preventScroll: true });
  function dismiss() {
    const active = document.activeElement;
    close();
    if (active === document.body || document.getElementById(id)?.contains(active)) focus(menu.el);
  }
  function change(patch) {
    dismiss();
    host.changeButton(item.id, patch);
  }
  function visibility() {
    const next = menu.el.nextElementSibling;
    dismiss();
    host.toggleButton(launcher);
    if (show && menu.el.matches(".extensionButton")) focus(next);
  }
  function keys(event) {
    const list = tabbables(event.currentTarget);
    const at = stepIndex(event.key, list.indexOf(document.activeElement), list.length, { wrap: true });
    if (at === null) { trapDialogTab(event); return; }
    event.preventDefault();
    event.stopPropagation();
    list[at].focus();
  }
  const radio = (key, label, on, patch) => (
    <MenuItem key={key} {...check(on)} role="menuitemradio" onClick={() => change(patch)}>{label}</MenuItem>
  );
  return <ContextMenu id={id} aria-label={t("Actions for {name}", { name: item.name })}
    x={menu.x} y={menu.y} flipY={menu.flipY} onClose={dismiss} onKeyDown={keys}>
    {menuGroups(
      [onBar && <MenuGroup key="face" label={t("Button shows")}>
        {radio("label", t("Icon and label"), !iconOnly, { iconOnly: false })}
        {radio("icon", t("Icon only"), iconOnly, { iconOnly: true })}
      </MenuGroup>,
      views.length > 1 && <MenuGroup key="view" label={t("Opens")}>
        {views.map((v) => radio(v.id, v.title, v.id === view.id, { view: v.id }))}
      </MenuGroup>],
      [onBar && view.location !== "dialog" && <MenuItem key="click" {...check(closeOnRepeat)}
        onClick={() => change({ closeOnRepeat: !closeOnRepeat })}>{t("Click again to close")}</MenuItem>],
      [onBar && host.buttons.length > 1 &&
        <MenuItem key="earlier" icon={ArrowLeftIcon} disabled={index === 0}
          onClick={() => { dismiss(); host.moveButton(item.id, -1); }}>{t("Move earlier")}</MenuItem>,
      onBar && host.buttons.length > 1 &&
        <MenuItem key="later" icon={ArrowRightIcon} disabled={index === host.buttons.length - 1}
          onClick={() => { dismiss(); host.moveButton(item.id, 1); }}>{t("Move later")}</MenuItem>,
      !compact && <MenuItem key="show" onClick={visibility}>{show ? t("Hide from the top bar") : t("Show on the top bar")}</MenuItem>],
      [<MenuItem key="details" icon={GridIcon} onClick={() => { dismiss(); host.browse(item.id); }}>{t("Extension details…")}</MenuItem>,
        !compact && <MenuItem key="customize" icon={SettingsIcon} onClick={() => { dismiss(); customize(); }}>{t("Customize top bar…")}</MenuItem>],
    )}
  </ContextMenu>;
}

// The compact More sheet already has every launcher. Dock arrangements
// have no effect there. Secondary views are also listed by the palette.
export function extensionViewItems(host, shown, compact) {
  if (compact) return [];
  return [
    ...host.views.filter((view) => view.location === "dock").map((view) => {
      const open = host.docks.includes(view.key);
      return (
        <MenuItem key={view.key} icon={extensionIcon(view.item)} {...shown(open)}
          onClick={() => open ? host.close(view.key) : host.open(view.item.id, undefined, view.id)}>
          {view.title}
        </MenuItem>
      );
    }),
    ...host.installed.flatMap(({ item, gamma }) => item.layouts.map((preset) => (
      <MenuItem key={item.id + ":" + preset.id} icon={extensionIcon(item)}
        onClick={() => gamma.layouts.apply(preset.id)}>{preset.title}</MenuItem>
    ))),
    host.canRestoreLayout && (
      <MenuItem key="restoreLayout" icon={UndoIcon} onClick={host.restoreLayout}>{t("Restore previous layout")}</MenuItem>
    ),
  ];
}
