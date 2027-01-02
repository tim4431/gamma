// The glyph of a configurable bar's item (barIcon), by bar and item id: their
// tiles in Settings → Toolbars, their rows in the bars' menus
// (app/BarMenu.jsx), and the buttons of a pane whose page is a view while
// pages are side by side (App's paneStandIns), which stand for the live
// pane's own until a press makes their pane live. An extension's button
// has the glyph its package names.
import { extensionIcon } from "../extensions/ExtensionButton";
import {
  ActivityIcon, BellIcon, CloudIcon, ExportIcon, FileTextIcon, HighlightIcon, InfoIcon, LanguagesIcon, LinkIcon, MenuIcon, MessageSquareIcon,
  MicIcon, PaperclipIcon, PenIcon, PlusIcon, PuzzleIcon, SearchIcon, SheetIcon, TextCursorIcon, TrashIcon, VoiceIcon, ZoomInIcon,
} from "../shared/ui/Icons";

const BAR_ICONS = Object.freeze({
  topbar: {
    add: PlusIcon, tasks: ActivityIcon, search: SearchIcon, share: LinkIcon, sync: CloudIcon, inbox: BellIcon, view: MenuIcon,
    live: VoiceIcon, extensions: PuzzleIcon,
  },
  "page-header": { comment: MessageSquareIcon, attach: PaperclipIcon, info: InfoIcon, export: ExportIcon, delete: TrashIcon },
  "viewer-tools": {
    zoom: ZoomInIcon, ink: PenIcon, record: MicIcon, highlighter: HighlightIcon, translate: LanguagesIcon, paper: SheetIcon,
    notesView: FileTextIcon, selectMode: TextCursorIcon,
  },
});

export const barIcon = (bar, item) => (item.launcher ? extensionIcon(item.launcher.item) : BAR_ICONS[bar][item.id]);
