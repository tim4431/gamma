// The top bar's Extensions button (app/topbarItems.js `extensions`): the
// menu of what the enabled extensions open, each with a pin that gives it a
// button of its own, in the order the bar keeps them, then the marketplace
// and Settings → Extensions. While the button is off the bar the account
// menu has these rows instead (App's barMenuRows).
import { t } from "../shared/i18n/i18n.js";
import { MenuDivider, MenuItem, MenuScope } from "../shared/ui/Menus";
import { Popover } from "../shared/ui/Surfaces.jsx";
import { PlusIcon, PuzzleIcon, RefreshIcon, SettingsIcon } from "../shared/ui/Icons";
import { ExtensionRow } from "./ExtensionButton";

// `launchers` the extensions that open something; `top` the top bar
// ({bar, value, edit}); `openMenu` App's, for a row's right-click.
export function ExtensionsMenu({ host, launchers, top, open, onToggle, openMenu, onSettings }) {
  return (
    <span data-popover="extensions" className="popoverAnchor">
      <button type="button" className={`iconBtn ${open ? "activeIcon" : ""}`} data-guide="header.extensions"
        title={t("Extensions — open one, or choose which have a button here")} aria-label={t("Extensions")}
        aria-haspopup="menu" aria-expanded={open} onClick={onToggle}>
        <PuzzleIcon size={16} />
      </button>
      {open ? (
        <Popover as={MenuScope} className="extensionsPopover" aria-label={t("Extensions")}>
          {launchers.length ? (
            <div className="barMenuList" role="group" aria-label={t("Extensions")}>
              {launchers.map((launcher) => <ExtensionRow key={launcher.item.id} host={host} launcher={launcher} openMenu={openMenu} pin={top} />)}
            </div>
          ) : null}
          {launchers.length || host.loading ? null : host.error ? <>
            <div className="popoverHint">{host.error}</div>
            <MenuItem icon={RefreshIcon} onClick={host.reload}>{t("Reload")}</MenuItem>
          </> : <div className="popoverHint">{t("No enabled extension opens anything yet.")}</div>}
          <MenuDivider />
          <MenuItem icon={PlusIcon} onClick={() => host.browse()}>{t("Browse extensions…")}</MenuItem>
          <MenuItem icon={SettingsIcon} onClick={onSettings}>{t("Extension settings…")}</MenuItem>
        </Popover>
      ) : null}
    </span>
  );
}
