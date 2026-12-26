// What the configurable bars call their places and their menus' rows, one
// vocabulary for the menu a button opens in place (app/BarMenu.jsx) and for
// Settings → Toolbars (settings/BarConfigurator.jsx): hiding Search reads
// "Hide in the account menu" in both. Per bar, `zones`: where an item can
// stand (shared/model/barLayout.js zoneOf), each [its box's head in
// Settings, the row that moves an item there]; `customize`, the row that
// opens Settings at the bar; `list`, the name of the list of its buttons.
// `phone` is the top bar as a phone has it, along the bottom.
import { T } from "../shared/i18n/locales.js";

// The tray of the extensions' own buttons, the top bar's second.
const EXTENSIONS = [T("In the Extensions menu"), T("Hide in the Extensions menu")];

export const BAR_WORDS = Object.freeze({
  topbar: {
    zones: {
      bar: [T("On the top bar"), T("Show on the top bar")],
      pane: [T("Beside each pane's tabs"), T("Show beside each pane's tabs")],
      menu: [T("In the account menu"), T("Hide in the account menu")],
      extensions: EXTENSIONS,
    },
    customize: T("Customize top bar…"), list: T("Buttons on the top bar"),
  },
  phone: {
    zones: { bar: [T("On the bottom bar"), T("Show on the bottom bar")], menu: [T("In More"), T("Hide in More")], extensions: EXTENSIONS },
    customize: T("Customize top bar…"), list: T("Buttons on the bottom bar"),
  },
  "page-header": {
    zones: { bar: [T("Beside the title"), T("Show beside the title")], menu: [T("In the page's ⋯ menu"), T("Hide in the page's ⋯ menu")] },
    customize: T("Customize page header…"), list: T("Buttons beside the title"),
  },
  "viewer-tools": {
    zones: { bar: [T("On the strip"), T("Show on the strip")], menu: [T("In the ⋯ menu"), T("Hide in the ⋯ menu")] },
    customize: T("Customize viewer tools…"), list: T("Buttons on the strip"),
  },
});
