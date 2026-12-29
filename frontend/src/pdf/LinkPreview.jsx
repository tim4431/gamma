// The preview of a link inside a PDF (docs/dev/pdf_citations.md "Links inside
// the PDF"): rest the pointer on a citation, "Fig. 3", "Eq. (2)" or a section
// number, and a card by it shows the place it leads to, as the page has it:
// the reference's entry, the figure with its caption, the equation. A click
// on the link still goes there, and so does one on the card.
//
// A card opens once the pointer has rested (OPEN_MS) and its page is drawn;
// the page is asked for a little earlier (WARM_MS), and one that takes long
// opens blank and fills in. It holds while the pointer is on the link, on the
// card or on its way between them (menuAim.js). It goes when the pointer has
// left both, and at once on Escape, a press elsewhere, a scroll, a zoom, the
// focus moving or the window losing it. A press on the link or a release
// over it (a passage picked up to it), Escape or the focus moving quiets it
// until the pointer has left, so a click never leaves a card behind. A right-click or a held
// finger opens the card pinned (menuPress): it stays until a press
// elsewhere, which is how a finger gets one at all. A pen that writes on
// the page opens none by hovering, and none opens by hovering while
// Settings › Reading & editing › Preview links on hover is off.
//
// The pages' link boxes call `handle` (PdfViewer hands it down), and all that
// a preview holds is here, so neither the viewer nor a page renders for one.
import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useMenuAim } from "../shared/ui/menuAim.js";
import { useFloatingPosition } from "../shared/ui/placement.js";
import { t } from "../shared/i18n/i18n.js";
import { createLinkPreviews, previewBox, readingScale } from "./linkPreviews.js";
import "./linkPreview.css";

// How long the pointer rests on a link before its page is asked for and
// before the card shows (sooner when it comes from another link's card), and
// how long a card outlives it.
const WARM_MS = 50;
const OPEN_MS = 150;
const SWITCH_MS = 80;
const LEAVE_MS = 200;
// A page not drawn by then opens blank.
const PATIENCE_MS = 300;

const pause = (ms) => new Promise((done) => { setTimeout(done, ms); });
const sameDest = (a, b) => a === b || (typeof a === "object" && typeof b === "object" && JSON.stringify(a) === JSON.stringify(b));
// Whether box `el` with `dest` is the link a card is for (`card`, {dest,
// el}): the same box, or another with its destination on its line or the
// next, as a link broken over two lines, or an author and a year, is.
function sameLink(card, dest, el) {
  if (card.el === el) return true;
  if (!sameDest(card.dest, dest)) return false;
  const a = card.el.getBoundingClientRect(), b = el.getBoundingClientRect();
  return Math.abs(a.top - b.top) < 2 * Math.max(a.height, b.height);
}

// `handle` is given {move(e, dest), leave(), pin(e, dest)}, for a link box's
// pointermove, pointerleave and menuPress. `isNear(pageNumber)` says whether
// a page is by the one in view: one that is not lets its resources go once
// the loader has read it. `enabled` is false while a press
// on the page means something else (a tool is armed, a passage is being
// picked); `penWrites`, a pen writes on the page with no tool armed;
// `opensOnHover` false leaves a card to a right-click or a held finger.
// `onGo(dest)` jumps.
export function LinkPreview({ handle, doc, viewerRef, scale, isNear, annotationMode, darkPage, enabled, penWrites, opensOnHover = true, onGo }) {
  const [card, setCard] = useState(null);
  const cardEl = useRef(null);
  const now = useRef(null);
  now.current = { scale, enabled, penWrites, opensOnHover };
  const aim = useMenuAim({ graceMs: LEAVE_MS, active: !!card });
  const previews = useMemo(() => (doc ? createLinkPreviews(doc, { annotationMode, isNear }) : null), [doc, annotationMode, isNear]);

  const hover = useMemo(() => {
    let want = null;   // the link rested on, its card not open yet: {dest, el, picture}
    let open = null;   // the card's
    let over = null;   // the link box the pointer is on
    let quiet = null;  // a link box that shows no card until the pointer has left it
    let leaving = 0;
    let watching = null;
    let shown = 0;

    function show(next) {
      clearTimeout(leaving);
      if (open) previews.release(open.picture);
      open = next;
      // A page that no card shows any more, still being drawn, is not wanted.
      previews?.abort();
      if (!next) aim.setTarget(null);
      setCard(next);
      watch();
    }
    function drop() {
      previews?.release(want?.picture);
      want = null;
      watch();
    }
    function close() {
      if (want) drop();
      if (open) show(null);
      else previews?.abort();
    }
    // The pointer is on the link of the open card, or on the card.
    function stay() {
      clearTimeout(leaving);
      aim.keep();
      if (want) drop();
    }
    // The card goes, and a page drawn for a link left before it opened is
    // given up, unless the pointer is back by then.
    function leaveSoon() {
      clearTimeout(leaving);
      if (!open?.pinned) leaving = setTimeout(() => show(null), LEAVE_MS);
    }

    async function ask(dest, el, { after = OPEN_MS, pinned = false } = {}) {
      if (want) drop();
      const mine = want = { dest, el, pinned, picture: null };
      watch();
      const due = performance.now() + after;
      if (!pinned) await pause(WARM_MS);
      if (want !== mine) return;
      const found = await previews.locate(dest);
      if (want !== mine) return;
      if (found) {
        mine.picture = previews.picture(found, readingScale(now.current.scale));
        await Promise.all([pause(due - performance.now()), Promise.race([mine.picture.ready, pause(PATIENCE_MS)])]);
        if (want !== mine) return;
      }
      if (!mine.picture?.canvas || !el.isConnected) { quiet = el; drop(); leaveSoon(); return; }
      want = null; // its picture is the card's now
      show({ ...found, dest, el, picture: mine.picture, zoom: readingScale(now.current.scale), pinned, key: ++shown });
    }

    // What ends a card or one on its way, heard while there is either.
    function watch() {
      if (!!(want || open) === !!watching) return;
      if (watching) { watching.abort(); watching = null; return; }
      watching = new AbortController();
      const on = (type, fn) => window.addEventListener(type, fn, { capture: true, passive: type !== "keydown", signal: watching.signal });
      const inCard = (e) => e.target instanceof Node && !!cardEl.current?.contains(e.target);
      on("scroll", (e) => { if (!inCard(e) && e.target.contains?.((want || open).el)) close(); });
      on("wheel", (e) => { if (!inCard(e)) close(); });
      // A link box gone from under the pointer (a translation drew over it)
      // tells no leaving.
      on("pointermove", (e) => { if (open && !open.pinned && !open.el.isConnected && !inCard(e)) close(); });
      on("pointerdown", (e) => {
        if (inCard(e)) return;
        if (over?.contains(e.target)) quiet = over;
        close();
      });
      on("keydown", (e) => {
        if (e.key !== "Escape") return;
        if (open) { e.preventDefault(); e.stopPropagation(); }
        quiet = over;
        close();
      });
      // A menu, a dialog or the palette opened from the keys takes the focus,
      // and with it Escape, which the card would take first: it gives way.
      on("focusin", (e) => {
        if (inCard(e)) return;
        quiet = over;
        close();
      });
      on("resize", close);
      window.addEventListener("blur", close, { signal: watching.signal });
    }

    return {
      close, stay, leaveSoon,
      // A move of the pointer itself, no button held: not a drag or a
      // finger, nor the page moving under a pointer at rest.
      move(e, dest) {
        const el = over = e.currentTarget;
        if (e.buttons || (e.movementX === 0 && e.movementY === 0) || !previews || !now.current.enabled || !now.current.opensOnHover) return;
        // ui-allow pointer-kind: a pen that writes on the page (the ink layer's rule, pencilActions.js penToolOn) is about to write, not to read
        if (e.pointerType === "pen" && now.current.penWrites) return;
        if (quiet === el || (want || open)?.pinned) return;
        quiet = null;
        if (open && sameLink(open, dest, el)) stay();
        else if (want && sameLink(want, dest, el)) return;
        // Another link's card: this one's close waits on the next.
        else if (open) { clearTimeout(leaving); aim.guard(() => ask(dest, el, { after: SWITCH_MS })); }
        else ask(dest, el);
      },
      leave() {
        over = quiet = null;
        if (want && !want.pinned) drop();
        if (!open) leaveSoon();
        else if (!open.pinned) aim.guard(leaveSoon);
      },
      // A mouse released over a link box, which a passage picked up to it
      // ends on: no card for it until the pointer has left.
      released(el) { quiet = el; },
      pin(e, dest) {
        if (!previews || !now.current.enabled) return;
        e.preventDefault();
        e.stopPropagation();
        close();
        ask(dest, e.currentTarget, { after: 0, pinned: true });
      },
    };
  }, [previews]); // eslint-disable-line react-hooks/exhaustive-deps
  useImperativeHandle(handle, () => hover, [hover]);

  useEffect(() => () => { hover.close(); previews?.clear(); }, [hover, previews]);
  useEffect(() => { hover.close(); }, [hover, scale, enabled]);
  // The link box a mouse is released over. A text drag leaves the boxes out
  // of hit testing until its pointerup, which comes before the mouseup.
  useEffect(() => {
    const up = (e) => {
      const el = e.button === 0 ? document.elementFromPoint(e.clientX, e.clientY)?.closest(".pdfLinkBox") : null;
      if (el && viewerRef.current?.contains(el)) hover.released(el);
    };
    window.addEventListener("mouseup", up, true);
    return () => window.removeEventListener("mouseup", up, true);
  }, [hover, viewerRef]);

  return card ? createPortal(
    <Card key={card.key} ref={cardEl} card={card} viewerRef={viewerRef} darkPage={darkPage}
      onPlaced={aim.setTarget} onEnter={hover.stay} onLeave={hover.leaveSoon}
      onGo={() => { hover.close(); onGo(card.dest); }} />,
    document.body,
  ) : null;
}

const pct = (v, of) => `${(v / of) * 100}%`;

// The page at the target, scrollable to the rest of it. Hidden from assistive
// technology, as the (?)'s card is: a picture of where the link leads.
function Card({ ref, card, viewerRef, darkPage, onPlaced, onEnter, onLeave, onGo }) {
  const scroller = useRef(null), paper = useRef(null), foot = useRef(null);
  const { el, picture, size, view, mark } = card;
  const pos = useFloatingPosition(ref, () => previewBox({
    anchor: el.getBoundingClientRect(), viewer: viewerRef.current.getBoundingClientRect(),
    win: { width: window.innerWidth, height: window.innerHeight },
    view, fit: card.fit, scale: card.zoom, foot: foot.current.offsetHeight,
  }), []);
  useLayoutEffect(() => {
    if (!pos) return;
    scroller.current.scrollTo(view.x * pos.scale, view.y * pos.scale);
    onPlaced(ref.current.getBoundingClientRect());
  }, [pos]); // eslint-disable-line react-hooks/exhaustive-deps

  const [drawn, setDrawn] = useState(picture.drawn);
  useEffect(() => {
    let live = true;
    picture.ready.then((ok) => { if (live && ok) setDrawn(true); });
    return () => { live = false; };
  }, [picture]);
  useLayoutEffect(() => { if (drawn) paper.current.replaceChildren(picture.canvas); }, [drawn, picture]);

  const scale = pos?.scale || card.zoom;
  return (
    <div ref={ref} className="linkPreview" data-popover="link-preview" aria-hidden="true"
      data-drawn={drawn ? "" : undefined}
      style={pos ? { left: pos.left, top: pos.top } : { left: 0, top: 0, visibility: "hidden" }}
      onPointerEnter={onEnter} onPointerLeave={onLeave}
      // Portalled, its events still bubble through the viewer in the React
      // tree: they stop here, and the focus and the selection stay.
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => { e.stopPropagation(); e.preventDefault(); }}
      onClick={(e) => { e.stopPropagation(); onGo(); }}>
      <div ref={scroller} className="linkPreviewView" style={{ width: pos?.width, height: pos?.height }}>
        <div className={`linkPreviewPage paperShot${drawn ? " loaded" : ""}${darkPage ? " pdfDark" : ""}`}
          style={{ width: size.width * scale, height: size.height * scale }}>
          <div ref={paper} />
          {mark ? <div className="linkPreviewMark" style={{
            left: pct(mark.x1, size.width), top: pct(mark.y1, size.height),
            width: pct(mark.x2 - mark.x1, size.width), height: pct(mark.y2 - mark.y1, size.height),
          }} /> : null}
        </div>
      </div>
      <div ref={foot} className="linkPreviewFoot">{t("Page {page}", { page: card.pageNumber })}</div>
    </div>
  );
}
