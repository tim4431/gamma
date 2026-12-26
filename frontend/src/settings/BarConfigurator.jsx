// A bar arranged as tiles (docs/dev/settings.md "Bars: order and modes"):
// Settings → Toolbars › Top bar, › Page header and › Viewer tools, each a
// TileEditor (TileEditor.jsx) over a defineBar bar
// (shared/model/barLayout.js): this file says what the zones mean for the
// bar and the preview, and draws the miniature over them.
//
// In the one card, under the section's header (its action Reset, whose
// pill offers Undo):
// - a Preview choice, which decides what the zones are: the top bar's One
//   pane ("On the top bar", "In the account menu", and with extensions
//   enabled "In the Extensions menu", the tray of their own buttons), Side
//   by side (and "Beside each pane's tabs") and Phone ("On the bottom bar",
//   "In More", where what the phone's bar has no room for stands muted, out
//   of the drag); the strip's per viewer ("On the strip", "In the ⋯ menu", a
//   tool the viewer lacks faded); the page header has none ("Beside the
//   title", "In the page's ⋯ menu", its state chips muted first);
// - the miniature, a read-only picture of the bar as the layout makes it
//   (the fixed chrome muted, the tile being dragged or whose menu is open
//   marked on it), beside the zones for the strip where the pane has room;
// - the zones of tiles, and a muted line on how they move and what a
//   dashed or a faded tile means while one is drawn.
//
// A drop is one edit, bar.drop (a mode, a place and a move together), and a
// press on a tile's corner bar.setShown, which hides or shows it where it
// stands; the tile's menu adds the item's own choices (barItemRows: how it
// shows, where it stands while side by side outside that preview) and the
// caller's `extra` rows. The zones' words are the ones the bar's own menu
// has (app/barWords.js). `filter` leaves out what does not apply to this
// account (the Inbox without one): it keeps its place in the order.
import React from "react";
import { Section, Segmented } from "./SettingsKit";
import { TileEditor } from "./TileEditor";
import { barItemRows, itemLabel } from "../app/barItemMenu.jsx";
import { BAR_WORDS } from "../app/barWords.js";
import { barIcon } from "../app/barIcons.js";
import { barItemWords } from "./barItemWords.js";
import {
  ArrowLeftIcon, EyeOffIcon, FileTextIcon, HomeIcon, MenuIcon, MoreIcon, PanelTopIcon, PuzzleIcon, SparklesIcon, UserIcon,
} from "../shared/ui/Icons";
import { T, t } from "../shared/i18n/i18n.js";
import "./barConfigurator.css";

const everyItem = () => true;
const noFade = () => "";
// The dialog's phone layout (SettingsDialog.jsx): there the top bar opens
// on its Phone preview, the bar the person uses.
const PHONE_LAYOUT = "(max-width: 620px)";
const onPhone = () => !!globalThis.matchMedia?.(PHONE_LAYOUT).matches;

const TOPBAR_PREVIEWS = [["one", T("One pane")], ["split", T("Side by side")], ["phone", T("Phone")]];
// What a jump names an item's tile by: its label, but for an extension,
// whose name may be a built-in's word, its id (settingsNavigation.js).
const jumpOf = (x) => (x.launcher ? x.id : t(x.label));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Chrome that is always there: drawn muted.
function Fixed({ icon: Icon, className = "" }) {
  return <span className={`barFixed ${className}`}><Icon size={14} /></span>;
}

// A sketch of a page's text: a few lines of different lengths.
function Sketch({ lines = 3, className = "" }) {
  return (
    <span className={`barSketch ${className}`}>
      {Array.from({ length: lines }, (_, i) => <span key={i} className="barSketchLine" />)}
    </span>
  );
}

// The bar as the layout makes it, a picture: `chips(zone)` its items in a
// zone; `more` whether its ⋯ shows (the strip's, the page header's).
function Miniature({ frame, preview, chips, more }) {
  if (frame === "strip") {
    return (
      <div className="barWin viewer">
        <div className="barMiniStrip">{chips("bar")}{more ? <Fixed icon={MoreIcon} /> : null}</div>
        <span className="barMiniSheet"><Sketch lines={6} /></span>
      </div>
    );
  }
  if (frame === "header") {
    return (
      <div className="barWin pageHead">
        <div className="barMiniHead">
          <span className="barMiniTitle">{t("Patterns in nature")}</span>
          <span className="barMiniHeadBtns">{chips("bar")}{more ? <Fixed icon={MoreIcon} /> : null}</span>
        </div>
        <div className="barWinBody"><Sketch lines={2} /></div>
      </div>
    );
  }
  if (preview === "phone") {
    return (
      <div className="barWin phone">
        <div className="barWinBody tall"><Sketch lines={4} /></div>
        <div className="barMini phoneBar">
          <span className="barMiniViews"><Fixed icon={HomeIcon} /><Fixed icon={FileTextIcon} /><Fixed icon={SparklesIcon} /></span>
          {chips("bar")}
          <Fixed icon={MenuIcon} className="more" />
        </div>
      </div>
    );
  }
  const split = preview === "split";
  const pane = (on) => (
    <div className="barMiniPane">
      <div className="barMiniPaneBar">
        <span className="barMiniTabs"><span className={`barMiniTab${on ? " on" : ""}`} /></span>
        {chips("pane")}
      </div>
      <div className="barWinBody"><Sketch /></div>
    </div>
  );
  return (
    <div className="barWin">
      <div className="barMini top">
        <Fixed icon={HomeIcon} /><Fixed icon={ArrowLeftIcon} className="back" />
        <span className="barMiniTabs">{split ? null : <><span className="barMiniTab on" /><span className="barMiniTab" /></>}</span>
        {chips("bar")}
        <Fixed icon={UserIcon} className="avatar" />
      </div>
      {split ? <div className="barMiniPanes">{pane(true)}{pane(false)}</div> : <div className="barWinBody"><Sketch lines={2} /></div>}
    </div>
  );
}

// The frame each bar is drawn in: the top bar's has the previews One pane,
// Side by side and Phone, the strip's one per viewer, the header's none.
const FRAMES = { topbar: "topbar", "page-header": "header", "viewer-tools": "strip" };

// `name` the bar's, as in app/barWords.js, and `bar`, {bar, value, edit},
// the one App draws it from (app/useToolbars.js). For the strip `previews`
// [[id, word]] and `fade(item, preview)`, the words why a tool is faded
// there, "" where it applies. `glyph(item)` an item's own drawing on the
// miniature (the strip's zoom trio, its highlighters), else its icon;
// `note(item, preview)` words for its tile's tooltip, after its hint
// (barItemWords.js); `extra(item, close)` rows of its tile's menu; `fixed`
// the header's muted tiles before its items. `setStatus(msg, action)` the
// app's pill, for Reset's Undo (`resetSaid`).
export function BarConfigurator({ name, bar: { bar, value: layout, edit }, setStatus, title, scope, prefs, resetTitle, resetSaid,
  glyph, filter = everyItem, previews, fade = noFade, note, extra, fixed,
}) {
  const frame = FRAMES[name];
  const strip = frame === "strip";
  const header = frame === "header";
  const choices = strip ? previews : header ? null : TOPBAR_PREVIEWS;
  const [preview, setPreview] = React.useState(() => (frame === "topbar" && onPhone() ? "phone" : choices?.[0][0] || ""));
  const phone = frame === "topbar" && preview === "phone";
  const where = frame === "topbar" ? { split: preview === "split", phone } : {};
  // what the phone's bar has no room for is not moved in its preview
  const roomless = (x) => phone && x.phone === false;
  const movable = (x) => filter(x) && !roomless(x);
  const all = layout.order.map(bar.item).filter(filter);
  const items = all.filter((x) => !roomless(x));
  const words = BAR_WORDS[phone ? "phone" : name].zones;
  // the trays that are the bar's whatever is in them, and those of items it has
  const trays = ["menu", ...new Set(items.map(bar.trayOf).filter((id) => id !== "menu"))];
  const zoneIds = ["bar", ...(preview === "split" ? ["pane"] : []), ...trays];
  const faded = (x) => (strip ? fade(x, preview) : "");
  const glyphOf = (x, size = 16) => React.createElement(barIcon(name, x), { size });

  const apply = (next) => {
    if (same(next, layout)) return false;
    edit(next);
    return true;
  };
  const reset = () => {
    edit(bar.reset(layout));
    setStatus?.(resetSaid, { label: t("Undo"), run: () => edit(layout) });
  };
  const EMPTY_TRAY = { menu: t("Nothing hidden. Drag a tile here to hide it."), extensions: t("Every extension has its button on the bar.") };
  const STAYS = { pane: t("It stays on the top bar"), extensions: t("Only an extension's own button goes there") };

  const zones = zoneIds.map((id) => ({
    id, label: t(words[id][0]), tray: trays.includes(id),
    // a tray is only for its own: a tile's menu names no other
    moveTo: (item) => (trays.includes(id) && bar.trayOf(bar.item(item)) !== id ? "" : t(words[id][1])),
    icon: id === "menu" ? (phone ? MenuIcon : EyeOffIcon) : id === "pane" ? PanelTopIcon : id === "extensions" ? PuzzleIcon : null,
    accepts: (item) => bar.accepts(item, id, where),
    why: (item) => (id === "menu" && bar.item(item).launcher ? t("An extension's button goes in the Extensions menu") : STAYS[id]),
    empty: EMPTY_TRAY[id] || t("Drag a tile here"),
    // where that menu's rows are while its button is hidden
    detail: id === "extensions" && layout.modes.extensions === "hidden" ? t("Part of the account menu while Extensions is hidden") : "",
    fixed: id === "menu" && phone ? all.filter(roomless).map((x) => ({
      id: x.id, label: itemLabel(x), jump: jumpOf(x), glyph: glyphOf(x),
      title: t("A phone's bar has no room for {label}: it is always in More", { label: itemLabel(x) }),
    })) : id === "bar" && fixed ? fixed : undefined,
    fixedAt: header ? "start" : undefined,
  }));
  const tile = (x) => {
    const auto = layout.modes[x.id] === "auto";
    const off = faded(x);
    const label = itemLabel(x);
    const { hint } = barItemWords(name, x.id);
    return {
      label, jump: jumpOf(x), glyph: glyphOf(x), auto, faded: !!off,
      title: [hint ? `${label}: ${t(hint)}` : label, auto ? t(bar.modeTip(x, "auto")) : "", note?.(x, preview) || "", off].filter(Boolean).join("\n"),
      state: [auto ? t(bar.modeLabel(x, "auto")) : "", off].filter(Boolean).join(", "),
    };
  };
  const menuTop = (x, close) => [
    ...barItemRows({ bar, value: layout, id: x.id, onChange: edit, close, places: preview !== "split" }),
    ...(extra?.(x, close) || []),
  ];
  const corner = (x) => {
    const shown = layout.modes[x.id] !== "hidden";
    const to = shown ? bar.trayOf(x) : bar.zoneOf(bar.setShown(layout, x.id, true), x.id, where);
    return { label: t(words[to][1]), run: () => apply(bar.setShown(layout, x.id, !shown)) };
  };
  // The miniature's chips in a zone, the dragged or menu's tile marked.
  const shownIn = (z) => all.filter((x) => bar.zoneOf(layout, x.id, where) === z);
  const stage = (active) => (
    <Miniature frame={frame} preview={preview}
      more={(strip || header) && all.some((x) => layout.modes[x.id] === "hidden" && !faded(x))}
      chips={(z) => (
        <span className="barZone">
          {shownIn(z).map((x) => (
            <span key={x.id} className={`barChip${layout.modes[x.id] === "auto" ? " auto" : ""}${faded(x) ? " faded" : ""}${active === x.id ? " active" : ""}`}>
              {glyph?.(x) || glyphOf(x, 14)}
            </span>
          ))}
        </span>
      )} />
  );
  const autoDrawn = items.some((x) => layout.modes[x.id] === "auto");
  const fadedOne = items.find((x) => faded(x));
  // How a tile is moved is said once, under the pane's first bar.
  const how = frame === "topbar";
  const caption = how || autoDrawn || fadedOne ? (
    <>
      {how ? <span>{t("Drag a tile to move or hide it, or press it for more")}</span> : null}
      {autoDrawn ? <span className="barLegend"><span className="barLegendMark auto" />{t("Shows only when it has something to show")}</span> : null}
      {fadedOne ? <span className="barLegend"><span className="barLegendMark faded" />{faded(fadedOne)}</span> : null}
    </>
  ) : null;
  return (
    <Section title={title} scope={scope} prefs={prefs} plain
      action={(
        <button type="button" className="uiBtn sm" disabled={bar.isDefault(layout)} title={resetTitle} onClick={reset}>
          {t("Reset")}
        </button>
      )}>
      <TileEditor label={title} frame={frame} className="barTiles" stage={stage} zones={zones} items={items}
        zoneOf={(id) => bar.zoneOf(layout, id, where)} tile={tile} corner={corner} menuTop={menuTop} caption={caption}
        onDrop={(id, zone, to) => apply(bar.drop(layout, id, zone, to, { ...where, isVisible: movable }))}
        head={choices ? (
          <div className="barPreview" role="group" aria-label={t("Preview")}>
            <span className="barPreviewLabel" aria-hidden="true">{t("Preview")}</span>
            <Segmented value={preview} onChange={setPreview} options={choices} />
          </div>
        ) : null} />
    </Section>
  );
}

// A chip that stands for several buttons the bar keeps together (the
// strip's Zoom: zoom out, zoom in and fit), drawn as they stand.
export function GlyphStack({ icons }) {
  return <span className="barStack">{icons.map((Icon, i) => <Icon key={i} size={14} />)}</span>;
}
