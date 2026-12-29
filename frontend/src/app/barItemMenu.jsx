// A bar item's rows in a menu, the same wherever the menu opens (docs/dev/
// settings.md "Bars: order and modes"): on the bar, from the button itself
// (app/BarMenu.jsx), and on the item's tile in Settings (settings/
// BarConfigurator.jsx). `bar` is a configurable bar's rules and `value` its
// layout (app/useToolbars.js); each row stores the layout at once.
import { MenuGroup, MenuItem, checked } from "../shared/ui/Menus";
import { t } from "../shared/i18n/i18n.js";

// An item's word: an extension's button has a name, never translated.
export const itemLabel = (x) => x.name ?? t(x.label);

// The item's own choices. One shown that has more than one way to show (the
// sync pill's Synced pages and Every page; Background tasks' and the
// Inbox's Always and their auto) has a radio row per shown mode under Show,
// in the bar's one order; one offering places a radio row per place under
// While side by side. A hidden item has none: showing it is a move.
// `onChange` takes the next layout, `places` is false where the caller
// offers the places another way (Settings' side-by-side preview, whose
// zones are the places) or has none (a phone).
export function barItemRows({ bar, value, id, onChange, close, places = true }) {
  const x = bar.item(id);
  const layout = bar.read(value);
  const mode = layout.modes[id];
  if (!x || mode === "hidden") return [];
  const radio = (key, on, label, tip, next) => (
    <MenuItem key={key} {...checked(on, "menuitemradio")} title={tip ? t(tip) : undefined}
      onClick={() => { close?.(); onChange(next); }}>{t(label)}</MenuItem>
  );
  const shown = bar.modesOf(x).filter((m) => m !== "hidden");
  const where = places ? bar.placesOf(x) : null;
  return [
    shown.length > 1 ? (
      <MenuGroup key="modes" label={t("Show")}>
        {shown.map((m) => radio(m, mode === m, bar.modeLabel(x, m), bar.modeTip(x, m), bar.setMode(layout, id, m)))}
      </MenuGroup>
    ) : null,
    where ? (
      <MenuGroup key="places" label={t("While side by side")}>
        {where.map((p) => radio(p, layout.places[id] === p, bar.placeLabel(p), bar.placeTip(p), bar.setPlace(layout, id, p)))}
      </MenuGroup>
    ) : null,
  ].filter(Boolean);
}
