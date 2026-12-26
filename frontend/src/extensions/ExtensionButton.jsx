// What an extension draws on the app's own bars and menus. Its button is an
// item of the top bar (app/topbarLayout.js) like any other, so where it
// stands, whether it shows and the menu that says so are the bar's
// (app/BarMenu.jsx): here is its face, its rows in the Extensions menu and
// the account menu, and the choices only an extension's button has.
import { t } from "../shared/i18n/i18n.js";
import { MenuDivider, MenuGroup, MenuItem, checked } from "../shared/ui/Menus";
import { BookIcon, GridIcon, InfoIcon, PinIcon, UndoIcon } from "../shared/ui/Icons";
import { isMenuKey, menuPress } from "../shared/ui/press";
import { menuAnchor } from "../shared/ui/placement";
import { extensionItemId } from "../app/topbarLayout.js";
import "./extensions.css";

export const extensionIcon = (item) => item.icon === "book" ? BookIcon : GridIcon;

// The button on the top bar. A press opens its view, and with "Click again
// to close" a press on an open one closes it.
export function ExtensionButton({ launcher, host }) {
  const { item, view, closeOnRepeat } = launcher;
  const Icon = extensionIcon(item);
  const active = view.location === "dock" ? host.docks.includes(view.key) : host.tab === view.key;
  return (
    <button type="button" className={`iconBtn extensionButton${active ? " activeIcon" : ""}${launcher.iconOnly ? " iconOnly" : ""}`}
      data-extension={item.id} aria-label={item.name} title={item.name}
      onClick={() => active && closeOnRepeat ? host.close(view.key) : host.open(item.id)}
      aria-pressed={closeOnRepeat ? active : undefined} aria-haspopup={view.location === "dialog" ? "dialog" : undefined}>
      <Icon size={16} />{!launcher.iconOnly && <span>{item.name}</span>}
    </button>
  );
}

// A row that opens an extension, in the Extensions menu and the account
// menu. A right-click, a held finger or the menu key opens the menu its
// button on the bar has, `openMenu` App's; with `pin` ({bar, value, edit},
// the top bar) a pin beside the row gives it that button, or takes it away.
export function ExtensionRow({ launcher, host, openMenu, pin }) {
  const { item, show } = launcher;
  const id = extensionItemId(item.id);
  // Asked anywhere on the row, the pin included; it is the opener's menu.
  const menu = (event) => {
    event.preventDefault();
    event.stopPropagation();
    const el = event.currentTarget.closest("button") || event.currentTarget.querySelector("button");
    openMenu({ bar: "topbar", item: id, el, ...menuAnchor(el.getBoundingClientRect()) });
  };
  const press = { ...menuPress(menu), onKeyDown: (event) => { if (isMenuKey(event)) menu(event); } };
  const row = (
    <MenuItem icon={extensionIcon(item)} {...(pin ? null : press)} aria-keyshortcuts="Shift+F10" onClick={() => host.open(item.id)}>{item.name}</MenuItem>
  );
  if (!pin) return row;
  const label = t("Show {name} on the top bar", { name: item.name });
  return (
    <div className="extensionRow" role="none" {...press}>
      {row}
      <button type="button" role="menuitemcheckbox" aria-checked={show} aria-label={label} title={show ? t("Hide its button on the top bar") : t("Show on the top bar")}
        className={`ctlBtn extensionPin${show ? " on" : ""}`} onClick={() => pin.edit((layout) => pin.bar.setShown(layout, id, !show))}>
        <PinIcon size={14} filled={show} />
      </button>
    </div>
  );
}

// The choices of an extension's button, first in its menu on the bar and on
// its tile in Settings. `face` false where it has no button: a phone.
export function extensionChoices({ host, launcher, face = true, close }) {
  const { item, show, iconOnly, view, views, closeOnRepeat } = launcher;
  const change = (patch) => { close(); host.changeButton(item.id, patch); };
  const radio = (key, label, on, patch) => (
    <MenuItem key={key} {...checked(on, "menuitemradio")} onClick={() => change(patch)}>{label}</MenuItem>
  );
  const button = face && show;
  return [
    button && <MenuGroup key="face" label={t("Button shows")}>
      {radio("label", t("Icon and label"), !iconOnly, { iconOnly: false })}
      {radio("icon", t("Icon only"), iconOnly, { iconOnly: true })}
    </MenuGroup>,
    views.length > 1 && <MenuGroup key="view" label={t("Opens")}>
      {views.map((v) => radio(v.id, v.title, v.id === view.id, { view: v.id }))}
    </MenuGroup>,
    button && view.location !== "dialog" && <MenuDivider key="rule" />,
    button && view.location !== "dialog" && <MenuItem key="click" {...checked(closeOnRepeat)}
      onClick={() => change({ closeOnRepeat: !closeOnRepeat })}>{t("Click again to close")}</MenuItem>,
  ];
}

export const extensionDetails = ({ host, launcher, close }) => (
  <MenuItem key="details" icon={InfoIcon} onClick={() => { close(); host.browse(launcher.item.id); }}>{t("Extension details…")}</MenuItem>
);

// The compact More sheet already has every launcher. Dock arrangements
// have no effect there. Secondary views are also listed by the palette.
export function extensionViewItems(host, compact) {
  if (compact) return [];
  return [
    ...host.views.filter((view) => view.location === "dock").map((view) => {
      const open = host.docks.includes(view.key);
      return (
        <MenuItem key={view.key} icon={extensionIcon(view.item)} {...checked(open)}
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
