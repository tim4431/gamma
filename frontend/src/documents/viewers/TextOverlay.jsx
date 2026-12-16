// What the code view draws beside its text (docs/dev/documents.md
// "Viewers", docs/dev/comments.md "The margin"), in two layers, since the
// scroller scrolls both ways when lines do not wrap: what belongs to the
// text rides with it, the column does not.
//
// The badges (`.docTextOverlay`) lie inside CodeMirror's scroller over the
// content's box, so they scroll with the text both ways: a NoteBadge past
// a range's last character (a lost range's beside its tag) for a range
// with a note, or with threads no card shows (a phone, no room).
//
// The comment column (`.docTextMarginHost`) stands outside the scroller, in
// the band at the view's right edge the scroller leaves it while it stands
// (`onBeside`: the viewer ends the scroller where the column begins), so a
// long line scrolls sideways inside the text's own box and never under the
// cards: a track moved with the text vertically alone (translateY of the
// scroller's scrollTop, written on its scroll event, no render), holding the
// one CommentMarginSlot, whose cards stand level with their ranges' first
// lines as they are drawn now (textMarks.js highlightPlaces: moved with
// their text by the typing or a new version; `topOf`, in the content's px,
// as the badges are). A wheel over the
// band scrolls the text, as over the PDF's column. It stands while a range
// has an open thread or a new comment's card and the view has room for it
// beside the text. Every place is read in CodeMirror's measure phase, again
// as its geometry, viewport or text changes.
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CommentMarginContext, CommentMarginSlot, MarginStackContext, createMarginStack } from "../../comments/marginSlot";
import NoteBadge from "../../comments/NoteBadge.jsx";
import { LINE_PX, innerScrolls } from "../../shared/lib/smoothWheel.js";
import { hasRoom, highlightPlaces, standingLine } from "./textMarks.js";

const EMPTY = Object.freeze([]);

const sameMap = (a, b) => a.size === b.size && [...a].every(([k, v]) => {
  const w = b.get(k);
  return typeof v === "object" ? !!w && v.x === w.x && v.y === w.y : v === w;
});
const sameLayout = (a, b) => !!a && !!b && ["left", "top", "width", "height", "gutterW", "viewW", "scrollerTop", "scrollerH"]
  .every((k) => a[k] === b[k]) && sameMap(a.tops, b.tops) && sameMap(a.badges, b.badges);

// `view` the EditorView; `updates` the viewer's set of update listeners;
// `regions`, `anchors`, `commentMargin`, `marginRef`, `onMarginLost`,
// `onRegionJump`, `onRegionContext`, `onRegionThread` as TextViewer takes
// them; `phone` a phone's layout (no column); `onBeside(on)` says whether
// the column stands.
export default function TextOverlay({ view, updates, phone = false, regions = EMPTY, anchors = EMPTY, commentMargin = null, marginRef = null,
  onMarginLost = null, onRegionJump = null, onRegionContext = null, onRegionThread = null, onBeside = null }) {
  const [layout, setLayout] = useState(null);
  // The room is the view's, which the column standing does not change (the
  // scroller narrows beside it).
  const room = !!layout && !phone && hasRoom(layout.viewW, layout.gutterW);
  const target = commentMargin?.target || null;
  const composing = target?.compose ? target.blockId : "";
  const beside = !!commentMargin && room && anchors.some((a) => a.threadCount > 0 || a.id === composing);
  const carded = (h) => beside && (h.threadCount > 0 || composing === h.id);
  const badged = regions.filter((h) => h.hasNote || (h.threadCount && !carded(h)));

  // What the measure reads: the cards' lines and the badges' places.
  const wanted = useRef({ anchors, badged });
  wanted.current = { anchors, badged };
  const key = useMemo(() => ({}), []);
  const measure = useRef(null);
  measure.current = () => view.requestMeasure({
    key,
    read(v) {
      const content = v.contentDOM, scroller = v.scrollDOM, doc = v.state.doc;
      if (!scroller.clientWidth) return null; // the pane is closed: the places stand as they were
      const pad = content.offsetTop + v.documentPadding.top;
      const box = content.getBoundingClientRect();
      const tops = new Map();
      const places = highlightPlaces(v.state); // where each range is drawn now, the typing or a new version moving it
      for (const a of wanted.current.anchors) {
        const n = places.get(a.id)?.line || standingLine(a.position, doc.lines);
        if (n) tops.set(a.id, pad + v.lineBlockAt(doc.line(n).from).top);
      }
      const badges = new Map();
      for (const h of wanted.current.badged) {
        const end = badgeEnd(v, places.get(h.id), box);
        if (end) badges.set(h.id, end);
      }
      return {
        left: content.offsetLeft, top: content.offsetTop, width: Math.max(content.offsetWidth, content.scrollWidth), height: content.offsetHeight,
        gutterW: content.offsetLeft, viewW: v.dom.clientWidth, scrollerTop: scroller.offsetTop, scrollerH: scroller.clientHeight, tops, badges,
      };
    },
    write(next) { if (next) setLayout((prev) => (sameLayout(prev, next) ? prev : next)); },
  });
  useEffect(() => {
    const fn = (u) => { if (u.geometryChanged || u.viewportChanged || u.docChanged || u.heightChanged) measure.current(); };
    updates.add(fn);
    measure.current();
    return () => { updates.delete(fn); };
  }, [view, updates]);
  useEffect(() => { measure.current(); }, [anchors, regions, room, beside, composing]);

  // App asks, before it opens a range's thread, whether its card can stand
  // beside the text; a resize or a wrap that takes the room away from the
  // active card hands it to the popover.
  if (marginRef) marginRef.current = (id) => !!commentMargin && room && anchors.some((a) => a.id === id);
  useEffect(() => () => { if (marginRef) marginRef.current = null; }, [marginRef]);
  const lostRef = useRef(onMarginLost);
  lostRef.current = onMarginLost;
  const targetHere = !!target && anchors.some((a) => a.id === target.blockId);
  const measured = !!layout;
  useEffect(() => { if (targetHere && measured && !room) lostRef.current?.(); }, [targetHere, room, measured]);
  const besideRef = useRef(onBeside);
  besideRef.current = onBeside;
  useLayoutEffect(() => { besideRef.current?.(beside); }, [beside]);
  useEffect(() => () => besideRef.current?.(false), []);

  // The track follows the text's vertical scroll alone. A wheel over the
  // band scrolls the text (Firefox counts lines and pages), unless a card's
  // own field can scroll that way; Ctrl's wheel is the text size's
  // (TextViewer's useTextScale, on the whole editor).
  const hostRef = useRef(null);
  const trackRef = useRef(null);
  useLayoutEffect(() => {
    const host = hostRef.current, track = trackRef.current, scroller = view.scrollDOM;
    if (!host || !track) return undefined;
    const follow = () => { track.style.transform = `translateY(${-scroller.scrollTop}px)`; };   // i18n-ignore: a CSS value
    const wheel = (e) => {
      if (e.ctrlKey || e.metaKey || innerScrolls(e.target, host, e.deltaY)) return;
      const unit = e.deltaMode === 1 ? LINE_PX : e.deltaMode === 2 ? scroller.clientHeight : 1;
      e.preventDefault();
      scroller.scrollBy(e.deltaX * unit, e.deltaY * unit);
    };
    follow();
    scroller.addEventListener("scroll", follow, { passive: true });
    host.addEventListener("wheel", wheel, { passive: false });
    return () => {
      scroller.removeEventListener("scroll", follow);
      host.removeEventListener("wheel", wheel);
    };
  }, [view, beside]);
  const [stack] = useState(createMarginStack);

  if (!layout) return null;
  const topOf = (a) => layout.tops.get(a.id) ?? 0;
  return (
    <>
      {createPortal(
        <div className="docTextOverlay" style={{ left: layout.left, top: layout.top, width: layout.width, height: layout.height }}>
          {badged.map((h) => {
            const at = layout.badges.get(h.id);
            if (!at) return null;
            const openMenu = onRegionContext ? (e) => { e.preventDefault(); onRegionContext({ id: h.id, x: e.clientX, y: e.clientY }); } : null;
            return (
              <NoteBadge key={h.id} hlId={h.id} text={h.note?.trim() || ""} hasNote={!!h.hasNote} threads={carded(h) ? 0 : h.threadCount || 0}
                style={{ left: at.x + 2, top: at.y - 8 }}
                onThread={(el) => onRegionThread?.(h.id, el)}
                onClick={onRegionJump ? (e) => { e.stopPropagation(); onRegionJump(h.id, e.ctrlKey || e.metaKey); } : undefined}
                onMenu={openMenu} />
            );
          })}
        </div>,
        view.scrollDOM,
      )}
      {beside ? createPortal(
        <div ref={hostRef} className="docTextMarginHost" style={{ top: layout.scrollerTop, height: layout.scrollerH }}>
          <div ref={trackRef} className="docTextMarginTrack">
            <CommentMarginContext.Provider value={commentMargin}>
              <MarginStackContext.Provider value={stack}>
                <CommentMarginSlot pageNumber={1} anchors={anchors} pageH={0} pageTop={0} topOf={topOf} />
              </MarginStackContext.Provider>
            </CommentMarginContext.Provider>
          </div>
        </div>,
        view.dom,
      ) : null}
    </>
  );
}

// Where a range's badge stands, {x, y} in the content's px, from `place`
// (highlightPlaces' {from, to}, a lost range's tag at from = to): right of
// its mark's last character (lastBox), or a lost range's past its tag; null
// for a mark with no character left and while that line is not drawn
// (CodeMirror draws the lines near the view alone).
function badgeEnd(view, place, box) {
  if (!place) return null;
  const r = place.from === place.to ? view.coordsAtPos(place.from, -1) : lastBox(view, place);
  return r && { x: Math.round(r.right - box.left), y: Math.round(r.top - box.top) };
}

const middle = (r) => (r.top + r.bottom) / 2;

// A letter of a right-to-left script (Hebrew, Arabic, Syriac, Thaana, NKo
// and the rest to U+08FF, their presentation forms, the astral ones) or a
// control that starts right-to-left text (RLE, RLO, RLI).
const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc\u202b\u202e\u2067\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;

// The box of the last character of the mark `place` ({from, to}) by
// CodeMirror's coordsForChar, so the struck text or the insertion bar an
// agent's change draws at the range's end does not push the badge on; the
// line breaks at its end stepped over (a mark whose last line's text went
// ends past them). On a line with right-to-left text the bidi order may draw
// that character anywhere on its row: the right is then the rightmost of the
// browser's own boxes of the mark's text on that row (those holding the
// character's middle, not a line gap's 2 px spacer), read with one DOM Range
// from the row's first character of the mark (found by halving: rows follow
// the text's order) through the last, ending one code unit past
// domAtPos(at, 1) inside its text node, where domAtPos(to, -1) would end
// past the struck text or the bar at `to`. Not by CodeMirror's bidiSpans:
// its analysis counts an emoji, a dash or a curly quote as left-to-right
// where the browser does not, and gives a line past 4096 characters one
// left-to-right span.
function lastBox(view, { from, to }) {
  const { doc } = view.state;
  let at = to - 1;
  while (at >= from && doc.sliceString(at, at + 1) === "\n") at--;
  if (at < from) return null;
  const last = view.coordsForChar(at), line = doc.lineAt(at);
  if (!last || !RTL.test(line.text)) return last;
  let row = Math.max(from, line.from), hi = at;
  while (row < hi) {
    const m = (row + hi) >> 1, r = view.coordsForChar(m);
    if (!r || middle(r) > last.top) hi = m;
    else row = m + 1;
  }
  const a = view.domAtPos(row, 1), b = view.domAtPos(at, 1), range = document.createRange();
  range.setStart(a.node, a.offset);
  range.setEnd(b.node, b.offset + 1);
  const mid = middle(last);
  let right = last.right;
  for (const r of range.getClientRects()) if (r.width && r.top < mid && r.bottom > mid) right = Math.max(right, r.right);
  return { top: last.top, right };
}
