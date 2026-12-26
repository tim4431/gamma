// Settings → Toolbars: what the bars offer, in which order and where —
// the top bar's buttons, an extension's own among them, the page header's
// and the viewer strip's tools, each arranged as tiles dragged between
// where they show and where they are hidden (BarConfigurator over the shared
// TileEditor, docs/dev/settings.md "Bars: order and modes"), as a right-click on a
// button arranges them in place (app/BarMenu.jsx), then the text
// highlighters, the strip's and the selection bar's buttons, on the same
// editor (TextHighlighters). How things look stays in Appearance; the
// `topbar`, `page-header`, `viewer-tools` and `highlighters` entry points
// open this pane at their section, and `topbar:<id>`, `page-header:<id>` /
// `viewer-tools:<id>` (Customize… on an item) at that item's tile
// (settingsNavigation.js).
import React from "react";
import { PaneHead } from "./SettingsPaneKit";
import { BarConfigurator, GlyphStack } from "./BarConfigurator";
import { TextHighlighters } from "./TextHighlighters";
import { SECTION_PREFS } from "./sectionPrefs.js";
import { useSettingsNav } from "./settingsNav.js";
import { FitWidthIcon, SettingsIcon, SlidersIcon, ZoomInIcon, ZoomOutIcon } from "../shared/ui/Icons";
import { MenuItem } from "../shared/ui/Menus";
import { toolWhere } from "../app/viewerToolItems.js";
import { extensionChoices, extensionDetails } from "../extensions/ExtensionButton";
import { VIEWERS } from "../documents/viewers.js";
import { HighlighterGlyph } from "../pdf/MarkTools.jsx";
import { DEFAULT_PALETTE, normalizePalette } from "../shared/model/palette.js";
import { t } from "../shared/i18n/i18n.js";

// The strip's previews: each viewer whose strip has tools
// (documents/viewers.js), by its word.
const STRIP_PREVIEWS = Object.keys(VIEWERS).filter((kind) => VIEWERS[kind].tools.length).map((kind) => [kind, VIEWERS[kind].word]);
const ZOOM_TRIO = [ZoomOutIcon, ZoomInIcon, FitWidthIcon];

// A phone's bottom bar has no room for some items: their tooltip says so.
const topbarNote = (item) => (item.phone === false ? t("On a phone it is always in More") : "");
// A strip tool's tooltip says which viewers have it; the preview fades it
// where the viewer shown lacks it.
const stripNote = (item) => toolWhere(item);
const stripFade = (item, kind) => (VIEWERS[kind]?.tools.includes(item.id) ? "" : t("Not in the {viewer} viewer", { viewer: t(VIEWERS[kind].word) }));

// `extensions` App's host of them (extensions/useExtensions.js); `leave`
// closes Settings and then acts (an extension's details).
export function ToolbarSettings({ value, extensions, leave }) {
  const nav = useSettingsNav();
  const palette = normalizePalette(value.palette) || DEFAULT_PALETTE;
  const hl = value.textHighlighter;
  const { bars, setStatus } = value;
  const strip = bars["viewer-tools"];
  // A guest has no Inbox and no extensions.
  const offered = (item) => !item.account || value.hasInbox;
  // An extension's tile has the choices its button's own menu has.
  const topbarExtra = ({ launcher }, close) => (launcher ? [
    ...extensionChoices({ host: extensions, launcher, close }),
    extensionDetails({ launcher, close, host: { browse: (id) => leave(() => extensions.browse(id)) } }),
  ] : []);
  // The strip draws Zoom's three buttons together, and a button per shown
  // text highlighter, in its look.
  const stripGlyph = (item) => {
    if (item.id === "zoom") return <GlyphStack icons={ZOOM_TRIO} />;
    if (item.id !== "highlighter" || !hl?.shown?.length) return null;
    return (
      <span className="barMarks">
        {hl.shown.map((p) => <span key={p.id} className="barMark"><HighlighterGlyph preset={p} size={14} /></span>)}
      </span>
    );
  };
  // The text highlighter buttons' menu leads to the highlighters.
  const stripExtra = (item, close) => (item.id === "highlighter" && nav ? [
    <MenuItem key="highlighters" icon={SettingsIcon} onClick={() => { close(); nav.go("highlighters"); }}>{t("Edit highlighters…")}</MenuItem>,
  ] : []);
  // The page header's state chips, which stand before its buttons whenever they apply.
  const headerFixed = [{
    id: "status", label: t("Page status"), glyph: <SlidersIcon size={16} />,
    title: t("The page's editing mode, Notebook, its Zotero and synced-folder chips: shown before the buttons whenever they apply"),
  }];
  return (
    <div className="toolbarSettings">
      <PaneHead title={t("Toolbars")}>
        {t("You can also right-click a button on any of these bars, or hold it with a finger, to move or hide it in place.")}
      </PaneHead>

      <BarConfigurator name="topbar" title={t("Top bar")} scope="account" prefs={SECTION_PREFS.toolbars["Top bar"]}
        bar={bars.topbar} setStatus={setStatus} filter={offered} note={topbarNote} extra={topbarExtra}
        resetSaid={t("Top bar reset.")}
        resetTitle={t("Every button back on the bar in the default order, the sync pill on synced pages, and the page's own buttons in each pane while pages are side by side. An extension's button stays if it has one.")} />

      <BarConfigurator name="page-header" title={t("Page header")} scope="account" prefs={SECTION_PREFS.toolbars["Page header"]}
        bar={bars["page-header"]} setStatus={setStatus} fixed={headerFixed}
        resetSaid={t("Page header reset.")}
        resetTitle={t("Every button back beside the page's title, in the default order")} />

      <BarConfigurator name="viewer-tools" title={t("Viewer tools")} scope="account" prefs={SECTION_PREFS.toolbars["Viewer tools"]}
        bar={strip} setStatus={setStatus}
        previews={STRIP_PREVIEWS} fade={stripFade} glyph={stripGlyph} note={stripNote} extra={stripExtra}
        resetSaid={t("Viewer tools reset.")}
        resetTitle={t("Every tool back on the viewer's strip, in the default order")} />

      <TextHighlighters hl={hl} presets={value.highlightPresets} palette={palette}
        stripHidden={strip.value.modes.highlighter === "hidden"}
        onShowStrip={() => strip.edit((layout) => strip.bar.setShown(layout, "highlighter", true))} />
    </div>
  );
}
