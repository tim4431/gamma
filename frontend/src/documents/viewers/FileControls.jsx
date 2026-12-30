// The code view's buttons and key labels. Use the same icons, language
// and keybinding conventions as the rest of the app.
import React, { forwardRef, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { EditorView } from "@codemirror/view";
import { ariaShortcut, chordFromEvent, chordLabel, normalizeChord } from "../../shared/lib/hotkeys.js";
import { localeTag } from "../../shared/i18n/i18n.js";
import { AlertCircleIcon, CheckIcon, ChevronDownIcon, ChevronUpIcon, CircleIcon, DownloadIcon, HistoryIcon,
  EyeIcon, LockIcon, RefreshIcon, SearchIcon, SplitColumnsIcon, TypeIcon, WrapTextIcon, XIcon } from "../../shared/ui/Icons";

const icons = {
  find: SearchIcon, wrap: WrapTextIcon, download: DownloadIcon, close: XIcon, chevronUp: ChevronUpIcon,
  chevronDown: ChevronDownIcon, warning: AlertCircleIcon, error: AlertCircleIcon, check: CheckIcon,
  history: HistoryIcon, compare: SplitColumnsIcon, lock: LockIcon, retry: RefreshIcon, ring: CircleIcon,
  spinner: RefreshIcon, render: TypeIcon, preview: EyeIcon,
};
const glyphs = { matchCase: "Aa", wholeWord: "ab", regex: ".*" };

export function Icon({ name, className }) {
  const cls = cx("ec-icon", `ec-icon--${name}`, className);
  if (glyphs[name]) return <span className={cx(cls, "ec-glyph")} aria-hidden="true">{glyphs[name]}</span>;
  const Graphic = name === "dot" ? CircleIcon : icons[name];
  return <Graphic className={cls} aria-hidden="true" focusable="false" />;
}

export const number = (n) => n.toLocaleString(localeTag());
export const matchShortcut = (event, chord) => chordFromEvent(event) === normalizeChord(chord);

export function cx(...parts) {
  return parts.filter(Boolean).join(" ");
}

export const IconButton = forwardRef(function IconButton(
  { icon, label, shortcut, pressed, className, children, ...rest },
  ref,
) {
  const tip = shortcut ? `${label} (${chordLabel(shortcut)})` : label;
  return (
    <button
      ref={ref}
      type="button"
      className={cx(icon === "close" ? "uiClose" : "ctlBtn", "ec-iconbtn", className)}
      aria-label={label}
      aria-pressed={pressed === undefined ? undefined : !!pressed}
      aria-keyshortcuts={shortcut ? ariaShortcut(shortcut) : undefined}
      title={tip}
      {...rest}
    >
      <Icon name={icon} />
      {children}
    </button>
  );
});

const HOST_VARIANT = { quiet: "ghost", outline: "", primary: "primary", danger: "primary danger" };

export const TextButton = forwardRef(function TextButton({ variant = "quiet", className, children, ...rest }, ref) {
  return (
    <button ref={ref} type="button" className={cx("uiBtn", "sm", HOST_VARIANT[variant], "ec-btn", className)} {...rest}>
      {children}
    </button>
  );
});

export function usePrevious(value) {
  const ref = useRef(undefined);
  useEffect(() => { ref.current = value; });
  return ref.current;
}

// Read a slice of CodeMirror's state (or focus). React checks the
// snapshot on each update and renders only when that slice changes.
export function useFileSnapshot(updates, snapshot) {
  const subscribe = useCallback((notify) => {
    updates.add(notify);
    return () => { updates.delete(notify); };
  }, [updates]);
  return useSyncExternalStore(subscribe, snapshot);
}

// Whether the offset `pos` of `view` is on screen: its character inside
// the scroller's box. CodeMirror draws lines past the screen too, which
// view.visibleRanges counts; a line it has not drawn is not on screen. A
// jump scrolls to what is not (TextViewer.jsx), and Find's typing starts
// from the selection only while it is (FindPanel.jsx).
export function inSight(view, pos) {
  const at = view.coordsAtPos(pos), box = view.scrollDOM.getBoundingClientRect();
  return !!at && at.top >= box.top && at.bottom <= box.bottom;
}

// How long what a jump lands on flashes in a file's view (ms; the PDF's).
export const FLASH_MS = 1200;

// A state that goes back to `empty` `ms` after each new value: a jump's
// flash, a passing notice.
export function useFleeting(ms, empty = null) {
  const [value, set] = useState(empty);
  useEffect(() => {
    if (!value) return undefined;
    const timer = setTimeout(() => set(empty), ms);
    return () => clearTimeout(timer);
  }, [value, ms, empty]);
  return [value, set];
}

// Compare and Find resize the scroller. Reveal the caret once CodeMirror
// has measured the new viewport, even if the window was also resized.
function afterLayoutSettles(el, cb) {
  let frame, next;
  const cancel = () => {
    observer.disconnect();
    cancelAnimationFrame(frame);
    cancelAnimationFrame(next);
    clearTimeout(timer);
  };
  const finish = () => { cancel(); cb(); };
  const kick = () => {
    cancelAnimationFrame(frame);
    cancelAnimationFrame(next);
    frame = requestAnimationFrame(() => { next = requestAnimationFrame(finish); });
  };
  const observer = new ResizeObserver(kick);
  const timer = setTimeout(finish, 400);
  observer.observe(el);
  kick();
  return cancel;
}

export function useFileFocus(view, compare, find) {
  const was = useRef({ compare, find });
  const inComparison = useRef(false);
  useLayoutEffect(() => {
    if (!view || !compare) return undefined;
    const root = view.dom.closest(".docTextView"), doc = view.dom.ownerDocument;
    const record = (e) => {
      inComparison.current = !!(root?.contains(e.target) && e.target.closest?.(".ec-compare"));
    };
    doc.addEventListener("focusin", record, true);
    return () => doc.removeEventListener("focusin", record, true);
  }, [view, compare]);
  useLayoutEffect(() => {
    const closed = was.current;
    was.current = { compare, find };
    if (!view?.dom.isConnected || !view.dom.getClientRects().length) return undefined;
    // CodeMirror's closeSearchPanel already restores focus when it came
    // from the Find row. Do not steal it from another control after an
    // asynchronous Apply, or when a disclosure button closed a panel.
    const fromFind = closed.find && !find && view.hasFocus;
    const fromCompare = closed.compare && !compare && inComparison.current;
    if (!fromCompare && !fromFind) return undefined;
    const doc = view.dom.ownerDocument;
    if (!view.hasFocus && doc.activeElement && doc.activeElement !== doc.body) return undefined;
    // Accept the next keystroke immediately. Only scrolling needs to wait.
    if (!view.composing) view.focus();
    const reveal = () => {
      if (view.hasFocus && !view.composing && view.dom.isConnected) {
        view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head, { y: "nearest", x: "nearest" }) });
      }
    };
    const stop = afterLayoutSettles(view.scrollDOM, () => {
      if (view.composing) view.contentDOM.addEventListener("compositionend", reveal, { once: true });
      else reveal();
    });
    return () => { stop(); view.contentDOM.removeEventListener("compositionend", reveal); };
  }, [view, compare, find]);
}
