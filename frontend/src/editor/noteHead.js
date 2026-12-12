// A note's head stays where it was across its editor (docs/dev/ui-design.md,
// "Block editor interactions"). A press opens the editor with the pressed
// line kept under the pointer (BlockCmEditor's keepUnderPointer), which
// scrolls the list by as much as the source is taller above that line than
// the rendered view; when the editor closes, the list scrolls so the note's
// head is where the press found it. Not when the list was scrolled while
// the editor was open (the person moved on), nor when another note's editor
// took its place (it keeps its own pressed line where it was).

import { useLayoutEffect, useRef } from "react";
import { scrollingAncestor } from "../shared/lib/scroller.js";
import { DRAG_MIN } from "../shared/ui/press.js";

// What a press may land on and must be left to: its click comes on the
// release, on whatever is under the pointer then.
const CONTROL = "button, a, input, textarea, select, label, summary, [draggable=true], [role=button], [role=link], [role=checkbox], [role=switch], [role=tab], [role=menuitem], [role=option]";

// The press now down: { target, x, y, control, dragged, then }. Another
// button than the primary counts as a press on a control: its menu opens
// on the release (Windows), on what is under the pointer then.
let press = null;
function watchPresses() {
  if (watchPresses.on || typeof window === "undefined") return;
  watchPresses.on = true;
  window.addEventListener("mousedown", (e) => {
    press = { target: e.target, x: e.clientX, y: e.clientY, control: e.button !== 0 || !!e.target?.closest?.(CONTROL), dragged: false, then: null };
  }, true);
  window.addEventListener("mousemove", (e) => {
    if (press && !press.dragged && Math.hypot(e.clientX - press.x, e.clientY - press.y) >= DRAG_MIN) press.dragged = true;
  }, true);
  window.addEventListener("mouseup", () => {
    const done = press;
    press = null;
    // the next task: the release's click has landed where it was pressed
    if (done?.then && !done.dragged) setTimeout(done.then, 0);
  }, true);
  // a native drag (text or an object dragged away) ends with no mouseup
  window.addEventListener("dragstart", () => { press = null; }, true);
}

// The box a press's note scrolls in (the notes list), whether or not it has
// more to show yet, and the row's top in it, for the clickPos the press
// opens the editor with.
export function headOf(row) {
  if (!row) return null;
  watchPresses();
  const list = scrollingAncestor(row, { overflowing: false }) || document.scrollingElement;
  return list ? { row, list, top: row.getBoundingClientRect().top - viewTop(list) } : null;
}

const viewTop = (list) => (list === document.scrollingElement ? 0 : list.getBoundingClientRect().top);

// The row's side: `clickPosRef` is what its editor opens with (and the row
// clears once it has), `editingId` the note whose editor is open in this
// view (null for none), `rowRef` the row's .blockRowWrap. The head is taken
// as the editor opens, after its mount effect placed the pressed line (a
// child's layout effect runs first). A press handed over from a view of the
// page (a tab group made live by it) measured the view's row, gone by now:
// the head is this row at the place the view showed it.
export function useNoteHeadKept(editing, clickPosRef, editingId, rowRef) {
  const kept = useRef(null);
  const open = useRef(editingId);
  open.current = editingId;
  useLayoutEffect(() => {
    if (editing) {
      kept.current = null;
      let head = clickPosRef.current?.head;
      if (head && !head.row.isConnected) head = rowRef.current && { ...headOf(rowRef.current), top: head.top };
      if (!head?.list) return undefined;
      const k = { ...head, after: head.list.scrollTop, moved: false };
      // A scroll of the list away from where the open left it. (The open's
      // own scroll reports later, at the place it left the list.)
      const onScroll = () => { if (Math.abs(head.list.scrollTop - k.after) > 1) k.moved = true; };
      const target = head.list === document.scrollingElement ? window : head.list;
      target.addEventListener("scroll", onScroll, { passive: true });
      kept.current = k;
      return () => target.removeEventListener("scroll", onScroll);
    }
    const k = kept.current;
    kept.current = null;
    if (!k || k.moved) return undefined;
    const closedAt = k.list.scrollTop;
    const putBack = () => {
      if (open.current != null || !k.row.isConnected) return;
      const delta = k.row.getBoundingClientRect().top - viewTop(k.list) - k.top;
      if (Math.abs(delta) >= 1) k.list.scrollTop += delta;
    };
    // Closed by a press in the same list (blur): rows moved between its
    // mousedown and mouseup would lose its click, and text moved under a
    // drag would move the selection it makes. A press on a control keeps
    // the list as it is; any other waits for its release and is dropped
    // when it turned into a drag, or when the list was scrolled meanwhile.
    if (press && k.list.contains(press.target)) {
      if (!press.control) press.then = () => { if (Math.abs(k.list.scrollTop - closedAt) <= 1) putBack(); };
      return undefined;
    }
    putBack();
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- on the editor's open and close
  }, [editing]);
}
