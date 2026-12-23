import React from "react";
import { t } from "../shared/i18n/i18n.js";
import { MenuItem } from "../shared/ui/Menus";
import { BookIcon, GridIcon, UndoIcon } from "../shared/ui/Icons";
import "./extensions.css";

export const extensionIcon = (item) => item.icon === "book" ? BookIcon : GridIcon;

export function ExtensionButton({ item, open }) {
  const Icon = extensionIcon(item);
  return (
    <button type="button" className="iconBtn extensionButton" data-extension={item.id}
      onClick={() => open(item.id)} aria-label={item.name} title={item.name}
      aria-haspopup={!item.views.length || item.views[0].location === "dialog" ? "dialog" : undefined}>
      <Icon size={16} /><span>{item.name}</span>
    </button>
  );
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
