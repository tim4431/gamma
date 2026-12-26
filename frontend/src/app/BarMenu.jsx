// The menu of a configurable bar (docs/dev/settings.md "Bars: order and
// modes"), the one menu of the top bar, a pane's strip, the page header and
// the viewer's strip: a right-click, a held finger or the menu key asks for
// it (app/barPress.js), on a button or on the bar itself.
//
// On a button: its own choices (barItemRows, an extension's `own`), Move
// earlier and Move later among the buttons drawn beside it, the row that
// hides it, naming where it goes (barWords.js), then the bar's list of
// buttons as a flyout and Customize…, Settings at that item's tile. On the
// bar itself: what the bar offers as a whole (`space`: Split right, Join
// panes), the list of its buttons, a tick for each one shown, and
// Customize…. Moves and ticks leave the menu open, to go on; hiding from
// the button's own menu closes it and says where the button went, with Undo.
//
// `target` is the bar as it stands (App's barTargets): {name, bar, value,
// edit} of app/useToolbars.js; `offered`, the ids of its items that apply
// here; `words`, its entry of barWords.js, with `hideWords` for a tray whose
// items are somewhere else just now; `phone`; `own(item, close)`, an item's
// further rows, [choices, more]; `space`, rows of the bar itself;
// `vertical`, a bar running down; `say(msg, undo)`; `customize(item)`. A control whose right-click already has a menu
// (the translate button, a text highlighter) ends that menu with
// ArrangeRows, the same rows in a flyout.
import React, { useEffect, useId, useLayoutEffect, useState } from "react";
import { ContextMenu, MenuItem, SubMenuItem, checked, menuGroups } from "../shared/ui/Menus";
import { ArrowLeftIcon, ArrowRightIcon, ChevronDownIcon, ChevronUpIcon, EyeIcon, EyeOffIcon, PanelTopIcon, SettingsIcon } from "../shared/ui/Icons";
import { stepIndex, tabbables, trapDialogTab } from "../shared/ui/listKeys.js";
import { sameJson } from "../shared/lib/keepIfSame.js";
import { t } from "../shared/i18n/i18n.js";
import { barIcon } from "./barIcons.js";
import { barItemRows, itemLabel } from "./barItemMenu.jsx";
import { buttonAfter, drawnBeside } from "./barPress.js";

// An item a phone's bar has no room for is not arranged there.
const arranged = (target, x) => !(target.phone && x.phone === false);

// The items drawn beside item `id` (barPress.js drawnBeside), read off the
// bar again after each change: a tick in the list hides or shows one while
// the menu is open.
function useBeside(id, el) {
  const [beside, setBeside] = useState([]);
  useLayoutEffect(() => {
    const next = id ? drawnBeside(id, el) : [];
    setBeside((cur) => (sameJson(cur, next) ? cur : next));
  });
  return beside;
}

// Moving and hiding `x`, `beside` the items drawn beside it. At an end of
// the bar the row that would go past it stays, marked off, for the focus it
// may have. `close` runs before the item is hidden; Undo gives back the very
// mode it had.
function moveRows(target, x, beside, close) {
  const { bar, value, edit, words, hideWords, vertical, say } = target;
  if (!arranged(target, x)) return [];
  const mode = value.modes[x.id];
  const tray = bar.trayOf(x);
  const at = beside.indexOf(x.id);
  const mover = (key, by, icon, label) => {
    const end = !beside[at + by];
    return (
      <MenuItem key={key} icon={icon} aria-disabled={end || undefined}
        onClick={() => { if (!end) edit((layout) => bar.step(layout, x.id, by, bar.read(layout).order.filter((id) => beside.includes(id)))); }}>{label}</MenuItem>
    );
  };
  const hide = () => {
    close();
    edit((layout) => bar.setShown(layout, x.id, false));
    say(t("{label} is hidden.", { label: itemLabel(x) }), () => edit((layout) => bar.setMode(layout, x.id, mode)));
  };
  const row = at >= 0 && beside.length > 1;
  return [
    row && mover("earlier", -1, vertical ? ChevronUpIcon : ArrowLeftIcon, t("Move earlier")),
    row && mover("later", 1, vertical ? ChevronDownIcon : ArrowRightIcon, t("Move later")),
    mode === "hidden"
      ? <MenuItem key="show" icon={EyeIcon} onClick={() => { close(); edit((layout) => bar.setShown(layout, x.id, true)); }}>{t(words.zones.bar[1])}</MenuItem>
      : <MenuItem key="hide" icon={EyeOffIcon} onClick={hide}>{t(hideWords?.[tray] || words.zones[tray][1])}</MenuItem>,
  ];
}

// A row per button the bar can show here, ticked while it does.
const listRows = (target) => target.offered.map(target.bar.item).filter((item) => arranged(target, item)).map((item) => {
  const { id } = item;
  const on = target.value.modes[id] !== "hidden";
  return (
    <MenuItem key={id} icon={barIcon(target.name, item)} {...checked(on)}
      onClick={() => target.edit((layout) => target.bar.setShown(layout, id, !on))}>{itemLabel(item)}</MenuItem>
  );
});

const customizeRow = (target, x, close) => (
  <MenuItem key="customize" icon={SettingsIcon} onClick={() => { close(); target.customize(x?.id); }}>{t(target.words.customize)}</MenuItem>
);

// The bar's rows at the end of a button's own menu, as a flyout.
export function ArrangeRows({ target, id, close }) {
  const x = target.bar.item(id);
  const beside = useBeside(id);
  return (
    <SubMenuItem id="arrange" icon={PanelTopIcon} label={t("Arrange")}>
      {menuGroups(moveRows(target, x, beside, close), [customizeRow(target, x, close)])}
    </SubMenuItem>
  );
}

const accountButton = () => document.querySelector('[data-guide="header.account"]');
const focusOn = (el) => (el?.isConnected ? el : accountButton())?.focus({ preventScroll: true });

export function BarMenu({ menu, target, onClose }) {
  const id = useId();
  const x = menu.item ? target.bar.item(menu.item) : null;
  const beside = useBeside(menu.item, menu.el);
  const gone = !!menu.item && !x; // its extension was turned off meanwhile
  // The menu takes the focus in the frame after it opens (ContextMenu is
  // laid out hidden until it is placed), unless a row has it already: the
  // keys or a press that reached one first keep it.
  useEffect(() => {
    if (gone) { onClose(); return undefined; }
    const frame = requestAnimationFrame(() => {
      const el = document.getElementById(id);
      if (el && !el.contains(document.activeElement)) tabbables(el)[0]?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [menu, id, gone, onClose]);
  if (gone) return null;

  // Closing hands the focus the menu took back to the button it is about;
  // one that goes with it, to the button after. The bar itself has none.
  function close() {
    const active = document.activeElement;
    const after = buttonAfter(menu.el);
    onClose();
    if (!menu.el || (active !== document.body && !document.getElementById(id)?.contains(active))) return;
    focusOn(menu.el);
    requestAnimationFrame(() => { if (!menu.el.isConnected) focusOn(after); });
  }
  function keys(event) {
    const rows = tabbables(event.currentTarget);
    const at = stepIndex(event.key, rows.indexOf(document.activeElement), rows.length, { wrap: true });
    if (at === null) { trapDialogTab(event); return; }
    event.preventDefault();
    event.stopPropagation();
    rows[at].focus();
  }
  const [choices = [], more = []] = (x && target.own?.(x, close)) || [];
  const list = x && !arranged(target, x) ? [] : listRows(target);
  return (
    <ContextMenu id={id} aria-label={x ? t("Actions for {name}", { name: itemLabel(x) }) : t(target.words.list)}
      x={menu.x} y={menu.y} flipY={menu.flipY} onClose={close} onKeyDown={keys}>
      {x ? menuGroups(
        [...barItemRows({ bar: target.bar, value: target.value, id: x.id, onChange: target.edit, close, places: !target.phone }), ...choices],
        moveRows(target, x, beside, close),
        more,
        list.length ? [
          <SubMenuItem key="list" id="bar-list" icon={PanelTopIcon} label={t(target.words.list)}>{list}</SubMenuItem>,
          customizeRow(target, x, close),
        ] : [],
      ) : menuGroups(
        (target.space || []).map((row) => row && row(close)),
        [<div key="list" className="barMenuList" role="group" aria-label={t(target.words.list)}>{list}</div>],
        [customizeRow(target, null, close)],
      )}
    </ContextMenu>
  );
}
