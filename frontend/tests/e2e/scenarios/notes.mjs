// Note editing: page creation, the block editor's keys (Enter / Shift+Enter
// and the preference that swaps them / Tab / Shift+Tab / Backspace), the op save path +
// reload, undo, the handle menu, the selection toolbar, markdown rendering
// (todos, images) and the workspace on browser-fetched upload URLs. Runs in
// a NON-default workspace: every request must name it explicitly, which is
// where plumbing bugs show.
import { arrived, assertOpensInPlace, keyLabel, launchBrowser } from "../harness.mjs";

export const PNG_1PX = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

// The page's block tree as [{content, children}] from the API: what the
// server holds, i.e. what a reload would show.
export async function tree(account, pageId) {
  const data = await account.api(`/api/blocks/${pageId}/subtree`);
  const strip = (b) => ({ content: b.content, children: (b.children || []).map(strip) });
  return (data.block.children || []).map(strip);
}

export const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function row(page, text) {
  return page.locator(".blockRow", { hasText: text }).first();
}

// A press that opens a block's editor (`body`, its .blockBody): halfway
// across the block, level with the middle of its first rendered piece, never
// the block's own middle. In a block of a paragraph and a list that is the gap
// between them, and a press there once the gap's line has drawn under the
// pointer, as a loaded machine draws it in time, opens a new line in the gap
// instead (clickToSource.js gapInSource). Halfway across, the press misses an
// object narrower than the row (a table), whose press would select it.
export async function pressToEdit(body) {
  // Read both rectangles in one frame. Inserting a sibling can move the
  // row between two Playwright calls and put the offset in the next row.
  const position = await body.evaluate((el) => {
    const piece = el.querySelector(".blockRendered > :not([data-markdown-copy-ignore])");
    if (!piece) return undefined;
    const b = el.getBoundingClientRect();
    const k = piece.getBoundingClientRect();
    return { x: b.width / 2, y: k.y - b.y + k.height / 2 };
  });
  await body.click({ position });
}

// Click a rendered block to open its editor, caret at the end.
export async function editRow(page, text) {
  await pressToEdit(row(page, text).locator(".blockBody"));
  await page.waitForSelector(".blockEditorCm .cm-content", { timeout: 5000 });
  await page.keyboard.press("End");
}

// Tab / Shift+Tab re-parent the block, which remounts its row: its editor
// stays open with the focus, the caret where it was (App's keepEditorThrough).
async function stillEditing(page, text) {
  await page.waitForFunction((text) => {
    const ed = document.activeElement?.closest(".blockEditorCm");
    return !!ed && ed.closest(".blockRow")?.textContent.includes(text);
  }, text, { timeout: 5000 });
}

// A table cell's open field (TableCellField.jsx: a CodeMirror editor over
// the cell), and its text and selection as [text, from, to].
export const cellField = (page) => page.locator(".mdTableCellInput .cm-content");
export const cellState = (page) => cellField(page).evaluate((el) => {
  const { doc, selection } = el.cmTile.root.view.state;
  return [doc.toString(), selection.main.from, selection.main.to];
});

// An in-page blur closes the editor. (Escape, once no popup takes it, closes
// it too and selects its note: useBlockSelection.js.)
export async function closeEditor(page) {
  await page.evaluate(() => document.activeElement?.blur());
  await page.waitForSelector(".blockEditorCm", { state: "detached", timeout: 5000 });
}

// One HTML5 drag, dispatched the way the browser would: dragstart on `from`
// (an element handle), then dragover on the row of the block `ontoText` near
// its wrap's top left (a sibling above it). `finish("drop")` drops on that row
// and fires dragend at the source; `finish("elsewhere")` only fires dragend at
// the body, a drag end the rows never see.
async function startDrag(page, from, ontoText) {
  const onto = await page.locator(".sortableBlockWrap", { hasText: ontoText }).first().elementHandle();
  await page.evaluate(([src, wrap]) => {
    const dt = new DataTransfer();
    window.__e2eDrag = { dt, src, row: wrap.querySelector(".blockRow") };
    src.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: dt }));
    const r = wrap.getBoundingClientRect();
    window.__e2eDrag.row.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 5, clientY: r.top + 4 }));
  }, [from, onto]);
  return {
    finish: (how) => page.evaluate((how) => {
      const { dt, src, row } = window.__e2eDrag;
      const fire = (el, type) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
      if (how === "drop") { fire(row, "drop"); fire(src, "dragend"); }
      else fire(document.body, "dragend");
    }, how),
  };
}

// The text a notes search asks for: a GET's ?q= (the [[ picker) or a
// POST's body (the Ctrl+F panel); "" for a lookup by id.
export function blockSearchQuery(request) {
  if (request.method() === "POST") return request.postDataJSON()?.q || "";
  return new URL(request.url()).searchParams.get("q") || "";
}

// Make every notes search (/api/block-search with a query) on `page` answer
// as if the server's scan ran out of time: the real hits plus
// `partial: true`. Returns the undo.
export async function partialBlockSearch(page) {
  const match = (url) => url.pathname.endsWith("/api/block-search");
  const handler = async (route) => {
    if (!blockSearchQuery(route.request())) return route.fallback();
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), partial: true } });
  };
  await page.route(match, handler);
  return () => page.unroute(match, handler);
}

export async function newPageViaUi(page, title) {
  await page.waitForSelector(".folderNewBtn", { timeout: 15000 });
  await page.click(".folderNewBtn");
  await page.waitForSelector(".titleEdit");
  await page.keyboard.type(title);
  await page.keyboard.press("Enter");
  await page.waitForSelector(".blockEditorCm .cm-content", { timeout: 5000 });
  return new URL(page.url()).searchParams.get("block");
}

export async function noteScenarios({ server, browser, alice, step, until, sleep, assert, assertEq, assertNoProblems, openPage }) {
  const second = await alice.api("/api/workspaces", { method: "POST", body: { name: "Second" } });
  const alice2 = Object.assign(Object.create(Object.getPrototypeOf(alice)), alice, { ws: second.id });
  let ctx, page, pageId;
  const frames = (p) => p.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  // WebKit can end a native drag immediately if the first move is in
  // the same frame as the press. Leave the path of that move intact.
  const pressGrip = async (p) => {
    await p.mouse.down();
    await frames(p);
  };
  const saved = (want, what) => until(async () => same(await tree(alice2, pageId), want), { what: what || `tree ${JSON.stringify(want)}` });
  const FILLER = (i) => `Filler note ${i}: a line of prose to give the list something to scroll past, long enough to wrap once in the notes.`;
  const seedNotes = async (title, notes) => {
    const pg = await alice2.api("/api/pages", { method: "POST", body: { title } });
    await alice2.api(`/api/pages/${pg.id}/ops`, { method: "POST", body: { client: "e2e", ops: notes.map(([id, content, parent], i) => (
      { op: "insert", id, parent: parent || pg.id, position: `a${"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"[i]}`, content })) } });
    return pg;
  };

  await step("notes: New page, title, first block, reload persists (non-default workspace)", async () => {
    ctx = await alice2.context(browser);
    page = await openPage(ctx, `${server.base}/?ws=${second.id}`);
    // The scrollbar belongs at the pane edge even when the browser hides it.
    // Only the toolbar and rows sit in from that edge.
    const checkList = async (selector) => {
      const { gap, left, right } = await page.locator(selector).first().evaluate((row) => {
        const list = row.closest(".blockList");
        const box = list.getBoundingClientRect(), content = row.getBoundingClientRect();
        return { gap: list.closest(".sidebar").getBoundingClientRect().right - box.right,
          left: content.left - box.left, right: box.left + list.clientWidth - content.right };
      });
      assert(Math.abs(gap) < 1, `${selector} scroller ends at the pane edge (gap ${gap}px)`);
      assert(left > 0 && Math.abs(left - right) < 1, `${selector} keeps equal space inside the scroller (${left}px, ${right}px)`);
    };
    await page.waitForSelector(".folderNewBtn", { timeout: 15000 });
    await checkList(".homeListBar");
    await page.click(".folderNewBtn");
    await page.waitForSelector(".titleEdit");
    await page.keyboard.type("Reading list");
    // The Enter that confirms an input method's word is the input method's
    // (composing, shared/lib/hotkeys.js): the title stays in its editor.
    await page.locator(".titleEdit").dispatchEvent("keydown", { key: "Enter", code: "Enter", isComposing: true });
    await frames(page);
    assertEq(await page.locator(".titleEdit").inputValue(), "Reading list", "a composing Enter leaves the title being edited");
    await page.keyboard.press("Enter");
    await page.waitForSelector(".blockEditorCm .cm-content", { timeout: 5000 });
    pageId = new URL(page.url()).searchParams.get("block");
    assert(pageId, "URL names the page");
    await page.keyboard.type("first");
    await saved([{ content: "first", children: [] }], "the first block saved as an insert");
    assertNoProblems(page);
    await page.reload();
    await page.waitForSelector(".blockRow", { timeout: 15000 });
    await checkList(".sortableBlockWrap");
    await until(async () => (await page.textContent("body")).includes("first"), { what: "content after reload" });
    assert((await page.textContent("body")).includes("Reading list"), "title after reload");
    // Opening a page is a passive landing: no row is focused (so the chat
    // gets no Cursor block) until the reader clicks one.
    assertEq(await page.locator(".blockRow.focused").count(), 0, "opening a page focuses no row");
    assertNoProblems(page);
  });

  await step("notes: Enter / Tab / Shift+Tab / Backspace shape the tree", async () => {
    await editRow(page, "first");
    await page.keyboard.press("Enter");
    await page.keyboard.type("second");
    await page.keyboard.press("Tab");
    await stillEditing(page, "second");
    await page.keyboard.press("Enter");
    await page.keyboard.type("third");
    await page.keyboard.press("Shift+Tab");
    await stillEditing(page, "third");
    await page.keyboard.press("Enter");
    // The new (empty) block's editor has the focus before Backspace removes it
    // (an empty CodeMirror doc shows its placeholder widget, so test for that).
    await page.waitForFunction(() => {
      const ed = document.activeElement?.closest(".cm-content");
      return !!ed && (ed.querySelector(".cm-placeholder") != null || ed.textContent === "");
    }, null, { timeout: 5000 });
    await page.keyboard.press("Backspace");
    await closeEditor(page);
    await saved([{ content: "first", children: [{ content: "second", children: [] }] }, { content: "third", children: [] }]);
    assertNoProblems(page);
  });

  await step("notes: hover previews the new sibling and the rows a fold will hide", async () => {
    const branch = page.locator(".sortableBlockWrap", { hasText: "first" }).first();
    const add = branch.locator(".addHandle");
    const child = row(page, "second"), next = row(page, "third");
    const tint = (el) => el.evaluate((node) => getComputedStyle(node).backgroundColor);
    await page.mouse.move(0, 0);
    await arrived(page.locator(".blockList"));
    const before = await tint(child), outside = await tint(next);
    await branch.locator(".collapseBtn").hover();
    await until(async () => await tint(child) !== before, { what: "folding would hide the child" });
    assertEq(await tint(next), outside, "the next sibling stays outside the fold preview");

    // Below an open branch means after its last child. Holding Alt while
    // pointing to the same handle moves only the preview, above the parent.
    const at = await add.boundingBox();
    const preview = (side) => branch.evaluate((el, side) => {
      const where = side === "below" ? el.nextElementSibling : el;
      const style = getComputedStyle(where, "::after");
      return el.dataset.addPreview === side && style.content === '""' && style.backgroundImage === "none"
        && parseFloat(style.height) > 0 && Number(style.opacity) > 0;
    }, side);
    await add.hover();
    await until(() => preview("below"), { what: "a sibling after the children" });
    await until(async () => await tint(child) === before, { what: "the fold tint clears" });
    await page.keyboard.down("Alt");
    try {
      await until(() => preview("above"), { what: "Alt previews a sibling above the parent" });
      assert(same(await add.boundingBox(), at), "the + stays under the pointer");
    } finally { await page.keyboard.up("Alt"); }
    await until(() => preview("below"), { what: "releasing Alt restores the lower preview" });
    await page.mouse.move(0, 0);
    await until(async () => !(await branch.getAttribute("data-add-preview")), { what: "leaving clears the preview" });
    assertNoProblems(page);
  });

  await step("notes: the selection bar leaves the heading clear and a narrow branch keeps its drop aligned", async () => {
    const pg = await seedNotes("Outline layout", [
      ["layoutA", "Alpha"], ["layoutB", "Bravo"], ["layoutC", "Charlie"], ["layoutH", "## Next section"],
      ["layoutOne", "First child", "layoutH"], ["layoutTwo", "Second child", "layoutOne"],
      ["layoutThree", "Third child", "layoutTwo"], ["layoutEnd", "Last note"],
    ]);
    const p = await openPage(ctx, `${server.base}/?ws=${second.id}&page=${pg.id}`);
    try {
      const wrap = (id) => p.locator(`.sortableBlockWrap[data-block-id="${id}"]`);
      const bar = p.locator(".blockSelectionBar");
      await editRow(p, "Alpha");
      await row(p, "Charlie").locator(".blockBody").click({ modifiers: ["Shift"] });
      await bar.waitFor();
      await arrived(bar);
      const separate = await p.locator(".blockRow.selected").evaluateAll((rows) => rows.length === 3 && rows.every((el) => {
        const style = getComputedStyle(el);
        return parseFloat(style.borderTopLeftRadius) > 0 && parseFloat(style.borderBottomLeftRadius) > 0;
      }));
      assert(separate, "each selected block keeps its own rounded highlight");
      const heading = await wrap("layoutH").boundingBox(), tools = await bar.boundingBox();
      assert(tools.y >= heading.y + heading.height || tools.y + tools.height <= heading.y, "the toolbar leaves the heading clear");
      await p.keyboard.press("Escape");
      await bar.waitFor({ state: "hidden" });
      await p.setViewportSize({ width: 380, height: 720 });
      await p.emulateMedia({ reducedMotion: "reduce" });
      await arrived(p.locator(".blockList"));
      const left = async (id) => (await wrap(id).locator(".blockRow").boundingBox()).x;
      const outer = await left("layoutOne") - await left("layoutH");
      const inner = await left("layoutThree") - await left("layoutTwo");
      assert(inner > 0 && inner < outer && outer < 26, "each narrow level uses less horizontal space");
      const grip = await wrap("layoutEnd").locator(".dragHandle").elementHandle();
      const drag = await startDrag(p, grip, "Second child");
      await wrap("layoutTwo").evaluate((el) => {
        const r = el.getBoundingClientRect();
        el.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true,
          clientX: r.left + 110, clientY: r.top + r.height / 2, dataTransfer: window.__e2eDrag.dt }));
      });
      const slot = p.locator(".blockDropSlot.child");
      await slot.waitFor();
      await arrived(slot);
      assert(Math.abs((await slot.boundingBox()).x - await left("layoutThree")) < 1, "first-child preview matches the next level");
      assert(!await p.evaluate(() => document.getAnimations().some((a) => a.id === "block-drop-shift")), "reduced motion skips slides");
      await drag.finish("drop");
      await until(async () => Math.abs(await left("layoutEnd") - await left("layoutThree")) < 1, { what: "dropped at the advertised indent" });
      assertNoProblems(p);
    } finally { await p.close(); }
  });

  await step("notes: the block selection bar counts branches and moves the selected rows together", async () => {
    const pg = await seedNotes("Selection bar", [
      ["barA", "Alpha"], ["barB", "Bravo"], ["barKid", "Child", "barB"], ["barC", "Charlie"],
      ...Array.from({ length: 24 }, (_, i) => [`barF${i}`, FILLER(i)]),
    ]);
    const p = await openPage(ctx, `${server.base}/?ws=${second.id}&page=${pg.id}`);
    try {
      const bar = p.locator(".blockSelectionBar"), list = p.locator(".blockList");
      const tool = (action) => bar.locator(`button[data-action="${action}"]`);
      const extend = (text) => row(p, text).locator(".blockBody").click({ modifiers: ["Shift"] });
      await editRow(p, "Bravo");
      await extend("Child");
      await p.locator(".blockRow.selected").nth(1).waitFor();
      assert(!await bar.isVisible(), "a parent and its child are one branch");
      await extend("Charlie");
      await bar.waitFor();
      assertEq(await bar.locator(".blockSelectionCount").innerText(), "2", "two branches across three rows");
      assert(await tool("outdent").isDisabled(), "top-level rows cannot be outdented");
      await arrived(bar);
      const pane = await list.boundingBox(), rect = await bar.boundingBox();
      assert(rect.x >= pane.x && rect.x + rect.width <= pane.x + pane.width, "the bar fits inside the notes pane");
      const first = await row(p, "Bravo").boundingBox(), last = await row(p, "Charlie").boundingBox();
      assert(rect.y + rect.height <= first.y || rect.y >= last.y + last.height, "the bar leaves all three selected rows clear");
      await list.evaluate((el) => { el.scrollTop = el.scrollHeight; });
      await bar.waitFor({ state: "hidden" });
      await list.evaluate((el) => { el.scrollTop = 0; });
      await tool("indent").click();
      const top = async () => (await tree(alice2, pg.id)).slice(0, 3);
      await until(async () => {
        const [alpha] = await top();
        return alpha.children[0]?.children[0]?.content === "Child" && alpha.children[1]?.content === "Charlie";
      }, { what: "the button indented both branches under Alpha" });
      await p.keyboard.press("Shift+Tab");
      await until(async () => (await top())[2]?.content === "Charlie", { what: "the selection still takes its keys" });
      await tool("moveUp").click();
      await until(async () => (await top())[2]?.content === "Alpha", { what: "the pair moved above Alpha" });
      assert(await tool("moveUp").isDisabled(), "cannot move past the first row");
      await arrived(list);
      await row(p, FILLER(3)).locator(".blockBody").click();
      await bar.waitFor({ state: "hidden" });
      assertEq(await p.locator(".blockRow.selected").count(), 0, "a press elsewhere lets them go");
      assertNoProblems(p);
    } finally { await p.close(); }
  });

  await step("notes: Shift+Enter is a line break; Ctrl+Z inside the editor restores the text", async () => {
    await editRow(page, "third");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("line two");
    await until(async () => JSON.stringify(await tree(alice2, pageId)).includes("third\\nline two"), { what: "line break saved" });
    await page.keyboard.press("ControlOrMeta+z");
    await page.getByText(/^Undone: note text edit:/).waitFor();
    await closeEditor(page);
    await saved([{ content: "first", children: [{ content: "second", children: [] }] }, { content: "third", children: [] }], "undo saved");
    assertNoProblems(page);
  });

  // The editor shows a numbered marker as text in tabular figures
  // (BlockCmEditor's cmListNum): Inter's own "1" is narrower than "2", which
  // set the first item's text left of the others'.
  await step("notes: Shift+Enter continues a numbered list in the block, and its items' text lines up in the editor", async () => {
    const src = await alice2.api("/api/pages", { method: "POST", body: { title: "Numbered" } });
    await alice2.api(`/api/pages/${src.id}/ops`, { method: "POST", body: { client: "e2e", ops: [
      { op: "insert", id: "numblk01", parent: src.id, position: "a0", content: "1. one" }] } });
    const p2 = await openPage(ctx, `${server.base}/?ws=${second.id}&page=${src.id}`);
    try {
      await editRow(p2, "one");
      for (const word of ["two", "three", "four", "seven"]) { await p2.keyboard.press("Shift+Enter"); await p2.keyboard.type(word); }
      await until(async () => (await tree(alice2, src.id))[0]?.content === "1. one\n2. two\n3. three\n4. four\n5. seven", { what: "the list saved" });
      // Where each item's text starts: the first letter after "N. ".
      const starts = await p2.evaluate(() => [...document.querySelectorAll(".blockEditorCm .cm-line")].map((line) => {
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        let at = line.textContent.indexOf(" ") + 1, node;
        while ((node = walker.nextNode()) && at >= node.data.length) at -= node.data.length;
        const range = document.createRange();
        range.setStart(node, at); range.setEnd(node, at + 1);
        return range.getBoundingClientRect().left;
      }));
      assertEq(starts.length, 5, "five lines");
      assert(Math.max(...starts) - Math.min(...starts) < 0.5, `the items' text lines up: ${starts.join(", ")}`);
      // Insert in the middle. Check the saved source as well as the editor:
      // the rendered <ol> would hide a duplicate number.
      await p2.keyboard.press("ArrowUp");
      await p2.keyboard.press("End");
      for (const word of ["five", "six"]) { await p2.keyboard.press("Shift+Enter"); await p2.keyboard.type(word); }
      const numbered = "1. one\n2. two\n3. three\n4. four\n5. five\n6. six\n7. seven";
      assertEq((await p2.locator(".blockEditorCm .cm-line").allTextContents()).join("\n"), numbered, "the editor renumbers the last item");
      await until(async () => (await tree(alice2, src.id))[0]?.content === numbered, { what: "the renumbered list saved" });
      assertNoProblems(p2);
    } finally { await p2.close(); }
  });

  // A quote or callout spans lines (editor/mdLines.js): the line-break Enter
  // carries its marks and a list inside them, pasted lines land at the
  // quote's level (or as copied: Paste as → As copied), lines copied out of
  // a quote join it instead of nesting, and Ctrl+Shift+. quotes or unquotes
  // the selected lines. It renders as one box.
  await step("notes: a callout keeps its lines together: Shift+Enter continues its list, a paste stays in it, Ctrl+Shift+. quotes lines", async () => {
    const src = await alice2.api("/api/pages", { method: "POST", body: { title: "Quotes" } });
    await alice2.api(`/api/pages/${src.id}/ops`, { method: "POST", body: { client: "e2e", ops: [
      { op: "insert", id: "quoteblk1", parent: src.id, position: "a0", content: "> [!tip] Steps\n> - one" },
      { op: "insert", id: "quoteblk2", parent: src.id, position: "a1", content: "alpha\n\nbeta" }] } });
    const content = async (i) => (await tree(alice2, src.id))[i]?.content;
    const p2 = await openPage(ctx, `${server.base}/?ws=${second.id}&page=${src.id}`);
    try {
      await editRow(p2, "Steps");
      await p2.keyboard.press("ControlOrMeta+End");
      await p2.keyboard.press("Shift+Enter");
      await p2.keyboard.type("two");
      await p2.keyboard.press("Shift+Enter");
      await p2.keyboard.press("Shift+Enter");
      await p2.keyboard.type("after the list");
      const listed = "> [!tip] Steps\n> - one\n> - two\n> after the list";
      await until(async () => (await content(0)) === listed, { what: "the list in the callout saved" });
      assertEq(await p2.locator(".cm-line.cmCalloutLine .cmBulletDot").count(), 2, "the editor draws both items' bullets in the box");

      const pasteText = (text) => p2.evaluate((text) => {
        const dt = new DataTransfer();
        dt.setData("text/plain", text);
        document.activeElement.closest(".cm-content")
          .dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      }, text);
      await p2.keyboard.press("Shift+Enter");
      await pasteText("first\nsecond\n\nthird");
      const quoted = `${listed}\n> first\n> second\n>\n> third`;
      await until(async () => (await content(0)) === quoted, { what: "every pasted line in the quote" });
      const items = p2.locator(".slashMenu .slashMenuItem");
      await until(async () => /At this level.*Nested.*As copied.*Blocks/.test((await items.allTextContents()).join("|")), { what: "the chooser offers the other placements and the text as copied" });
      await items.filter({ hasText: "As copied" }).first().click();
      await until(async () => (await content(0)) === `${listed}\n> first\nsecond\n\nthird`, { what: "As copied leaves the lines as they came" });
      // From the end of "third" up into "second": three lines selected.
      await p2.keyboard.press("Shift+ArrowUp");
      await p2.keyboard.press("Shift+ArrowUp");
      await p2.keyboard.press("ControlOrMeta+Shift+Period");
      await until(async () => (await content(0)) === quoted, { what: "Ctrl+Shift+. quoted the selected lines, the blank one with a bare >" });
      // Lines copied out of a quote keep their marks; pasted into this one
      // they join it rather than make a quote inside it.
      await p2.keyboard.press("ControlOrMeta+End");
      await p2.keyboard.press("Shift+Enter");
      await pasteText("> 1. this\n> 2. second");
      await until(async () => (await content(0)) === `${quoted}\n> 1. this\n> 2. second`, { what: "the copied quote's lines at the box's level" });
      await p2.keyboard.press("Escape");
      await closeEditor(p2);
      const box = row(p2, "Steps").locator("blockquote.callout");
      assertEq(await box.count(), 1, "one callout box");
      assertEq(await row(p2, "Steps").locator("blockquote").count(), 1, "and no quote inside it");
      assertEq(await box.locator("ul > li").count(), 2, "its list");
      assertEq(await box.locator("ol > li").count(), 2, "and the pasted numbered one");
      const boxText = await box.innerText();
      for (const word of ["after the list", "first", "second", "third", "this"]) assert(boxText.includes(word), `"${word}" is in the box`);

      await editRow(p2, "alpha");
      await p2.keyboard.press("ControlOrMeta+End");
      await p2.keyboard.press("ControlOrMeta+Shift+Home");
      await p2.keyboard.press("ControlOrMeta+Shift+Period");
      await until(async () => (await content(1)) === "> alpha\n>\n> beta", { what: "the whole block quoted" });
      await p2.keyboard.press("ControlOrMeta+Shift+Period");
      await until(async () => (await content(1)) === "alpha\n\nbeta", { what: "and unquoted again" });
      await closeEditor(p2);
      assertNoProblems(p2);
    } finally { await p2.close(); }
  });

  // Math pasted as \( \) and \[ \] (ChatGPT, LaTeX) comes in as the $ and
  // $$ a note renders (editor/pasteMath.js); Paste as → As copied puts the
  // clipboard's own back, and an escaped bracket is no formula.
  await step("notes: pasted \\( \\) and \\[ \\] math comes in as $ and $$ and renders; As copied keeps the clipboard's", async () => {
    const src = await alice2.api("/api/pages", { method: "POST", body: { title: "Pasted math" } });
    await alice2.api(`/api/pages/${src.id}/ops`, { method: "POST", body: { client: "e2e", ops: [
      { op: "insert", id: "mathpaste1", parent: src.id, position: "a0", content: "Inline" },
      { op: "insert", id: "mathpaste2", parent: src.id, position: "a1", content: "Energy:\n" },
      { op: "insert", id: "mathpaste3", parent: src.id, position: "a2", content: "Cited" },
      { op: "insert", id: "mathpaste4", parent: src.id, position: "a3", content: "> Key result:\n> " },
      { op: "insert", id: "mathpaste5", parent: src.id, position: "a4", content: "Kept \\[ x \\]" }] } });
    const content = async (i) => (await tree(alice2, src.id))[i]?.content;
    const p2 = await openPage(ctx, `${server.base}/?ws=${second.id}&page=${src.id}`);
    try {
      const pasteText = (text) => p2.evaluate((text) => {
        const dt = new DataTransfer();
        dt.setData("text/plain", text);
        document.activeElement.closest(".cm-content")
          .dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      }, text);
      const items = p2.locator(".slashMenu .slashMenuItem");
      const rows = async () => (await items.allTextContents()).join("|");

      await editRow(p2, "Inline");
      await p2.keyboard.press("ControlOrMeta+End");
      await pasteText(" where \\( x^2 \\) holds");
      await until(async () => (await content(0)) === "Inline where $x^2$ holds", { what: "the inline formula stored with dollars" });
      await until(async () => /^Math.*\|As copied/.test(await rows()), { what: "the chooser offers the text as copied" });
      await sleep(600); // a choice read past the typing run (blockHistory TYPING_MERGE_MS)
      await items.filter({ hasText: "As copied" }).first().click();
      await until(async () => (await content(0)) === "Inline where \\( x^2 \\) holds", { what: "As copied puts the clipboard's text back" });
      // The choice is part of its paste: one Ctrl+Z takes both back.
      await p2.keyboard.press("ControlOrMeta+z");
      await until(async () => (await content(0)) === "Inline", { what: "one undo takes the paste and its choice back" });
      await closeEditor(p2);

      await editRow(p2, "Energy");
      await p2.keyboard.press("ControlOrMeta+End");
      await pasteText("\\[\nE = mc^2\n\\]\nwhere \\( m \\) is the mass");
      await until(async () => (await content(1)) === "Energy:\n$$\nE = mc^2\n$$\nwhere $m$ is the mass", { what: "the display formula on lines of its own" });
      await until(async () => /^Text.*\|As copied.*\|Blocks/.test(await rows()), { what: "the placements, the text as copied, and Blocks" });
      await p2.keyboard.press("Escape");
      await closeEditor(p2);
      const energy = row(p2, "Energy");
      await energy.locator(".katex-display").waitFor();
      assertEq(await energy.locator(".katex").count(), 2, "the display formula and the inline one render");

      await editRow(p2, "Cited");
      await p2.keyboard.press("ControlOrMeta+End");
      await pasteText(" as shown \\[1\\]");
      await until(async () => (await content(2)) === "Cited as shown \\[1\\]", { what: "an escaped bracket pastes as it is" });
      await sleep(300);
      assertEq(await items.count(), 0, "and offers no chooser");
      await closeEditor(p2);
      assertEq(await row(p2, "Cited").locator(".katex").count(), 0, "no formula");

      // In a quote the formula keeps the quote's marks and renders as display math in it.
      await editRow(p2, "Key result");
      await p2.keyboard.press("ControlOrMeta+End");
      await pasteText("\\[\nE = mc^2\n\\]");
      await until(async () => (await content(3)) === "> Key result:\n> $$\n> E = mc^2\n> $$", { what: "the display formula on the quote's lines" });
      await p2.keyboard.press("Escape");
      await closeEditor(p2);
      const quoted = row(p2, "Key result").locator("blockquote .katex-display");
      await quoted.waitFor();
      assert(!(await quoted.innerText()).includes(">"), "no quote mark in the formula");

      // The note's own source copied in Gamma and pasted back stays as it
      // is: the padded "\[ x \]" an older note holds would read as a formula
      // from anywhere else (editor/sourceCopy.js).
      await editRow(p2, "Kept");
      await p2.evaluate(() => {
        const content = document.activeElement.closest(".cm-content");
        const view = content.cmTile.root.view;
        view.dispatch({ selection: { anchor: 5, head: view.state.doc.length } });
        content.dispatchEvent(new ClipboardEvent("copy", { clipboardData: new DataTransfer(), bubbles: true, cancelable: true }));
      });
      await p2.keyboard.press("End");
      await pasteText("\\[ x \\]");
      await until(async () => (await content(4)) === "Kept \\[ x \\]\\[ x \\]", { what: "the copied source pasted as it was" });
      await sleep(300);
      assertEq(await items.count(), 0, "with no chooser");
      await closeEditor(p2);
      assertNoProblems(p2);
    } finally { await p2.close(); }
  });

  await step("notes: a two-backtick code span is one inline code in the editor, as in the rendered view", async () => {
    const src = await alice2.api("/api/pages", { method: "POST", body: { title: "Code spans" } });
    await alice2.api(`/api/pages/${src.id}/ops`, { method: "POST", body: { client: "e2e", ops: [
      { op: "insert", id: "codespan1", parent: src.id, position: "a0", content: "Run ``a`**b**`` now" }] } });
    const ctxC = await alice2.context(browser);
    const p2 = await openPage(ctxC, `${server.base}/?ws=${second.id}&page=${src.id}`);
    try {
      const rendered = row(p2, "Run").locator(".blockRendered code");
      await rendered.waitFor();
      assertEq(await rendered.innerText(), "a`**b**", "the rendered view's code span");
      await editRow(p2, "Run");
      const code = p2.locator(".blockEditorCm .cmInlineCode");
      await code.first().waitFor();
      assertEq(JSON.stringify(await code.allInnerTexts()), JSON.stringify(["a`**b**"]), "the editor shows the same span, its backticks hidden");
      assertEq(await p2.locator(".blockEditorCm .cmStrong").count(), 0, "and nothing bold inside it");
      await closeEditor(p2);
      assertNoProblems(p2);
    } finally { await ctxC.close(); }
  });

  await step("notes: the handle menu duplicates and deletes a block", async () => {
    const wrap = page.locator(".sortableBlockWrap", { hasText: "third" }).first();
    await wrap.hover();
    await wrap.locator(".dragHandle").click();
    await page.locator(".ctxMenuItem", { hasText: "Duplicate" }).click();
    await saved([{ content: "first", children: [{ content: "second", children: [] }] }, { content: "third", children: [] }, { content: "third", children: [] }], "duplicate saved");
    const dup = page.locator(".sortableBlockWrap", { hasText: "third" }).nth(1);
    await dup.hover();
    await dup.locator(".dragHandle").click();
    await page.locator(".ctxMenuItem", { hasText: "Delete" }).click();
    await saved([{ content: "first", children: [{ content: "second", children: [] }] }, { content: "third", children: [] }], "delete saved");
    assertNoProblems(page);
  });

  await step("notes: the move-to-page dialog walks its pages by keys; page shortcuts wait behind it", async () => {
    // A page of its own in a second tab, so the tree the other steps check stays put.
    const src = await alice2.api("/api/pages", { method: "POST", body: { title: "Move source" } });
    await alice2.api(`/api/pages/${src.id}/ops`, { method: "POST", body: { client: "e2e", ops: [
      { op: "insert", id: "moveblk1", parent: src.id, position: "a0", content: "to be moved" }] } });
    const destA = await alice2.api("/api/pages", { method: "POST", body: { title: "Archive alpha" } });
    const destB = await alice2.api("/api/pages", { method: "POST", body: { title: "Archive beta" } });
    // The source page's socket, its messages to the tab held back while `held`
    // is set: the move's response then always lands before the room's delete.
    let socket = null, held = null;
    await ctx.routeWebSocket((url) => url.pathname === `/api/ws/page/${src.id}`, (ws) => {
      socket = ws;
      const server = ws.connectToServer();
      ws.onMessage((m) => server.send(m));
      server.onMessage((m) => (held ? held.push(m) : ws.send(m)));
    });
    const p2 = await openPage(ctx, `${server.base}/?ws=${second.id}&page=${src.id}`);
    const sent = []; // the batches the tab sends for the source page (from the move on)
    p2.on("request", (r) => {
      if (r.method() === "POST" && new URL(r.url()).pathname === `/api/pages/${src.id}/ops`) sent.push(r.postDataJSON());
    });
    try {
      await editRow(p2, "to be moved");
      await p2.keyboard.type(" now");
      await until(async () => (await tree(alice2, src.id))[0]?.content === "to be moved now", { what: "the edit saved" });
      await closeEditor(p2);
      const wrap = p2.locator(".sortableBlockWrap", { hasText: "to be moved" }).first();
      await wrap.hover();
      await wrap.locator(".dragHandle").click();
      await p2.locator(".ctxMenuItem", { hasText: "Move to page…" }).click();
      const dialog = p2.getByRole("dialog", { name: "Move block to page" });
      const box = dialog.getByRole("textbox", { name: "Move block to page…" });
      await box.waitFor();
      // Ctrl+Z and F2 belong to the page behind the dialog: neither acts.
      await p2.keyboard.press("ControlOrMeta+z");
      await p2.keyboard.press("F2");
      await sleep(500); // an undo would have saved by now
      assertEq(await p2.locator(".titleEdit").count(), 0, "F2 does not rename behind the dialog");
      assertEq((await tree(alice2, src.id))[0]?.content, "to be moved now", "Ctrl+Z does not undo behind the dialog");
      // The palette's keys (shared/ui/Palette.jsx): the field keeps the
      // focus, ↑↓ move the selection round the matches.
      await box.fill("archive");
      const items = dialog.getByRole("option");
      await until(async () => (await items.count()) === 2);
      const selected = async () => (await items.evaluateAll((els) => els.map((el) => el.getAttribute("aria-selected")))).indexOf("true");
      assertEq(await selected(), 0, "the best match is selected");
      await p2.keyboard.press("ArrowDown");
      assertEq(await selected(), 1);
      await p2.keyboard.press("ArrowDown");
      assertEq(await selected(), 0, "the selection goes round");
      await p2.keyboard.press("ArrowUp");
      assertEq(await selected(), 1);
      assert(await box.evaluate((el) => el === document.activeElement), "the field keeps the focus");
      const pick = (await items.nth(1).innerText()).includes("beta") ? destB : destA;
      held = [];
      sent.length = 0;
      await p2.keyboard.press("Enter");
      await until(async () => (await tree(alice2, pick.id)).some((b) => b.content === "to be moved now"), { what: "moved to the second match" });
      assertEq((await tree(alice2, src.id)).length, 0);
      await sleep(500); // a delete of its own would have gone out by now
      assert(!sent.some((b) => b.ops.some((op) => op.id === "moveblk1")), "the tab sends no op for the moved block");
      // The block leaves the page through the room's delete.
      const release = held;
      held = null;
      release.forEach((m) => socket.send(m));
      await until(async () => (await p2.locator(".sortableBlockWrap", { hasText: "to be moved" }).count()) === 0, { what: "the room's delete took the block off" });
      assertNoProblems(p2);
    } finally {
      await p2.close();
    }
  });

  await step("notes: block commands from the palette (new above, move down) and the keys Ctrl+Shift+K, F2", async () => {
    // Unbound block commands run from Ctrl+Shift+P on the focused row.
    await editRow(page, "third");
    await page.keyboard.press("ControlOrMeta+Shift+p");
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await palette.waitFor();
    await palette.getByRole("textbox").fill(">new block above");
    await until(async () => /New block above/.test(await palette.locator('[role="option"][aria-selected="true"]').textContent()));
    await page.keyboard.press("Enter");
    // The new block's editor has the focus, the caret at its start (the
    // empty doc shows its placeholder widget after the caret).
    await until(() => page.evaluate(() => {
      const ed = document.activeElement?.closest(".blockEditorCm .cm-content");
      const sel = document.getSelection();
      if (!ed || !(ed.querySelector(".cm-placeholder") || ed.textContent === "") || !sel?.anchorNode || !ed.contains(sel.anchorNode)) return false;
      const r = document.createRange(); r.setStart(ed, 0); r.setEnd(sel.anchorNode, sel.anchorOffset);
      return r.toString() === "";
    }), { what: "the new block's editor focused, caret at its start" });
    await page.keyboard.type("before");
    await saved([{ content: "first", children: [{ content: "second", children: [] }] }, { content: "before", children: [] }, { content: "third", children: [] }], "new block above");
    await page.keyboard.press("ControlOrMeta+Shift+p");
    await palette.waitFor();
    await palette.getByRole("textbox").fill(">move block down");
    await until(async () => /Move block down/.test(await palette.locator('[role="option"][aria-selected="true"]').textContent()));
    await page.keyboard.press("Enter");
    await saved([{ content: "first", children: [{ content: "second", children: [] }] }, { content: "third", children: [] }, { content: "before", children: [] }], "moved down");
    // Ctrl+Shift+K deletes the (one-line) block; the caret lands at the end of the block above.
    await editRow(page, "before");
    await page.keyboard.press("ControlOrMeta+Shift+k");
    await saved([{ content: "first", children: [{ content: "second", children: [] }] }, { content: "third", children: [] }], "line deleted");
    await until(() => page.evaluate(() => document.activeElement?.closest(".cm-content")?.textContent === "third"), { what: "the caret moves to the block above" });
    await closeEditor(page);
    await page.keyboard.press("F2");
    await page.locator(".titleEdit").waitFor();
    await page.keyboard.press("Escape");
    await until(async () => (await page.locator(".titleEdit").count()) === 0, { what: "rename cancelled" });
    assertNoProblems(page);
  });

  await step("notes: a paused grip can enter a folded branch, cancel, or drop beside a hidden child", async () => {
    const pg = await seedNotes("Folded drop", [
      ["peekP", "Parent"], ["peekBranch", "Branch", "peekP"], ["peekA", "Old child", "peekBranch"],
      ["peekB", "Next child", "peekBranch"], ["peekM", "Moved"],
    ]);
    const p = await openPage(ctx, `${server.base}/?ws=${second.id}&page=${pg.id}`);
    try {
      const wrap = (id) => p.locator(`.sortableBlockWrap[data-block-id="${id}"]`);
      const toggle = wrap("peekP").locator(".collapseBtn[aria-expanded]");
      const inner = wrap("peekBranch").locator(".collapseBtn[aria-expanded]");
      await inner.click();
      await wrap("peekA").waitFor({ state: "detached" });
      await toggle.click();
      await wrap("peekBranch").waitFor({ state: "detached" });
      const enter = async () => {
        await wrap("peekM").hover();
        const from = await wrap("peekM").locator(".dragHandle").boundingBox();
        const to = await wrap("peekP").boundingBox();
        await p.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
        await pressGrip(p);
        // WebKit needs to see the grip move before it leaves its row.
        await p.mouse.move(from.x + from.width / 2 + 7, from.y + from.height / 2, { steps: 4 });
        await p.mouse.move(to.x + 110, to.y + to.height / 2);
        await p.mouse.move(to.x + 112, to.y + to.height / 2);
        await wrap("peekBranch").waitFor({ timeout: 4000 });
        assertEq(await toggle.getAttribute("aria-expanded"), "true", "the branch opens under the stationary pointer");
        assertEq(await inner.getAttribute("aria-expanded"), "false", "a nested fold keeps its own state");
      };
      await enter();
      await p.keyboard.press("Escape");
      await p.mouse.up();
      await wrap("peekBranch").waitFor({ state: "detached", timeout: 4000 });
      assertEq(await toggle.getAttribute("aria-expanded"), "false", "cancel restores the fold");
      await enter();
      const branch = await wrap("peekBranch").boundingBox();
      await p.mouse.move(branch.x + 100, branch.y + branch.height / 2);
      await p.mouse.move(branch.x + 101, branch.y + branch.height / 2);
      await wrap("peekA").waitFor({ timeout: 4000 });
      const child = await wrap("peekA").boundingBox();
      await p.mouse.move(child.x + 105, child.y + child.height - 3);
      await p.mouse.move(child.x + 106, child.y + child.height - 3);
      await p.locator('[data-block-id="peekA"] + .blockDropPreview').waitFor({ timeout: 4000 });
      await p.mouse.up();
      const landed = () => p.waitForFunction(() => document.getAnimations().some((a) =>
        a.id === "blockMove" && a.effect.target.closest("[data-block-id]")?.dataset.blockId === "peekM"), null, { timeout: 1600 });
      await landed();
      await until(async () => (await tree(alice2, pg.id))[0].children[0].children[1]?.content === "Moved", { what: "drop between the children" });
      assertEq(await toggle.getAttribute("aria-expanded"), "true", "the destination stays open");
      assertEq(await wrap("peekM").getAttribute("data-depth"), "2", "the moved row is visible in the branch");
      await arrived(p.locator(".blockList"));
      await p.keyboard.press("ControlOrMeta+z");
      await landed();
      await until(async () => (await tree(alice2, pg.id))[1]?.content === "Moved", { what: "one undo returns the moved row" });
      assertNoProblems(p);
    } finally { await p.close(); }
  });

  await step("notes: dragging a block highlights its new row and parent only for the duration of the drag (#88)", async () => {
    const wrap = (text) => page.locator(".sortableBlockWrap", { hasText: text }).first();
    const handle = (text) => wrap(text).locator(".dragHandle").first().elementHandle();
    const preview = page.locator(".blockDropPreview");
    const slot = preview.locator(".blockDropSlot");
    const rowX = async (text) => (await wrap(text).locator(".blockRow").first().boundingBox()).x;
    const at = (x, y, what) => until(async () => {
      const box = await slot.boundingBox({ timeout: 500 });
      return box && Math.abs(box.x - x) < 1 && Math.abs(box.y - y) < 1;
    }, { what });
    const over = (text, fraction) => wrap(text).evaluate((el, fraction) => {
      const r = el.getBoundingClientRect();
      el.querySelector(".blockBody").dispatchEvent(new DragEvent("dragover", {
        bubbles: true, cancelable: true, dataTransfer: window.__e2eDrag.dt,
        clientX: r.right - 60, clientY: r.top + fraction * r.height,
      }));
    }, fraction);
    const a = await wrap("first").boundingBox(), b = await wrap("second").boundingBox();
    const first = await rowX("first"), second = await rowX("second");
    let drag = await startDrag(page, await handle("third"), "first");
    await at(first, a.y, "before first at the top level");
    assertEq(await page.locator("[data-drop-parent], .dropIndicator").count(), 0, "no parent or line at top level");
    assertEq(await preview.textContent(), "third", "one copy of the note without hierarchy labels");
    assertEq(await slot.locator("svg").count(), 1, "grip in the highlighted row");
    assert(Math.abs((await wrap("first").boundingBox()).y - a.y - b.height) < 1, "the slot makes room for one line");
    await over("first", 0.9);
    await at(first, b.y + b.height, "after the entire first branch");
    await over("first", 0.5);
    await at(second, a.y + a.height, "first child, ahead of the old children");
    const checkParent = async (text) => {
      const parent = page.locator("[data-drop-parent] .blockRow");
      assertEq(await parent.innerText(), text, "only the receiving parent lights up");
      const fill = (el) => getComputedStyle(el).backgroundColor;
      const tint = await parent.evaluate(fill);
      assert(tint !== "rgba(0, 0, 0, 0)" && tint !== await slot.evaluate(fill), "parent and slot have distinct fills");
      assertEq(await parent.locator(":scope > :first-child .turnChev").count(), 1, "parent shows a fold caret");
    };
    await checkParent("first");
    await over("second", 0.1);
    await at(second, b.y, "a sibling of second lines up with it");
    await checkParent("first");
    await over("second", 0.5);
    await at(second + (second - first), b.y + b.height, "one more real indent at depth");
    await checkParent("second");
    await over("third", 0.5);
    await preview.waitFor({ state: "detached", timeout: 5000 });
    await drag.finish("elsewhere");
    assertEq(await page.locator("[data-drop-parent], .collapseSpacer .turnChev").count(), 0, "no stale parent or caret");
    // A handle drag opens the slot and the drop moves the block.
    drag = await startDrag(page, await handle("third"), "first");
    await preview.waitFor({ timeout: 5000 });
    await drag.finish("drop");
    await preview.waitFor({ state: "detached", timeout: 5000 });
    await saved([{ content: "third", children: [] }, { content: "first", children: [{ content: "second", children: [] }] }], "moved above");
    // A drag whose end no row sees (a dragend elsewhere) still takes it away.
    drag = await startDrag(page, await handle("first"), "third");
    await preview.waitFor({ timeout: 5000 });
    await drag.finish("elsewhere");
    await preview.waitFor({ state: "detached", timeout: 5000 });
    // Anything else dragged over the notes (rendered text here) shows none.
    drag = await startDrag(page, await row(page, "third").locator(".blockRendered").first().elementHandle(), "first");
    await sleep(300);
    assertEq(await preview.count(), 0, "no slot for a non-block drag");
    await drag.finish("elsewhere");
    // Put the tree back for the steps below.
    drag = await startDrag(page, await handle("first"), "third");
    await preview.waitFor({ timeout: 5000 });
    await drag.finish("drop");
    await saved([{ content: "first", children: [{ content: "second", children: [] }] }, { content: "third", children: [] }], "moved back");
    assertEq(await preview.count(), 0, "no slot after the drop");
    // The native hit areas include the handles and the blank indent.
    // Nesting opens a folded parent, then a move straight left promotes
    // the same note to the gap beyond that parent's last descendant.
    const carry = async (x, y) => {
      await wrap("third").hover();
      const grip = await (await handle("third")).boundingBox();
      await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
      await pressGrip(page);
      // A quick drag can leave the handle's row in one mouse move.
      await page.mouse.move(x, y);
      await page.mouse.move(x + 1, y);
      await page.mouse.move(x + 2, y);
    };
    // Moving into the opened slot keeps it stable. A deliberate horizontal
    // move changes only the level, and releasing over the slot uses it.
    await arrived(page.locator(".blockList")); // the move back can still be animating after it saves
    const secondRow = await wrap("second").boundingBox();
    const x = second + 70, y = secondRow.y + secondRow.height;
    await carry(x, y - 3);
    await at(second, y, "after second at its level");
    const slide = async (dx) => {
      await page.mouse.move(x + dx, y + 12);
      await page.mouse.move(x + dx + 1, y + 12);
    };
    await slide(0);
    await slide(6);
    await at(second, y, "a wobble inside the slot keeps its level");
    await slide(26);
    await at(second + (second - first), y, "dragging right in the slot nests under second");
    await checkParent("second");
    await slide(0);
    await at(second, y, "dragging back restores the sibling");
    await checkParent("first");
    await slide(26);
    await at(second + (second - first), y, "the preview comes back to the same gap");
    await page.mouse.up();
    await saved([{ content: "first", children: [{ content: "second", children: [{ content: "third", children: [] }] }] }], "dropped in the highlighted slot");
    await page.keyboard.press("ControlOrMeta+z");
    await saved([{ content: "first", children: [{ content: "second", children: [] }] }, { content: "third", children: [] }], "undo the nested move");
    await arrived(page.locator(".blockList"));
    await wrap("first").locator(".collapseBtn").first().click();
    await wrap("second").waitFor({ state: "detached" });
    const folded = await wrap("first").boundingBox();
    await carry(first + 58, folded.y + folded.height / 2);
    await at(second, folded.y + folded.height, "a nested slot under a folded row");
    await page.mouse.up();
    await saved([{ content: "first", children: [{ content: "third", children: [] }, { content: "second", children: [] }] }], "nested first");
    await wrap("second").waitFor();
    const nested = await wrap("third").boundingBox(), last = await wrap("second").boundingBox();
    await carry(folded.x + 10, nested.y + nested.height / 2);
    await at(first, last.y + last.height, "left in the indent, after the parent");
    await page.mouse.up();
    await saved([{ content: "first", children: [{ content: "second", children: [] }] }, { content: "third", children: [] }], "promoted");
    await preview.waitFor({ state: "detached" });
    assertEq(await page.locator(".blockList[data-block-drop]").count(), 0, "the release restores the hover controls");
    // The drop revealed the children only for this view. Reload to check
    // the saved fold, then reopen it for later edits of "second".
    await page.reload();
    await wrap("first").locator('.collapseBtn[aria-expanded="false"]').click();
    await wrap("second").waitFor();
    assertNoProblems(page);
  });

  await step("notes: dragging a block from the grip edge into heading gaps and the blank below the tree", async () => {
    const src = await alice2.api("/api/pages", { method: "POST", body: { title: "Drop gaps" } });
    const ops = [
      ["carry", src.id, "carry"], ["outer", src.id, "outer"], ["intro", "outer", "intro"],
      ["inner", "outer", "## Inside"], ["end", src.id, "## End"], ["last", "end", "last"],
    ].map(([id, parent, content], i) => ({ op: "insert", id, parent, content, position: "a" + i }));
    await alice2.api(`/api/pages/${src.id}/ops`, { method: "POST", body: { client: "e2e", ops } });
    const p = await openPage(ctx, `${server.base}/?ws=${second.id}&page=${src.id}`);
    try {
      const wrap = (id) => p.locator(`.sortableBlockWrap[data-block-id="${id}"]`);
      await wrap("carry").hover();
      const grip = await wrap("carry").locator(".dragHandle").boundingBox();
      // The empty space to the right of the dots at the top of a leaf.
      await p.mouse.move(grip.x + grip.width + 3, (await wrap("carry").boundingBox()).y + 1);
      await pressGrip(p);
      const checkGap = async (id, below = false) => {
        const r = await wrap(id).boundingBox();
        const row = await wrap(id).locator(".blockRow").first().boundingBox();
        const last = await wrap("last").boundingBox();
        const pointerY = below ? last.y + last.height + 28 : r.y - 6;
        await p.mouse.move(r.x + 105, pointerY);
        await p.mouse.move(r.x + 106, pointerY);
        await until(async () => {
          const slot = await p.locator(".blockDropSlot").boundingBox({ timeout: 500 });
          const prev = await wrap(below ? "last" : id === "inner" ? "intro" : "inner").boundingBox();
          return slot && Math.abs(slot.x - row.x) < 1 && Math.abs(slot.y - prev.y - prev.height) < 1;
        }, { what: "drop in the whitespace by " + id });
      };
      await checkGap("inner");
      await checkGap("end");
      await checkGap("end", true);
      await p.mouse.up();
      await until(async () => (await tree(alice2, src.id)).at(-1)?.content === "carry", { what: "moved past the last branch" });
      await p.locator(".blockDropPreview").waitFor({ state: "detached" });
      assertNoProblems(p);
    } finally { await p.close(); }
  });

  await step("notes: a drag across notes selects their text and copies each note's part; whole notes are selected as in Notion — Esc on that text, a box from the blank, Shift+click, Esc in a note — and their keys, menu and handle act on them all, each one undo step", async () => {
    const src = await alice2.api("/api/pages", { method: "POST", body: { title: "Select source" } });
    await alice2.api(`/api/pages/${src.id}/ops`, { method: "POST", body: { client: "e2e", ops: [
      { op: "insert", id: "selA", parent: src.id, position: "a0", content: "alpha" },
      { op: "insert", id: "selB", parent: src.id, position: "a1", content: "bravo" },
      { op: "insert", id: "selBk", parent: "selB", position: "a0", content: "bravo kid" },
      { op: "insert", id: "selC", parent: src.id, position: "a2", content: "charlie" },
      { op: "insert", id: "selD", parent: src.id, position: "a3", content: "delta" },
      { op: "insert", id: "selE", parent: src.id, position: "a4", content: "echo" }] } });
    const n = (content, children = []) => ({ content, children });
    const start = [n("alpha"), n("bravo", [n("bravo kid")]), n("charlie"), n("delta"), n("echo")];
    const savedHere = (want, what) => until(async () => same(await tree(alice2, src.id), want), { what });
    const p2 = await openPage(ctx, `${server.base}/?ws=${second.id}&page=${src.id}`);
    try {
      await p2.waitForSelector(".blockRow", { timeout: 15000 });
      const picked = () => p2.locator(".blockRow.selected .blockRendered").allInnerTexts();
      const isPicked = (want, what) => until(async () => same(await picked(), want), { what });
      const centre = async (text) => {
        const box = await row(p2, text).locator(".blockBody").boundingBox();
        return { x: box.x + Math.min(30, box.width / 2), y: box.y + box.height / 2 };
      };
      const dragMouse = async (from, to) => {
        await p2.mouse.move(from.x, from.y);
        await p2.mouse.down();
        await p2.mouse.move(to.x, to.y, { steps: 12 });
        await p2.mouse.up();
      };

      // A drag from one note into another selects text, from inside the
      // first to inside the last, the notes between whole: no note is
      // selected and the editor the press opened is closed.
      await dragMouse(await centre("bravo"), await centre("delta"));
      await until(async () => (await p2.evaluate(() => getSelection().toString())).includes("charlie"), { what: "the drag selected text across the notes" });
      assertEq((await picked()).length, 0, "no note is selected");
      assertEq(await p2.locator(".blockEditorCm").count(), 0, "the editor the press opened is closed");
      // A copy (fired where the browser fires it, at the selection's start)
      // takes each note's part, a blank line between, and none of the rows'
      // buttons and handles between them.
      const copied = await p2.evaluate(() => {
        const start = getSelection().getRangeAt(0).startContainer;
        const dt = new DataTransfer();
        (start.nodeType === 3 ? start.parentElement : start)
          .dispatchEvent(new ClipboardEvent("copy", { clipboardData: dt, bubbles: true, cancelable: true }));
        return dt.getData("text/plain");
      });
      const parts = copied.split("\n\n");
      assertEq(JSON.stringify(parts.slice(1, 3)), JSON.stringify(["bravo kid", "charlie"]), `the notes between whole (${JSON.stringify(copied)})`);
      assert(parts.length === 4 && "bravo".endsWith(parts[0]) && parts[0].length < 5 && "delta".startsWith(parts[3]) && parts[3].length < 5,
        `the first and last notes in part (${JSON.stringify(copied)})`);
      // Esc on the text selects the notes it runs across.
      await p2.keyboard.press("Escape");
      await isPicked(["bravo", "bravo kid", "charlie", "delta"], "Esc selected bravo to delta");
      assertEq(await p2.evaluate(() => getSelection().toString()), "", "and the text selection went");
      await p2.keyboard.press("Tab");
      await savedHere([n("alpha", [n("bravo", [n("bravo kid")]), n("charlie"), n("delta")]), n("echo")], "Tab indented the three under alpha");
      await p2.keyboard.press("Shift+Tab");
      await savedHere(start, "Shift+Tab put them back");
      await p2.keyboard.press("ControlOrMeta+Shift+ArrowUp");
      await savedHere([n("bravo", [n("bravo kid")]), n("charlie"), n("delta"), n("alpha"), n("echo")], "moved up as one");
      await p2.keyboard.press("ControlOrMeta+Shift+ArrowDown");
      await savedHere(start, "moved back down");
      await p2.keyboard.press("Delete");
      await savedHere([n("alpha"), n("echo")], "Delete removed the three and what is under them");
      assertEq((await picked()).length, 0, "nothing stays selected");
      await p2.keyboard.press("ControlOrMeta+z");
      await savedHere(start, "one undo brings them all back");

      // A drag from the blank beside the notes draws a box; Esc lets go.
      // The undo put three notes back and the rows below glide to their
      // places (shared/ui/ListMotion.jsx): they are measured at rest, or
      // the box starts beside delta and touches it alone.
      await arrived(p2.locator(".blockList"));
      const blank = await p2.evaluate(() => {
        const BLANK = ["blockList", "listMotion", "sortableBlockWrap", "rowHandles", "blockFold", "blockChildren"];
        const rows = [...document.querySelectorAll(".blockList .blockRowWrap")];
        const last = rows[rows.length - 1].getBoundingClientRect();
        const y = last.top + last.height / 2;
        for (let x = Math.ceil(document.querySelector(".blockList").getBoundingClientRect().left) + 1; x < last.left; x++) {
          const el = document.elementFromPoint(x, y);
          if (el && BLANK.some((c) => el.classList.contains(c))) return { x, y };
        }
        return null;
      });
      assert(blank, "there is blank space beside the last note");
      const delta = await centre("delta");
      await dragMouse(blank, { x: blank.x + 120, y: delta.y });
      await isPicked(["delta", "echo"], "the box selected the two notes it touches");
      assertEq(await p2.locator(".blockSelectBand").count(), 0, "the box goes with the release");
      await p2.keyboard.press("Escape");
      await isPicked([], "Esc let them go");

      // Shift+click from the note being written in; the handle's menu acts on all.
      await row(p2, "alpha").locator(".blockBody").click();
      await p2.waitForSelector(".blockEditorCm .cm-content", { timeout: 5000 });
      await row(p2, "charlie").locator(".blockBody").click({ modifiers: ["Shift"] });
      await isPicked(["alpha", "bravo", "bravo kid", "charlie"], "Shift+click selected from the note being edited");
      assertEq(await p2.locator(".blockEditorCm").count(), 0, "and closed its editor");
      const wrapC = p2.locator(".sortableBlockWrap", { hasText: "charlie" }).first();
      await wrapC.hover();
      await wrapC.locator(".dragHandle").click();
      await p2.locator(".ctxMenuItem", { hasText: "Delete 3 blocks" }).click();
      await savedHere([n("delta"), n("echo")], "the menu deleted the three");
      await p2.keyboard.press("ControlOrMeta+z");
      await savedHere(start, "and one undo brought them back");

      // Esc in a note selects it, Alt+Shift+click adds one, and a selected
      // note's handle drags them both.
      await editRow(p2, "echo");
      await p2.keyboard.press("Escape");
      await isPicked(["echo"], "Esc in the editor selected its note");
      assertEq(await p2.locator(".blockEditorCm").count(), 0, "its editor closed");
      await row(p2, "alpha").locator(".blockBody").click({ modifiers: ["Alt", "Shift"] });
      await isPicked(["alpha", "echo"], "Alt+Shift+click added alpha");
      const handleE = await p2.locator(".sortableBlockWrap", { hasText: "echo" }).first().locator(".dragHandle").first().elementHandle();
      const drag = await startDrag(p2, handleE, "charlie");
      assertEq(await p2.locator(".blockDropSlot").textContent(), "2 selected", "multiple roots use a single compact slot");
      await drag.finish("drop");
      await savedHere([n("bravo", [n("bravo kid")]), n("alpha"), n("echo"), n("charlie"), n("delta")], "both moved above charlie, in order");
      await p2.keyboard.press("ControlOrMeta+z");
      await savedHere(start, "one undo for the drop");

      // Two selected rows can be just one subtree. Even a drag from
      // the child's handle carries that entire selection.
      await p2.keyboard.press("Escape");
      await arrived(p2.locator(".blockList"));
      await row(p2, "bravo").locator(".blockBody").click();
      await p2.waitForSelector(".blockEditorCm .cm-content", { timeout: 5000 });
      await row(p2, "bravo kid").locator(".blockBody").click({ modifiers: ["Shift"] });
      await isPicked(["bravo", "bravo kid"], "both rows of the branch selected");
      const childHandle = await p2.locator('.sortableBlockWrap[data-block-id="selBk"] .dragHandle').elementHandle();
      const branch = await startDrag(p2, childHandle, "alpha");
      await branch.finish("drop");
      await savedHere([n("bravo", [n("bravo kid")]), n("alpha"), n("charlie"), n("delta"), n("echo")], "the selected root and its child moved together");
      assertNoProblems(p2);
    } finally {
      await p2.close();
    }
  });

  await step("notes: a todo renders as a checkbox and clicking it writes [x]", async () => {
    await editRow(page, "third");
    await page.keyboard.press("Enter");
    await page.keyboard.type("- [ ] buy milk");
    await closeEditor(page);
    const box = row(page, "buy milk").locator("input.mdTaskCheckbox").first();
    await box.waitFor({ timeout: 5000 });
    await box.click();
    await until(async () => JSON.stringify(await tree(alice2, pageId)).includes("- [x] buy milk"), { what: "checkbox toggled in the source" });
    assertNoProblems(page);
  });

  await step("notes: a fenced code block wraps long tokens and colours JS and TeX in the rendered note and the editor's code card", async () => {
    // highlight.js is a chunk of its own, loaded on first use (editor/codeHighlight.js): the code shows, then colours in place;
    // the chunk carries highlight.js's LaTeX beside lib/common (editor/highlighter.js), so a tex fence colours as well
    const host = await alice2.api("/api/pages", { method: "POST", body: { title: "Code colours" } });
    const token = "abcd1234".repeat(64);
    await alice2.api("/api/blocks", { method: "POST", body: { parent_id: host.id,
      content: "Intro line\n\n```\n" + token + "\n```\n\n```js\nconst answer = 42;\n```\n\n```tex\n\\section{Results} % the numbers\n```" } });
    const ctx2 = await alice2.context(browser);
    const page2 = await openPage(ctx2, `${server.base}/?ws=${second.id}&page=${host.id}`);
    const wrapped = async (selector) => {
      const card = page2.locator(selector, { hasText: token });
      const code = card.locator("code");
      assertEq(await code.textContent(), token, "wrapping leaves the single source line intact");
      const layout = await code.evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const lines = [...range.getClientRects()];
        const pre = el.parentElement;
        return { rows: lines.length, right: lines[0].right, height: el.clientHeight,
          overflow: Math.max(el.scrollWidth - el.clientWidth, pre.scrollWidth - pre.clientWidth) };
      });
      assert(layout.rows > 1 && layout.overflow <= 1, `${selector} wraps inside the card: ${JSON.stringify(layout)}`);
      assert(layout.right <= (await card.locator(".codeCopyBtn").boundingBox()).x, `${selector} leaves room for Copy`);
      return layout.height;
    };
    try {
      await page2.locator(".blockBody pre code .hljs-keyword").first().waitFor();
      await page2.locator(".blockBody pre.codeBlock", { hasText: "\\section" }).locator(".hljs-keyword").first().waitFor();
      const height = await wrapped(".blockBody pre.codeBlock");
      // in the editor, with the caret on the intro, the fence is a code card, coloured too
      await page2.locator(".blockBody").getByText("Intro line").click();
      await page2.locator(".blockEditorCm .cmCodeWidget code .hljs-keyword").first().waitFor();
      await page2.locator(".blockEditorCm .cmCodeWidget", { hasText: "\\section" }).locator("code .hljs-keyword").first().waitFor();
      assertEq(await wrapped(".blockEditorCm .cmCodeWidget"), height, "the wrapped card keeps its height on opening the editor");
      assertNoProblems(page2);
    } finally {
      await ctx2.close();
    }
  });

  await step("notes: an embed card's checkbox merges into a source edited on its own page; reopening shows the source as it is", async () => {
    const before = "- [ ] task A\n- [ ] task B";
    const source = await alice2.api("/api/pages", { method: "POST", body: { title: "Embed source" } });
    const x = await alice2.api("/api/blocks", { method: "POST", body: { parent_id: source.id, content: before } });
    const host = await alice2.api("/api/pages", { method: "POST", body: { title: "Embed host" } });
    await alice2.api("/api/blocks", { method: "POST", body: { parent_id: host.id, content: `![[${x.id}]]` } });
    const ctx2 = await alice2.context(browser);
    const page2 = await openPage(ctx2, `${server.base}/?ws=${second.id}&page=${host.id}`);
    try {
      const card = page2.locator(".blockEmbedCard").first();
      await until(async () => (await card.innerText()).includes("task B"), { what: "the embed card rendered" });
      // Another tab adds to the source while this card shows its older copy.
      const elsewhere = `${before}\nWritten elsewhere.`;
      await alice2.api(`/api/blocks/${x.id}`, { method: "PUT", body: { content: elsewhere, base: before } });
      await card.locator("input.mdTaskCheckbox").first().click();
      const merged = "- [x] task A\n- [ ] task B\nWritten elsewhere.";
      await until(async () => (await alice2.api(`/api/blocks/${x.id}`)).content === merged, { what: "the tick merged, the addition kept" });
      await until(async () => (await card.innerText()).includes("Written elsewhere."), { what: "the card shows the stored text" });
      // Off to the source page and back: the card is fetched again on the way in.
      await card.locator(".blockEmbedSrc").click();
      await until(() => new URL(page2.url()).searchParams.get("block") === source.id, { what: "the source page opened" });
      await alice2.api(`/api/blocks/${x.id}`, { method: "PUT", body: { content: `${merged}\nAnd more.`, base: merged } });
      await page2.getByRole("button", { name: "Back", exact: true }).click();
      await until(async () => (await page2.locator(".blockEmbedCard").first().innerText()).includes("And more."),
        { what: "the reopened page shows the source's current text" });
      // A copy in the card's own editor puts its source on the clipboard; the
      // rendered view's copy leaves a copy already made alone.
      await page2.locator(".blockEmbedCard").first().getByText("And more.").click();
      const editor = page2.locator(".blockEmbedCard .cm-content").first();
      await editor.waitFor();
      const [copied, held] = await editor.evaluate((el) => {
        const view = el.cmTile.root.view;
        view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
        const dt = new DataTransfer();
        el.dispatchEvent(new ClipboardEvent("copy", { clipboardData: dt, bubbles: true, cancelable: true }));
        return [dt.getData("text/plain"), view.state.doc.toString()];
      });
      assertEq(copied, held, "the clipboard holds the card's source");
      await page2.keyboard.press("Escape");
      assertNoProblems(page2);
    } finally { await ctx2.close(); }
  });

  await step("notes: an uploaded image renders (URL carries the workspace) and survives reload", async () => {
    const up = await alice2.upload("/api/upload-image", PNG_1PX, "dot.png", "image/png");
    await editRow(page, "buy milk");
    await page.keyboard.press("Enter");
    await page.keyboard.type(`![](${up.url})`);
    await closeEditor(page);
    const check = async () => {
      const imgs = await page.$$eval("img.mdImg", (els) => els.map((e) => [e.getAttribute("src"), e.naturalWidth]));
      return imgs.length === 1 && imgs[0][0].includes(`ws=${second.id}`) && imgs[0][1] === 1 ? imgs[0][0] : null;
    };
    await until(check, { what: "rendered image with ?ws=" });
    await page.reload();
    await page.waitForSelector(".blockRow", { timeout: 15000 });
    const src = await until(check, { what: "rendered image after reload" });
    assertNoProblems(page);
    return src;
  });

  await step("notes: in the editor an image stays a picture with the caret beside it; right-click shows the source", async () => {
    const up = await alice2.upload("/api/upload-image", PNG_1PX, "dot2.png", "image/png");
    await editRow(page, "buy milk");
    await page.keyboard.press("Shift+Enter"); // a line break; list continuation makes line 2 a new todo item
    await page.keyboard.type(`![](${up.url})`);
    const widgets = () => page.$$eval(".blockEditorCm .cmImgWidget img", (els) => els.map((e) => [e.getAttribute("src"), e.naturalWidth]));
    // The caret sits right after the image it just typed: the boundary keeps the picture.
    await until(async () => {
      const imgs = await widgets();
      return imgs.length === 1 && imgs[0][0].includes(`ws=${second.id}`) && imgs[0][1] === 1;
    }, { what: "image widget in the editor" });
    await page.keyboard.press("ControlOrMeta+Home");
    await page.keyboard.press("ControlOrMeta+End"); // back to the image's end: still a picture
    assertEq((await widgets()).length, 1, "the caret at the image's end keeps the picture");
    await page.locator(".blockEditorCm .cmImgWidget").click({ button: "right" });
    await until(async () => {
      const raw = await page.$eval(".blockEditorCm .cm-content", (el) => el.textContent);
      return (await widgets()).length === 0 && raw.includes("![](");
    }, { what: "right-click reveals the raw image source" });
    await closeEditor(page);
    await until(async () => JSON.stringify(await tree(alice2, pageId)).includes(`- [ ] ![](${up.url})`), { what: "image line saved" });
    assertNoProblems(page);
  });

  await step("notes: one blank line is a paragraph break, a second one renders as an empty line", async () => {
    await editRow(page, "third");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("after gap");
    await closeEditor(page);
    await until(async () => JSON.stringify(await tree(alice2, pageId)).includes("third\\n\\n\\nafter gap"), { what: "blank lines saved" });
    const paras = await row(page, "after gap").locator(".blockRendered p").allTextContents();
    assertEq(JSON.stringify(paras), JSON.stringify(["third", "\u00a0", "after gap"]), "an empty paragraph between the two");
    assertNoProblems(page);
  });

  await step("notes: colored text via the / menu and a foldable [!note]- callout", async () => {
    await editRow(page, "after gap");
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.press("Shift+Enter");
    // The bare "/" list comes in groups, the footer hints at the colours;
    // a typed query is one ranked list, fuzzy, its letters marked where
    // they matched; each row names the command to type.
    await page.keyboard.type("/");
    const groups = page.locator(".slashMenu .slashMenuTitle");
    const chosen = page.locator(".slashMenu .slashMenuItem.selected");
    await groups.first().waitFor();
    assertEq(JSON.stringify(await groups.allTextContents()), JSON.stringify(["Text", "Math", "Insert", "Link", "Style"]), "the / menu's groups");
    assertEq(await chosen.locator(".slashMenuLabel").innerText(), "Heading 1", "Text comes first");
    assertEq(await chosen.locator(".slashMenuName").innerText(), "/h1", "the row names its command");
    assert((await page.locator(".slashMenuFooter").innerText()).includes("red"), "the footer names the colours");
    await page.keyboard.type("cb");
    await until(async () => await chosen.locator(".slashMenuLabel").innerText() === "Code block", { what: "/cb is the Code block" });
    assertEq(JSON.stringify(await chosen.locator(".slashMenuLabel mark").allTextContents()), JSON.stringify(["C", "b"]), "the fuzzy letters marked in the label");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    await page.keyboard.type("red");
    assertEq(await groups.count(), 0, "a typed query shows no groups");
    assertEq(await chosen.locator(".slashMenuName mark").innerText(), "red", "the typed name marked");
    await page.getByRole("button", { name: /Red text/ }).click();
    // The command lands through a React round trip that sets the content
    // first and the caret a beat later; type once the caret sits inside the
    // span (the diagrams step waits for its selection the same way).
    await page.waitForFunction(() => {
      const sel = document.getSelection();
      const ed = document.activeElement?.closest(".cm-content");
      if (!ed || !sel?.anchorNode || !ed.contains(sel.anchorNode)) return false;
      const r = document.createRange(); r.setStart(ed, 0); r.setEnd(sel.anchorNode, sel.anchorOffset);
      return r.toString().endsWith('#e5484d">');
    }, null, { timeout: 5000 });
    await page.keyboard.type("hot");
    await page.keyboard.press("End");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("> [!note]- Proof");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("hidden body");
    await closeEditor(page);
    await until(async () => JSON.stringify(await tree(alice2, pageId)).includes('<span style=\\"color:#e5484d\\">hot</span>'), { what: "the color span saved as inline HTML" });
    const colored = row(page, "hot").locator('.blockRendered span[style*="color"]');
    assertEq(await colored.innerText(), "hot", "the rendered view colors the run");
    const details = row(page, "Proof").locator("details.callout");
    assertEq(await details.count(), 1, "the fold flag renders a <details>");
    assertEq(await details.evaluate((el) => el.open), false, "'-' starts collapsed");
    await details.locator("summary").click();
    assertEq(await details.evaluate((el) => el.open), true, "the title toggles it");
    assertEq(await page.locator(".blockEditorCm").count(), 0, "toggling never opens the editor");
    assertNoProblems(page);
  });

  await step("notes: the selection toolbar formats selected text — bold, underline, a color — and waits for a mouse selection's release", async () => {
    await editRow(page, "Proof");
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("make this bold now");
    // A keyboard selection shows the bar at once, above the selected line.
    for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowLeft");
    for (let i = 0; i < 4; i++) await page.keyboard.press("Shift+ArrowLeft");
    const bar = page.locator(".selTools");
    const bold = bar.locator('[data-command="block.bold"]');
    await bar.waitFor();
    assertEq(await bold.getAttribute("aria-pressed"), "false", "Bold starts unpressed");
    assertEq(await bold.getAttribute("title"), `Bold (${keyLabel("Mod-b")})`, "the title names the chord");
    const barBox = await bar.boundingBox();
    const selTop = await page.evaluate(() => getSelection().getRangeAt(0).getBoundingClientRect().top);
    assert(barBox.y + barBox.height <= selTop + 1, `the bar (bottom ${barBox.y + barBox.height}) sits above the selection (top ${selTop})`);
    // Each tool keeps the text selected, so the next one applies to it too.
    await bold.click();
    await until(async () => await bold.getAttribute("aria-pressed") === "true", { what: "Bold pressed once applied" });
    await bar.locator('[data-command="block.underline"]').click();
    await until(async () => await bar.locator('[data-command="block.underline"]').getAttribute("aria-pressed") === "true", { what: "Underline pressed" });
    await bar.getByRole("button", { name: "Color", exact: true }).click();
    await bar.getByRole("button", { name: "Red text" }).click();
    await bar.getByRole("button", { name: "Color", exact: true }).click();
    await until(async () => await bar.getByRole("button", { name: "Red text" }).getAttribute("aria-pressed") === "true", { what: "the run's color marked" });
    // Escape puts the bar away; the selection stays.
    await page.keyboard.press("Escape");
    await bar.waitFor({ state: "detached" });
    assertEq(await page.evaluate(() => getSelection().toString()), "bold", "Escape keeps the selection");
    // A mouse drag: no bar while the button is down, one in place after.
    const word = await page.evaluate(() => {
      const walker = document.createTreeWalker(document.querySelector(".blockEditorCm .cm-content"), NodeFilter.SHOW_TEXT);
      for (let n; (n = walker.nextNode());) {
        const i = n.data.indexOf("make this");
        if (i < 0) continue;
        const r = document.createRange();
        r.setStart(n, i);
        r.setEnd(n, i + 4);
        const b = r.getBoundingClientRect();
        return { x1: b.left + 1, x2: b.right - 1, y: b.top + b.height / 2 };
      }
      return null;
    });
    assert(word, "the typed line is in the editor");
    await page.mouse.move(word.x1, word.y);
    await page.mouse.down();
    await page.mouse.move(word.x2, word.y, { steps: 4 });
    await sleep(150);
    assertEq(await bar.count(), 0, "no bar while the button is held");
    await assertOpensInPlace(page, ".selTools", () => page.mouse.up(), { what: "the selection toolbar" });
    await bar.waitFor();
    assertEq(await page.evaluate(() => getSelection().toString()), "make", "the drag selected the word");
    // Ctrl+U is the toolbar's Underline from the keyboard.
    await page.keyboard.press("End");
    for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("ControlOrMeta+u");
    await closeEditor(page);
    const want = 'make this **<u><span style="color:#e5484d">bold</span></u>** <u>now</u>';
    const contents = (nodes) => nodes.flatMap((n) => [n.content, ...contents(n.children)]);
    await until(async () => contents(await tree(alice2, pageId)).includes(want), { what: `saved as ${want}` });
    const red = row(page, "make this").locator(".blockRendered strong u span[style*='color']");
    assertEq(await red.innerText(), "bold", "rendered bold, underlined and red");
    assertEq(await row(page, "make this").locator(".blockRendered u").last().innerText(), "now", "Ctrl+U underlined");
    assertNoProblems(page);
  });

  await step("notes: images centre with a grip each side; a click opens the editor on the clicked character", async () => {
    const up = await alice2.upload("/api/upload-image", PNG_1PX, "dot3.png", "image/png");
    await editRow(page, "second");
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.press("Enter");
    // Headings, a table and a list all render shorter than their source, so
    // the text below them sits lower in the editor than it did rendered.
    await page.keyboard.insertText(`![|200](${up.url})\n\n## Heading\n\n| col a | col b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |\n\n- item one\n- item two\n\nclick the **target** word`);
    await closeEditor(page);
    const frame = row(page, "target").locator(".mdImgFrame");
    await frame.waitFor();
    const [f, p] = [await frame.boundingBox(), await row(page, "target").locator(".blockRendered p").first().boundingBox()];
    assert(Math.abs((f.x + f.width / 2) - (p.x + p.width / 2)) < 2, `image centred (${f.x}+${f.width} in ${p.x}+${p.width})`);
    // The left grip dragged outward by 40px widens the centred image by 80.
    await frame.hover();
    const grip = await frame.locator(".mdResizeGrip.left").boundingBox();
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(grip.x + grip.width / 2 - 40, grip.y + grip.height / 2, { steps: 4 });
    await page.mouse.up();
    await until(async () => /!\[\|28\d\]/.test(JSON.stringify(await tree(alice2, pageId))), { what: "left-grip width ≈ 280 saved" });
    assertEq(await page.locator(".blockEditorCm").count(), 0, "resizing never opens the editor");

    // Click just inside the "g" of the bold word: the caret opens before it.
    const pt = await page.evaluate(() => {
      const strong = [...document.querySelectorAll(".blockRendered strong")].find((s) => s.textContent === "target");
      const r = document.createRange();
      r.setStart(strong.firstChild, 3);
      r.setEnd(strong.firstChild, 4);
      const b = r.getBoundingClientRect();
      return { x: b.left + 1, y: b.top + b.height / 2 };
    });
    await page.mouse.click(pt.x, pt.y);
    await page.waitForSelector(".blockEditorCm .cm-content", { timeout: 5000 });
    await page.keyboard.type("X");
    await closeEditor(page);
    await until(async () => JSON.stringify(await tree(alice2, pageId)).includes("**tarXget**"), { what: "typed at the clicked character" });
    assertNoProblems(page);
  });

  await step("notes: the gap line between two adjacent $$ formulas opens the editor on a new line between them", async () => {
    await editRow(page, "second");
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.press("Enter");
    await page.keyboard.insertText("$$x+1$$\n$$y+2$$");
    await closeEditor(page);
    await until(async () => JSON.stringify(await tree(alice2, pageId)).includes("$$x+1$$\\n$$y+2$$"), { what: "two formulas saved" });
    const mathRow = page.locator(".blockRow").filter({ has: page.locator(".katex-display") }).first();
    const gapY = await mathRow.evaluate((r) => {
      const [a, b] = [...r.querySelectorAll(".blockRendered > *")].map((el) => el.getBoundingClientRect());
      return (a.bottom + b.top) / 2;
    });
    const box = await mathRow.locator(".blockRendered").boundingBox();
    await page.mouse.move(box.x + box.width / 2, gapY);
    await mathRow.locator(".mdGapLine").waitFor({ timeout: 3000 });
    await page.mouse.click(box.x + box.width / 2, gapY);
    await page.waitForSelector(".blockEditorCm .cm-content", { timeout: 5000 });
    await page.keyboard.type("mid");
    await closeEditor(page);
    await until(async () => JSON.stringify(await tree(alice2, pageId)).includes("$$x+1$$\\nmid\\n$$y+2$$"), { what: "typed on the new line between the formulas" });
    assertNoProblems(page);
  });

  await step("notes: opening a block's editor keeps its height (paragraph, a word longer than the line, list, $$ math, code fence, callout, quote, table, headings, a rule)", async () => {
    const src = await alice2.api("/api/pages", { method: "POST", body: { title: "Heights" } });
    const blocks = {
      hpara: "A paragraph of prose long enough to wrap onto a second line in the notes panel, so a trailing margin under it would show as a jump.",
      // breaks at the row's edge rendered as it does in the editor, not running past it
      hword: `Then ${"asdf".repeat(40)} and more.`,
      hlist: "- [ ] one\n- [x] two\n- three",
      hmath: "Energy:\n$$\nE = \\sum_i n_i\n$$",
      hcode: "Code:\n```python\nprint(1)\n```",
      hcallout: "> [!tip] A callout\n> with a body line",
      hboxed: "Before the box:\n> [!warning]+ Careful\n> - a listed point",
      hquote: "Quoted:\n> a quoted line",
      htable: "Table:\n| a | b |\n| --- | --- |\n| 1 | 2 |",
      hhead: "Before:\n## A heading\nand a line under it",
      hsmall: "### A small heading",
      hrule: "Above\n***\nbelow",
    };
    await alice2.api(`/api/pages/${src.id}/ops`, { method: "POST", body: { client: "e2e", ops: Object.entries(blocks).map(([id, content], i) => (
      { op: "insert", id, parent: src.id, position: `a${"123456789abcde"[i]}`, content })) } });
    const p2 = await openPage(ctx, `${server.base}/?ws=${second.id}&page=${src.id}`);
    try {
      for (const id of Object.keys(blocks)) {
        const sel = `.blockRowWrap[data-block-id="${id}"] > .blockRow`;
        await p2.waitForSelector(`${sel} .blockRendered`);
        await p2.locator(sel).scrollIntoViewIfNeeded();
        const height = () => p2.locator(sel).evaluate((el) => el.getBoundingClientRect().height);
        const before = await height();
        // Click the first character, so the formula, the fence and the table
        // below it stay rendered widgets in the editor.
        const pt = await p2.locator(`${sel} .blockRendered`).evaluate((el) => {
          const n = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: (t) => (t.textContent.trim() ? 1 : 3) }).nextNode();
          const r = document.createRange(); r.setStart(n, 0); r.setEnd(n, 1);
          const b = r.getBoundingClientRect();
          return { x: b.left + 1, y: b.top + b.height / 2 };
        });
        await p2.mouse.click(pt.x, pt.y);
        await p2.waitForSelector(`${sel} .blockEditorCm .cm-content`, { timeout: 5000 });
        const during = await height();
        assert(Math.abs(during - before) <= 1, `${id}: ${before}px rendered, ${during}px while editing`);
        await closeEditor(p2);
      }
      assertNoProblems(p2);
    } finally {
      await p2.close();
    }
  });

  // Notes shaped like the tester's of #194: Gamma AI's prose with inline
  // math, and `$$` blocks with \tag and aligned whose editor lays out
  // taller than the rendered view above a formula further down.
  const DRIFT_NOTE = "**式（2.3.1）（修正）**（注意不考虑外力，$a=0$）\n\n$$\n\\begin{aligned}\n\\frac{\\mathrm{d}H}{\\mathrm{d}t}\n={}&-\\int\\boldsymbol{\\xi}\\cdot\\nabla_{\\boldsymbol{x}}(f\\ln f)\\,\\mathrm{d}\\boldsymbol{\\xi}\\,\\mathrm{d}\\boldsymbol{x}\\\\\n&+\\int\\Omega(f)(1+\\ln f)\\,\\mathrm{d}\\boldsymbol{\\xi}\\,\\mathrm{d}\\boldsymbol{x}.\n\\end{aligned}\n\\tag{2.3.1}\n$$\n\n原式第一项的 $\\nabla_{\\boldsymbol{x}}(\\ln f)$ 应修正为 $\\nabla_{\\boldsymbol{x}}(f\\ln f)$，依据链式法则：\n\n$$\n\\nabla_{\\boldsymbol{x}}(f\\ln f)=(1+\\ln f)\\nabla_{\\boldsymbol{x}}f.\n$$";
  const PROSE_NOTE = "定义：以$\\boldsymbol{x}$为中心的空间微元$\\mathrm{d}\\boldsymbol{x}$内，速度在$\\boldsymbol{\\xi}$附近的分子数。";

  await step("notes: opening a block's editor keeps the words on both sides of a wrap in place", async () => {
    // The height can stay the same even when a word drops onto the next line.
    // Leave just enough room for "edge" but not the space after it. Measure
    // in the browser's own font, without assuming a particular screen scale.
    const samples = [
      ["wrapPlain", "Check the last word at the edge again."],
      ["wrapMath", "Compare $n^2$ and $n^{-2}$ at the edge again."],
      ["wrapCode", "Try `a   b` at the edge again."],
      ["wrapSpaces", "Keep  both spaces near the edge again."],
      ["wrapHead", "Intro\n## A **bold heading** at the edge again"],
      ["wrapQuote", "Intro\n> Read the words at the edge again."],
      ["wrapBullet", "Intro\n- Check the outer edge again."],
      ["wrapNumber", "Intro\n1. Check the outer edge again."],
      ["wrapTask", "Intro\n- [ ] Check the outer edge again."],
    ];
    const pg = await seedNotes("Wrapping", [...samples, ["wrapLongNumber", "123456789. An item with a wide marker"]]);
    const context = await alice2.context(browser);
    try {
      const p = await openPage(context, `${server.base}/?ws=${second.id}&page=${pg.id}`);
      await p.locator(".blockRendered .katex").first().waitFor();
      await p.evaluate(() => document.fonts.ready);
      for (const [id] of samples) {
        const body = p.locator(`.blockRowWrap[data-block-id="${id}"] > .blockRow > .blockBody`);
        const positions = (size) => body.evaluate((el, size) => {
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          let text = walker.nextNode();
          while (text && !text.data.includes("edge again")) text = walker.nextNode();
          const rect = (word) => {
            const r = document.createRange(), i = text.data.indexOf(word);
            r.setStart(text, i); r.setEnd(text, i + word.length);
            return r.getBoundingClientRect();
          };
          if (size) el.style.maxWidth = `${rect("edge").right - el.getBoundingClientRect().left + 1}px`;
          const box = el.getBoundingClientRect();
          return ["edge", "again"].flatMap((word) => {
            const r = rect(word);
            return [r.left - box.left, r.top - box.top];
          });
        }, size);
        const before = await positions(true);
        // Click the prose, leaving heading and quote prefixes hidden.
        await body.click({ position: { x: 10, y: 10 } });
        await body.locator(".cm-content").waitFor();
        const editing = await positions(false);
        assert(before.every((v, i) => Math.abs(v - editing[i]) <= 1),
          `${id} word positions changed from ${JSON.stringify(before)} to ${JSON.stringify(editing)}`);
        await closeEditor(p);
      }
      const wide = p.locator('.blockRowWrap[data-block-id="wrapLongNumber"] .blockBody');
      await pressToEdit(wide);
      const left = await wide.locator(".cmListNum").evaluate((num) => {
        const r = document.createRange();
        r.selectNodeContents(num);
        return r.getBoundingClientRect().left - num.closest(".cm-line").getBoundingClientRect().left;
      });
      assert(left >= -1, `the editable number stays clear of the row controls (${left}px)`);
      await closeEditor(p);
      assertNoProblems(p);
    } finally { await context.close(); }
  });

  // A row's top in the box its list scrolls in, and that box's scrollTop.
  const headOf = (p, id) => p.evaluate((id) => {
    const row = document.querySelector(`.blockRowWrap[data-block-id="${id}"]`);
    let list = row.parentElement;
    while (list && !/auto|scroll/.test(getComputedStyle(list).overflowY)) list = list.parentElement;
    return { top: row.getBoundingClientRect().top - list.getBoundingClientRect().top, scroll: list.scrollTop };
  }, id);
  const putHeadAt = (p, id, at) => p.evaluate(([id, at]) => {
    const row = document.querySelector(`.blockRowWrap[data-block-id="${id}"]`);
    let list = row.parentElement;
    while (list && !/auto|scroll/.test(getComputedStyle(list).overflowY)) list = list.parentElement;
    list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top - at;
  }, [id, at]);
  // The middle of a note's last `$$` formula.
  const lastFormula = (p, id) => p.locator(`.blockRowWrap[data-block-id="${id}"] > .blockRow .blockRendered .katex-display`).last().evaluate((d) => {
    const r = d.getBoundingClientRect();
    return { x: r.left + Math.min(r.width / 2, 60), y: r.top + r.height / 2 };
  });

  await step("notes: a note opened by a press on its formula and closed again sits where it was (Esc, a blur); a click on the fold caret above it while open still folds; a right press above it closes it and moves nothing; a scroll while open is left alone", async () => {
    const pg = await seedNotes("Head stays", [
      ...[0, 1, 2, 3, 4, 5].map((i) => [`hf${i}`, FILLER(i)]),
      ["hP", "Section 2.3"], ["hA", DRIFT_NOTE, "hP"], ["hB", PROSE_NOTE, "hP"],
      ...Array.from({ length: 18 }, (_, i) => [`hf${i + 6}`, FILLER(i + 6)]),
    ]);
    const ctxH = await alice2.context(browser);
    const p2 = await openPage(ctxH, `${server.base}/?ws=${second.id}&page=${pg.id}`);
    try {
      await p2.waitForSelector('.blockRowWrap[data-block-id="hA"] .katex-display', { timeout: 15000 });
      await p2.evaluate(() => document.fonts.ready);
      const open = async () => {
        await p2.keyboard.press("Escape"); // no notes selected from the trial before
        await putHeadAt(p2, "hA", 120);
        await frames(p2);
        const before = await headOf(p2, "hA");
        const at = await lastFormula(p2, "hA");
        await p2.mouse.click(at.x, at.y);
        await p2.waitForSelector('.blockRowWrap[data-block-id="hA"] .blockEditorCm', { timeout: 5000 });
        await frames(p2);
        return { before, during: await headOf(p2, "hA"), at };
      };
      for (const [how, close] of [["Esc", () => p2.keyboard.press("Escape")], ["a blur", () => p2.evaluate(() => document.activeElement?.blur())]]) {
        const { before, during } = await open();
        assert(Math.abs(during.top - before.top) > 10, `the open moves the note's head (${before.top} → ${during.top}): this step checks its way back`);
        await close();
        await p2.waitForSelector(".blockEditorCm", { state: "detached", timeout: 5000 });
        await frames(p2);
        const after = await headOf(p2, "hA");
        assert(Math.abs(after.top - before.top) <= 1 && Math.abs(after.scroll - before.scroll) <= 1,
          `closed by ${how}, the head is back: ${before.top} → ${during.top} → ${after.top}`);
      }
      // A click on the fold caret of the row above, while the note is open:
      // the restore leaves the list alone under the press, and the click folds.
      await open();
      const caret = p2.locator('.blockRowWrap[data-block-id="hP"] > .blockRow > .collapseBtn');
      const c = await caret.boundingBox();
      await p2.mouse.move(c.x + c.width / 2, c.y + c.height / 2);
      await p2.mouse.down();
      await sleep(120);
      await p2.mouse.up();
      await until(async () => (await caret.getAttribute("aria-expanded")) === "false", { what: "the caret's click folded the row above" });
      await caret.click();
      await p2.waitForSelector('.blockRowWrap[data-block-id="hA"] .katex-display', { timeout: 5000 });
      // the unfold's motion over: the row stands still
      let last = null;
      await until(async () => {
        const now = JSON.stringify(await p2.locator('.blockRowWrap[data-block-id="hA"]').boundingBox());
        const still = now === last;
        last = now;
        await sleep(100);
        return still;
      }, { what: "the unfolded rows at rest" });
      // A right press on the row above, while the note is open, closes it
      // and leaves the list as it is: the row's menu opens on the row the
      // press found there.
      await open();
      const title = await p2.locator('.blockRowWrap[data-block-id="hP"] > .blockRow .blockRendered').boundingBox();
      const above = await headOf(p2, "hP");
      await p2.mouse.move(title.x + 10, title.y + title.height / 2);
      await p2.mouse.down({ button: "right" });
      await p2.waitForSelector(".blockEditorCm", { state: "detached", timeout: 5000 });
      await frames(p2);
      assert(Math.abs((await headOf(p2, "hP")).top - above.top) <= 1, "a right press that closes the note leaves the row it pressed where it was");
      await p2.mouse.up({ button: "right" });
      await sleep(200);
      assert(Math.abs((await headOf(p2, "hP")).top - above.top) <= 1, "and so does its release");
      await p2.keyboard.press("Escape");
      // A scroll while open: the close leaves the list where the reader took it.
      const { before, at } = await open();
      await p2.mouse.move(at.x, at.y);
      await p2.mouse.wheel(0, 120);
      await until(async () => (await headOf(p2, "hA")).scroll > before.scroll + 60, { what: "the wheel scrolled the list" });
      await sleep(200);
      const scrolled = await headOf(p2, "hA");
      await p2.keyboard.press("Escape");
      await p2.waitForSelector(".blockEditorCm", { state: "detached", timeout: 5000 });
      await frames(p2);
      assert(Math.abs((await headOf(p2, "hA")).scroll - scrolled.scroll) <= 1, "a list scrolled while the editor was open is left where it is");
      assertNoProblems(p2);
    } finally {
      await ctxH.close();
    }
  });

  await step("notes: a press on a wide formula's scrollbar scrolls it and opens nothing", async () => {
    const wide = Array.from({ length: 60 }, (_, i) => `\\frac{x_{${i}}}{1+x_{${i}}^2}`).join("+");
    const pg = await seedNotes("Wide formula", [["wF", `A wide one:\n$$\n${wide}\n$$`]]);
    // headless Chromium hides scrollbars unless asked to draw them
    const shown = await launchBrowser({ scrollbars: true });
    const ctxW = await alice2.context(shown);
    const p2 = await openPage(ctxW, `${server.base}/?ws=${second.id}&page=${pg.id}`);
    try {
      const display = p2.locator('.blockRowWrap[data-block-id="wF"] .katex-display');
      await display.waitFor({ timeout: 15000 });
      const bar = await display.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left + 40, y: r.top + el.clientTop + el.clientHeight + (el.offsetHeight - el.clientHeight) / 2, bar: el.offsetHeight - el.clientHeight, wide: el.scrollWidth > el.clientWidth };
      });
      assert(bar.wide && bar.bar > 0, `the formula scrolls sideways with a scrollbar (${JSON.stringify(bar)})`);
      await p2.mouse.click(bar.x, bar.y);
      await sleep(300);
      assertEq(await p2.locator(".blockEditorCm").count(), 0, "a press on the scrollbar opens no editor");
      await p2.mouse.move(bar.x, bar.y);
      await p2.mouse.down();
      await p2.mouse.move(bar.x + 120, bar.y, { steps: 6 });
      await p2.mouse.up();
      assert(await display.evaluate((el) => el.scrollLeft > 0), "a drag on it scrolls the formula");
      assertEq(await p2.locator(".blockEditorCm").count(), 0, "and still no editor");
      assertNoProblems(p2);
    } finally {
      await shown.close();
    }
  });

  // A display formula away from the view is skipped by the browser
  // (app.css .mathLazy, shared/lib/mathRender.js displayHeight).
  await step("notes: a display formula far below the view is skipped, copies as its source before it was ever drawn, and draws at the height it stood at", async () => {
    const source = "Far below:\n\n$$\n\\frac{a}{b} + \\sqrt{c} = \\sum_{i=1}^{n} x_i\n$$\n\nafter it";
    const pg = await seedNotes("Far formula", [
      ...Array.from({ length: 30 }, (_, i) => [`ff${i}`, [FILLER(i), FILLER(i), FILLER(i)].join("\n\n")]),
      ["fF", source],
    ]);
    const ctxF = await alice2.context(browser);
    const p2 = await openPage(ctxF, `${server.base}/?ws=${second.id}&page=${pg.id}`);
    try {
      const far = p2.locator('.blockRowWrap[data-block-id="fF"] .katex-display');
      await far.waitFor({ state: "attached", timeout: 15000 });
      await frames(p2);
      const away = await far.evaluate((d) => ({ lazy: d.classList.contains("mathLazy"), drawn: d.firstElementChild.checkVisibility({ contentVisibilityAuto: true }), height: d.getBoundingClientRect().height }));
      assert(away.lazy && !away.drawn, `far below the view the formula is skipped: ${JSON.stringify(away)}`);
      const copied = await p2.locator('.blockRowWrap[data-block-id="fF"] > .blockRow .blockRendered').evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
        const clipboardData = new DataTransfer();
        el.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData }));
        getSelection().removeAllRanges();
        return clipboardData.getData("text/plain");
      });
      assert(copied.includes("\\frac{a}{b} + \\sqrt{c} = \\sum_{i=1}^{n} x_i"), `the never-drawn formula copies as its source: ${JSON.stringify(copied)}`);
      await putHeadAt(p2, "fF", 100);
      await frames(p2);
      const near = await far.evaluate((d) => ({ drawn: d.firstElementChild.checkVisibility({ contentVisibilityAuto: true }), height: d.getBoundingClientRect().height }));
      assert(near.drawn, "in view, the formula is drawn");
      assert(Math.abs(near.height - away.height) <= 2, `it draws at the height it stood at while skipped (${away.height} → ${near.height})`);
      assertNoProblems(p2);
    } finally {
      await ctxF.close();
    }
  });

  // A note row clips what reaches far past it, and a rendered note is a
  // stacking context of its own (app.css, the hit-test containment), except
  // a note showing what hangs over the notes below it.
  await step("notes: an open table cell typed past its note's end is drawn whole over the note below", async () => {
    const pg = await seedNotes("Cell over the next", [
      ["tT", "| a | b | c |\n|---|---|---|\n| 1 | 2 | 3 |"],
      ["tN", "The note below the table, whose words lie where the cell's field grows."],
    ]);
    const ctxT = await alice2.context(browser);
    const p2 = await openPage(ctxT, `${server.base}/?ws=${second.id}&page=${pg.id}`);
    try {
      await p2.locator('.blockRowWrap[data-block-id="tT"] td').last().click();
      await cellField(p2).waitFor();
      await p2.keyboard.type(Array.from({ length: 60 }, (_, i) => `word${i}`).join(" "));
      const reach = await p2.evaluate(() => {
        const field = document.querySelector(".mdTableCellInput").getBoundingClientRect();
        const row = document.querySelector('.blockRowWrap[data-block-id="tT"] > .blockRow').getBoundingClientRect();
        const x = field.left + field.width / 2, y = field.bottom - 6;
        return { past: field.bottom - row.bottom, hit: !!document.elementFromPoint(x, y)?.closest(".mdTableCellInput") };
      });
      assert(reach.past > 40, `the field grew well past its note (${reach.past} px)`);
      assert(reach.hit, "the field's last line is drawn over the note below, not under it or cut off");
      await p2.keyboard.press("Escape");
      await p2.locator(".mdTableCellInput").waitFor({ state: "detached" });
      assertNoProblems(p2);
    } finally {
      await ctxT.close();
    }
  });

  await step("notes: Open a note with Double-click — a click selects, a click on a formula then a copy gives its $…$, a drag over formulas copies them whole, Ctrl+A takes the clicked note, gap lines also require a double-click, a double-click opens at the double-clicked character, below an open $$ editor too", async () => {
    const { value: profile } = await alice.api("/api/prefs/profile");
    await alice.api("/api/prefs/profile", { method: "PUT", body: { value: { ...(profile || {}), doubleClickEdits: true } } });
    const ctxD = await alice2.context(browser);
    try {
      await ctxD.addInitScript(() => { try { localStorage.setItem("gamma-double-click-edits", "1"); } catch {} });
      const pg = await seedNotes("Double-click", [
        ["dA", PROSE_NOTE], ["dB", DRIFT_NOTE], ["dC", "依据链式法则 the note below the formulas."],
        ["dG", "Para one.\n\nPara two."], ["dH", "Text above a rule\n\n---\n\nText below the rule"],
        ["dI", "$$x+1$$\n$$y+2$$"],
      ]);
      const p2 = await openPage(ctxD, `${server.base}/?ws=${second.id}&page=${pg.id}`);
      await p2.waitForSelector('.blockRowWrap[data-block-id="dB"] .katex-display', { timeout: 15000 });
      await p2.evaluate(() => document.fonts.ready);
      const rendered = (id) => p2.locator(`.blockRowWrap[data-block-id="${id}"] > .blockRow .blockRendered`);
      // a character's middle in a note's rendered text
      const charAt = (id, ch) => rendered(id).evaluate((el, ch) => {
        const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
          const i = n.data.indexOf(ch);
          if (i < 0 || n.parentElement.closest(".katex")) continue;
          const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 1);
          const b = r.getBoundingClientRect();
          // `q` a quarter in: a press there maps to the place before it
          return { x: b.left + b.width / 2, q: b.left + b.width / 4, y: b.top + b.height / 2, left: b.left + 1, right: b.right - 1 };
        }
        return null;
      }, ch);
      const copy = () => p2.evaluate(() => {
        const start = getSelection().getRangeAt(0).startContainer;
        const dt = new DataTransfer();
        (start.nodeType === 3 ? start.parentElement : start)
          .dispatchEvent(new ClipboardEvent("copy", { clipboardData: dt, bubbles: true, cancelable: true }));
        return dt.getData("text/plain");
      });
      const editorCaret = () => p2.evaluate(() => {
        const view = document.querySelector(".blockEditorCm .cm-content")?.cmTile?.root?.view;
        const row = document.querySelector(".blockEditorCm")?.closest(".blockRowWrap")?.dataset.blockId;
        return view ? { row, head: view.state.selection.main.head } : null;
      });
      // A click selects nothing and opens nothing.
      let pt = await charAt("dA", "中");
      await p2.mouse.click(pt.x, pt.y);
      await sleep(300);
      assertEq(await p2.locator(".blockEditorCm").count(), 0, "a click opens no editor");
      // A click on a formula selects it whole: a copy takes its source.
      const dx = rendered("dA").locator(".katex").nth(1);
      const fb = await dx.boundingBox();
      await p2.mouse.click(fb.x + fb.width / 2, fb.y + fb.height / 2);
      assertEq(await copy(), "$\\mathrm{d}\\boldsymbol{x}$", "a click on a formula, then a copy");
      // A drag from prose across formulas selects the rendered text and
      // copies the formulas whole.
      const from = await charAt("dA", "以"), to = await charAt("dA", "内");
      await p2.mouse.move(from.left, from.y);
      await p2.mouse.down();
      await p2.mouse.move(to.right, to.y, { steps: 10 });
      await p2.mouse.up();
      assertEq(await p2.locator(".blockEditorCm").count(), 0, "a drag opens no editor");
      assertEq(await copy(), "以$\\boldsymbol{x}$为中心的空间微元$\\mathrm{d}\\boldsymbol{x}$内", "the drag's copy");
      // Ctrl+A after a click selects that note's text alone.
      pt = await charAt("dA", "速");
      await p2.mouse.click(pt.x, pt.y);
      await p2.keyboard.press("ControlOrMeta+a");
      assertEq(await copy(), PROSE_NOTE, "Ctrl+A after a click copies that note");
      // Split the double-click to check the first press while the note is
      // still rendered. The hover line can disappear before the second press.
      const doubleClickGap = async (id) => {
        const note = rendered(id);
        await note.scrollIntoViewIfNeeded();
        const { x, y } = await note.evaluate((el) => {
          const [a, b] = [...el.children].map((child) => child.getBoundingClientRect());
          return { x: a.left + a.width / 2, y: (a.bottom + b.top) / 2 };
        });
        await p2.mouse.move(x, y);
        await note.locator(".mdGapLine").waitFor({ timeout: 3000 });
        await p2.mouse.click(x, y);
        await frames(p2);
        assertEq(await p2.locator(".blockEditorCm").count(), 0, "a single click on the gap in " + id + " opens nothing");
        await p2.mouse.down({ clickCount: 2 });
        await p2.mouse.up({ clickCount: 2 });
        await p2.waitForSelector(".blockEditorCm .cm-content", { timeout: 5000 });
        assertEq((await editorCaret()).row, id, "the second press opens the note with the gap");
      };
      await doubleClickGap("dG");
      assertEq((await editorCaret()).head, "Para one.\n".length, "the caret lands on the existing blank line");
      await closeEditor(p2);
      await doubleClickGap("dH"); // the rule below has no text to map to
      await closeEditor(p2);
      await doubleClickGap("dI");
      assertEq((await editorCaret()).head, "$$x+1$$\n".length, "the caret lands between the formulas");
      assertEq(await p2.locator(".blockEditorCm .cm-content").evaluate((el) => el.cmTile.root.view.state.doc.toString()),
        "$$x+1$$\n\n$$y+2$$", "the second press inserts exactly one blank line");
      await closeEditor(p2);
      // A double-click opens the editor at the double-clicked character.
      pt = await charAt("dA", "空");
      await p2.mouse.dblclick(pt.q, pt.y);
      await p2.waitForSelector(".blockEditorCm .cm-content", { timeout: 5000 });
      assertEq(JSON.stringify(await editorCaret()), JSON.stringify({ row: "dA", head: PROSE_NOTE.indexOf("空") }), "the caret on the double-clicked character");
      await closeEditor(p2);
      // Below an open $$ editor, whose source is taller than its formula:
      // the first press closes it and moves the note below, the second
      // still opens the note the first one pressed, on its character, and
      // nothing that has moved under the pointer meanwhile sees the second
      // press, its click or the dblclick.
      const f = await lastFormula(p2, "dB");
      await p2.mouse.dblclick(f.x, f.y);
      await p2.waitForSelector('.blockRowWrap[data-block-id="dB"] .blockEditorCm', { timeout: 5000 });
      await sleep(200); // the formula's source shows on the release
      await p2.evaluate(() => {
        window.__reached = [];
        for (const type of ["mousedown", "click", "dblclick"]) {
          document.addEventListener(type, (e) => { if (e.detail >= 2) window.__reached.push(type); }, true);
        }
      });
      pt = await charAt("dC", "链");
      await p2.mouse.move(pt.q, pt.y);
      await p2.mouse.down({ clickCount: 1 });
      await p2.mouse.up({ clickCount: 1 });
      await sleep(150);
      await p2.mouse.down({ clickCount: 2 });
      await p2.mouse.up({ clickCount: 2 });
      await until(async () => (await editorCaret())?.row === "dC", { what: "the note double-clicked below an open editor opened" });
      assertEq((await editorCaret()).head, "依据链式法则 the note below the formulas.".indexOf("链"), "on the double-clicked character");
      assertEq(JSON.stringify(await p2.evaluate(() => window.__reached)), "[]", "the second press and its clicks reach nothing under the pointer");
      await closeEditor(p2);
      assertNoProblems(p2);
    } finally {
      await ctxD.close();
      await alice.api("/api/prefs/profile", { method: "PUT", body: { value: profile || {} } });
    }
  });

  await step("notes: a plain row draws neither dot nor label; a placed row keeps p.N and a mark while edited; an empty row is blank until hovered or focused, and on a view-only page for good, and never copied; the + and the ⋮⋮ sit side by side on a row's first line", async () => {
    const src = await alice2.api("/api/pages", { method: "POST", body: { title: "Rows" } });
    const place = { pageNumber: 3, width: 600, height: 800, boundingRect: { x1: 10, y1: 10, x2: 90, y2: 30 }, rects: [{ x1: 10, y1: 10, x2: 90, y2: 30 }] };
    const blocks = [
      { id: "rplain", content: "A paragraph" },
      { id: "rempty", content: "" },
      { id: "rnext", content: "One line" },
      { id: "rlast", content: "Another line" },
      { id: "rhead", content: "# A heading" },
      { id: "rhigh", content: "On a passage", props: { pdf_position: place, quote: "a quoted passage" } },
      { id: "rbox", content: "", props: { text_box: { x: 40, y: 40 }, pdf_page: 2 } },
    ];
    await alice2.api(`/api/pages/${src.id}/ops`, { method: "POST", body: { client: "e2e", ops: blocks.map(({ id, content, props }, i) => (
      { op: "insert", id, parent: src.id, position: `a${i}`, content, props })).concat(
      { op: "insert", id: "rdeep", parent: "rlast", position: "a0", content: "Under a line" }) } });
    const shown = (p, id, what) => p.locator(`.blockRowWrap[data-block-id="${id}"] > .blockRow ${what}`);
    const wordShown = (p, id) => shown(p, id, ".blockPlaceholder").evaluate((el) => getComputedStyle(el).visibility === "visible");
    const p2 = await openPage(ctx, `${server.base}/?ws=${second.id}&page=${src.id}`);
    try {
      await p2.waitForSelector('.blockRowWrap[data-block-id="rhigh"] .blockRendered');
      assertEq(await p2.locator(".blockRow .noteBulletDot").count(), 0, "no dot on a row at rest");
      assertEq(await shown(p2, "rplain", ".blockMeta").count(), 0, "no label on a plain row");
      assertEq(await shown(p2, "rplain", ".dotSlot").count(), 1, "the slot keeps the left edge");
      assertEq(await shown(p2, "rhigh", ".blockMeta").innerText(), "p.3", "a placed row names its page");
      assertEq(await shown(p2, "rhigh", ".highlightDot").count(), 1, "a highlight keeps its dot");

      // The row's editor stands in for a highlight's dot; it keeps a quiet one.
      await shown(p2, "rhigh", ".blockRendered").click();
      await p2.waitForSelector(".blockEditorCm .cm-content", { timeout: 5000 });
      assertEq(await shown(p2, "rhigh", ".noteBulletDot").count(), 1, "a highlight keeps a mark while edited");
      await closeEditor(p2);

      // An empty note's word comes with the row, in the row's own height.
      await p2.mouse.move(0, 0);
      await until(async () => !(await wordShown(p2, "rempty")), { what: "an empty row blank at rest" });
      assert(await wordShown(p2, "rbox"), "any other empty row keeps its word");
      const height = () => shown(p2, "rempty", ".blockRendered").evaluate((el) => el.getBoundingClientRect().height);
      const line = await shown(p2, "rnext", ".blockRendered").evaluate((el) => el.getBoundingClientRect().height);
      assert(Math.abs((await height()) - line) <= 1, `an empty row keeps a line's height: ${await height()}px, a line ${line}px`);
      await p2.locator('.blockRowWrap[data-block-id="rempty"] > .blockRow').hover();
      await until(() => wordShown(p2, "rempty"), { what: "the word on hover" });
      await shown(p2, "rempty", ".blockRendered").click();
      await p2.waitForSelector(".blockEditorCm .cm-content", { timeout: 5000 });
      await closeEditor(p2);
      await p2.mouse.move(0, 0);
      assertEq(await p2.locator('.blockRowWrap[data-block-id="rempty"] > .blockRow.focused').count(), 1, "the row keeps the focus");
      assert(await wordShown(p2, "rempty"), "the word on the focused row");

      // On a row's first line, level with its text: the "+", then the ⋮⋮, then
      // the row. They stay in the row's height, so over neither the next row
      // nor their own text. A press reaches all of the "+", clear of the
      // sash's margin at the pane's edge. The guide of the notes they are
      // among hangs from the middle of its note's fold caret, and they cover
      // it where it runs under them.
      const handlesOf = (id) => p2.evaluate((id) => {
        const wrap = document.querySelector(`.sortableBlockWrap[data-block-id="${id}"]`);
        const box = (selector) => { const r = wrap.querySelector(selector).getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; };
        const add = wrap.querySelector(".addHandle");
        const hit = box(".addHandle");
        const reached = [hit.left + 2, hit.right - 2].every((x) => document.elementFromPoint(x, (hit.top + hit.bottom) / 2)?.closest(".addHandle") === add);
        return { add: hit, drag: box(".dragHandle"), row: box(".blockRow"), text: box(".blockRendered > :first-child"), reached,
          scroller: wrap.scrollHeight > wrap.clientHeight || wrap.scrollWidth > wrap.clientWidth,
          pane: document.querySelector(".sidebar").getBoundingClientRect().left,
          ground: getComputedStyle(wrap.querySelector(".rowHandles")).backgroundColor, ...guideOf(wrap.closest(".blockChildren")) };
        function guideOf(kids) {
          if (!kids) return {};
          const caret = kids.closest(".blockFold").previousElementSibling.querySelector(".collapseBtn").getBoundingClientRect();
          return { guide: kids.getBoundingClientRect().left + parseFloat(getComputedStyle(kids).backgroundPositionX) + 0.5, caret: (caret.left + caret.right) / 2 };
        }
      }, id);
      for (const id of ["rnext", "rhead", "rdeep"]) {
        await p2.locator(`.blockRowWrap[data-block-id="${id}"] > .blockRow`).hover();
        const at = await handlesOf(id);
        assert(at.add.right <= at.drag.left + 0.5 && at.drag.right <= at.row.left + 0.5, `${id}: the +, the ⋮⋮, the row: ${JSON.stringify(at)}`);
        assert(Math.abs(at.add.top - at.drag.top) < 0.5 && at.add.bottom <= at.row.bottom, `${id}: one line, in the row: ${JSON.stringify(at)}`);
        assert(Math.abs((at.drag.top + at.drag.bottom) / 2 - (at.text.top + at.text.bottom) / 2) <= 1.5, `${id}: level with the text: ${JSON.stringify(at)}`);
        assert(!at.scroller, `${id}: the row has nothing to scroll`);
        assert(at.reached, `${id}: a press reaches the + from edge to edge: ${JSON.stringify(at)}`);
        assert(at.add.left >= at.pane + 6, `${id}: clear of the sash's margin: ${JSON.stringify(at)}`);
        if (id === "rdeep") {
          assert(Math.abs(at.guide - at.caret) <= 1, `${id}: the guide under its note's caret: ${JSON.stringify(at)}`);
          assert(!/^rgba\(.*, 0\)$|^transparent$/.test(at.ground), `${id}: the handles cover the guide: ${at.ground}`);
        }
      }
      // Both handles are icons, 18 px in any font: two ⋮ glyphs were 34 px
      // wide on Linux, and the ⋮⋮ grew and pushed the + out of the pane.
      const before = await handlesOf("rnext");
      const wide = await p2.addStyleTag({ content: ".rowHandles { font: 600 40px monospace; letter-spacing: 12px; }" });
      const after = await handlesOf("rnext");
      await wide.evaluate((el) => el.remove());
      assert(Math.abs(after.drag.right - after.drag.left - 18) < 0.5 && Math.abs(after.add.left - before.add.left) < 0.5,
        `the handles keep their width in any font: ${JSON.stringify({ before, after })}`);
      const order = async () => (await alice2.api(`/api/blocks/${src.id}/subtree`)).block.children.map((b) => b.id);
      const wrap = p2.locator('.sortableBlockWrap[data-block-id="rnext"]');
      const add = wrap.locator(".addHandle");
      // The icons can be hidden at rest, but the + must still take focus
      // away from the pointer and reveal both handles on its row.
      await p2.mouse.move(0, 0);
      const icons = wrap.locator(":scope > .rowHandles > :is(.addHandle, .dragHandle) > svg");
      const iconsShown = (shown) => icons.evaluateAll((els, visible) => els.length === 2 &&
        els.every((el) => el.checkVisibility({ opacityProperty: true }) === visible), shown);
      await until(() => iconsShown(false), { what: "both handles hidden away from the pointer" });
      await add.focus();
      assert(await add.evaluate((el) => el === document.activeElement), "the + takes keyboard focus");
      await until(() => iconsShown(true), { what: "focusing the + shows both icons" });
      for (const [modifiers, past, what] of [[[], 1, "below"], [["Alt"], -1, "above"]]) {
        await p2.locator('.blockRowWrap[data-block-id="rnext"] > .blockRow').hover();
        await add.click({ modifiers });
        await until(async () => (await order()).length === blocks.length + 1, { what: `the + adds a block ${what}` });
        const ids = await order();
        assert(!blocks.some((b) => b.id === ids[ids.indexOf("rnext") + past]), `it lands ${what} the row: ${ids}`);
        await p2.waitForSelector(".blockEditorCm .cm-content", { timeout: 5000 });
        await p2.keyboard.press("Backspace");
        await until(async () => (await order()).length === blocks.length, { what: "that block gone again" });
      }
      assertNoProblems(p2);
    } finally {
      await p2.close();
    }
    await alice2.api(`/api/share/${src.id}`, { method: "POST" });
    await alice2.api(`/api/share-settings/${src.id}`, { method: "PUT", body: { audience: "anyone", role: "view" } });
    const { token } = await alice2.api(`/api/share-settings/${src.id}`);
    const shareCtx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const viewer = await openPage(shareCtx, `${server.base}/?share=${token}`);
    await viewer.waitForSelector('.blockRowWrap[data-block-id="rempty"] .blockRendered', { timeout: 15000 });
    await viewer.locator('.blockRowWrap[data-block-id="rempty"] > .blockRow').hover();
    assert(!(await wordShown(viewer, "rempty")), "a viewer never sees the word");
    assertEq(await viewer.locator(".rowHandles").count(), 0, "a viewer has no handles");
    // Copying across the gap leaves out the word that was never on screen.
    const copied = await shown(viewer, "rplain", ".blockRendered").evaluate((el) => {
      const last = document.querySelector('.blockRowWrap[data-block-id="rnext"] > .blockRow .blockRendered');
      const range = document.createRange();
      range.selectNodeContents(el);
      range.setEnd(last, last.childNodes.length);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      // Firefox gives the event its own DataTransfer. Read what the handler wrote there.
      const copy = new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: new DataTransfer() });
      el.dispatchEvent(copy);
      selection.removeAllRanges();
      return { plain: copy.clipboardData.getData("text/plain"), html: copy.clipboardData.getData("text/html") };
    });
    assertEq(copied.plain, "A paragraph\n\nOne line", "a gap copies as nothing");
    assert(copied.html.includes("One line") && !copied.html.includes("(empty)"), `the rich copy leaves the word out too: ${copied.html}`);
    assertNoProblems(viewer);
    await shareCtx.close();
  });

  // A new page of [id, content, children?, props?] rows, open in its own tab,
  // with what the keys below need on it.
  const keysPage = async (title, rows) => {
    const made = await alice2.api("/api/pages", { method: "POST", body: { title } });
    const ops = [];
    const add = (list, parent) => list.forEach(([id, content, kids = [], props = {}], i) => {
      ops.push({ op: "insert", id, parent, position: `a${i.toString(20).toUpperCase()}`, content, props });
      add(kids, id);
    });
    add(rows, made.id);
    await alice2.api(`/api/pages/${made.id}/ops`, { method: "POST", body: { client: "e2e", ops } });
    const p = await openPage(ctx, `${server.base}/?ws=${second.id}&page=${made.id}`);
    await p.waitForSelector(".blockRow .blockRendered", { timeout: 15000 });
    // The tree as nested [content, ...children], the server's.
    const shape = async () => (await tree(alice2, made.id)).map(function line(b) { return [b.content, ...b.children.map(line)]; });
    const held = async (want, what) => {
      let got;
      try {
        return await until(async () => same((got = await shape()), want), { what: what || `tree ${JSON.stringify(want)}` });
      } catch (e) {
        throw new Error(`${e.message}; the server's tree: ${JSON.stringify(got)}`);
      }
    };
    const edit = async (id) => {
      await pressToEdit(p.locator(`.blockRowWrap[data-block-id="${id}"] > .blockRow .blockBody`));
      await p.waitForFunction((id) => document.activeElement?.closest(".blockRowWrap")?.dataset.blockId === id, id, { timeout: 5000 });
      await p.keyboard.press("ControlOrMeta+End");
    };
    const left = async (n) => { for (let i = 0; i < n; i++) await p.keyboard.press("ArrowLeft"); };
    const editing = () => p.evaluate(() => document.activeElement?.closest(".blockRowWrap")?.dataset.blockId || null);
    // The new-block key, with the caret across in the block it made.
    const newBlock = async () => {
      const was = await editing();
      await p.keyboard.press("Enter");
      await p.waitForFunction((was) => {
        const id = document.activeElement?.closest(".blockRowWrap")?.dataset.blockId;
        return !!id && id !== was;
      }, was, { timeout: 5000 });
    };
    return { id: made.id, p, held, edit, left, editing, newBlock };
  };

  await step("notes: the new-block key splits at the caret, one undo step with the caret back; before the text it makes a block above and stays; open children take the new block first, folded ones keep theirs", async () => {
    const { p, held, edit, left, editing, newBlock } = await keysPage("Split", [
      ["ks1", "abcd"], ["ks2", "parent", [["ks3", "kid"]]], ["ks4", "folded", [["ks5", "hidden"]], { collapsed: true }],
    ]);
    const others = [["parent", ["kid"]], ["folded", ["hidden"]]];
    try {
      await edit("ks1");
      // The caret moves after the last commit: undo must still find it.
      await left(2);
      await newBlock();
      await p.keyboard.type("X");
      await held([["ab"], ["Xcd"], ...others], "split at the caret, the caret at the new block's start");
      await p.keyboard.press("ControlOrMeta+z");
      await held([["ab"], ["cd"], ...others], "undo takes the typing back");
      await p.keyboard.press("ControlOrMeta+z");
      await held([["abcd"], ...others], "one more takes the split back, whole");
      await until(async () => (await editing()) === "ks1", { what: "the first block's editor back" });
      await p.keyboard.type("Y");
      await held([["abYcd"], ...others], "the caret back where the split was");

      // At the start of the text: the new block is above and the caret stays.
      await p.keyboard.press("ControlOrMeta+Home");
      await p.keyboard.press("Enter");
      await p.keyboard.type("Z");
      await held([[""], ["ZabYcd"], ...others], "a block above, no focus change");
      await p.keyboard.press("ControlOrMeta+z");
      await p.keyboard.press("ControlOrMeta+z");
      await held([["abYcd"], ...others], "that is one step too");

      await edit("ks2");
      await newBlock();
      await p.keyboard.type("first");
      await held([["abYcd"], ["parent", ["first"], ["kid"]], ["folded", ["hidden"]]], "first under open children");
      await edit("ks4");
      await newBlock();
      await p.keyboard.type("past");
      await held([["abYcd"], ["parent", ["first"], ["kid"]], ["folded", ["hidden"]], ["past"]], "after the subtree of a folded block");
      assertNoProblems(p);
    } finally {
      await p.close();
    }
  });

  await step("notes: the new-block key goes on with a list, a count and an open box, the text after the caret taking the marker; an empty item ends the list, alone in place, at the end of several lines in a new block", async () => {
    const { p, held, edit, left, editing, newBlock } = await keysPage("Lists", [
      ["kl1", "- ab"], ["kl2", "3. three"], ["kl3", "- [x] done"], ["kl4", "- cd"], ["kl5", "- a\n- b"], ["kl6", "- a\n- b"],
    ]);
    const later = [["3. three"], ["- [x] done"], ["- cd"], ["- a\n- b"], ["- a\n- b"]];
    try {
      await edit("kl1");
      await newBlock();
      await p.keyboard.type("next");
      await held([["- ab"], ["- next"], ...later], "the next item");
      // An empty item that is the whole block ends: no block, the caret stays.
      await newBlock();
      await held([["- ab"], ["- next"], ["- "], ...later], "another item");
      const item = await editing();
      await p.keyboard.press("Enter");
      await held([["- ab"], ["- next"], [""], ...later], "the empty item ends the list");
      assertEq(await editing(), item, "no block made, the caret stays");
      await p.keyboard.type("para");
      await held([["- ab"], ["- next"], ["para"], ...later], "back to a paragraph");

      await edit("kl2");
      await newBlock();
      await p.keyboard.type("four");
      await held([["- ab"], ["- next"], ["para"], ["3. three"], ["4. four"], ["- [x] done"], ["- cd"], ["- a\n- b"], ["- a\n- b"]], "the count goes on");
      await edit("kl3");
      await newBlock();
      await p.keyboard.type("open");
      await held([["- ab"], ["- next"], ["para"], ["3. three"], ["4. four"], ["- [x] done"], ["- [ ] open"], ["- cd"], ["- a\n- b"], ["- a\n- b"]], "a new to-do starts unchecked");
      await edit("kl4");
      await left(1);
      await newBlock();
      await held([["- ab"], ["- next"], ["para"], ["3. three"], ["4. four"], ["- [x] done"], ["- [ ] open"], ["- c"], ["- d"], ["- a\n- b"], ["- a\n- b"]], "the text after the caret takes the marker");

      // The last empty item of several lines goes, and a paragraph follows.
      await edit("kl5");
      await p.keyboard.press("Shift+Enter");
      await newBlock();
      await p.keyboard.type("after");
      await held([["- ab"], ["- next"], ["para"], ["3. three"], ["4. four"], ["- [x] done"], ["- [ ] open"], ["- c"], ["- d"], ["- a\n- b"], ["after"], ["- a\n- b"]], "the list ends in a new paragraph");
      await p.keyboard.press("ControlOrMeta+z");
      await p.keyboard.press("ControlOrMeta+z");
      await held([["- ab"], ["- next"], ["para"], ["3. three"], ["4. four"], ["- [x] done"], ["- [ ] open"], ["- c"], ["- d"], ["- a\n- b\n- "], ["- a\n- b"]], "one undo step brings the empty item back");

      // Between two lines: each item keeps its own marker.
      await edit("kl6");
      await p.keyboard.press("ArrowUp");
      await p.keyboard.press("End");
      await newBlock();
      await held([["- ab"], ["- next"], ["para"], ["3. three"], ["4. four"], ["- [x] done"], ["- [ ] open"], ["- c"], ["- d"], ["- a\n- b\n- "], ["- a"], ["- b"]], "the lines after the caret go along");
      assertNoProblems(p);
    } finally {
      await p.close();
    }
  });

  await step("notes: Backspace right after a list marker takes it in one press, on any line; a heading loses one character; an empty note goes, its children staying", async () => {
    const { p, held, edit, left, editing } = await keysPage("Markers", [
      ["kb1", "- item"], ["kb2", "1. num"], ["kb3", "- [ ] task"], ["kb4", "plain\n- inner"], ["kb5", "# head"], ["kb6", "> - quoted"],
      ["kb7", "", [["kb8", "kid"]]], ["kb9", "after"],
    ]);
    try {
      await edit("kb1");
      await left(4);
      await p.keyboard.press("Backspace");
      await held([["item"], ["1. num"], ["- [ ] task"], ["plain\n- inner"], ["# head"], ["> - quoted"], ["", ["kid"]], ["after"]], "a bullet's marker");
      await edit("kb2");
      await left(3);
      await p.keyboard.press("Backspace");
      await edit("kb3");
      await left(4);
      await p.keyboard.press("Backspace");
      await edit("kb4");
      await left(5);
      await p.keyboard.press("Backspace");
      await edit("kb5");
      await left(4);
      await p.keyboard.press("Backspace");
      await edit("kb6");
      await left(6);
      await p.keyboard.press("Backspace");
      await held([["item"], ["num"], ["task"], ["plain\ninner"], ["#head"], ["> quoted"], ["", ["kid"]], ["after"]], "each marker in one press, the heading's character, the quote's marks kept");

      await edit("kb7");
      await p.keyboard.press("Backspace");
      await held([["item"], ["num"], ["task"], ["plain\ninner"], ["#head"], ["> quoted"], ["kid"], ["after"]], "the empty parent goes, its child takes its place");
      assertEq(await editing(), "kb6", "the caret goes to the block shown above");
      assertNoProblems(p);
    } finally {
      await p.close();
    }
  });

  await step("notes: Backspace at a note's start merges it into the block above, marker gone, children in order, one undo step; an empty block above goes instead; a thread, code or a fold above refuses", async () => {
    const { id, p, held, edit, editing } = await keysPage("Merges", [
      ["km1", "one"], ["km2", "- two\n- rest"],
      ["kp1", "parent", [["kp2", "child", [["kp3", "grand"]]], ["kp4", "next"]]],
      ["ke1", ""], ["ke2", "- stays"],
      ["kc0", "before"], ["kc1", "open thread"], ["kc2", "resolved thread"],
      ["kf0", "```\ncode\n```"], ["kf1", "under code"],
      ["kt0", "text"], ["kt1", "> quoted"],
      ["kd0", "folded", [["kd1", "hidden"]], { collapsed: true }], ["kd2", "under the fold"],
    ]);
    const tail = [
      ["- stays"], ["before"], ["open thread"], ["resolved thread"], ["```\ncode\n```"], ["under code"],
      ["text"], ["> quoted"], ["folded", ["hidden"]], ["under the fold"],
    ];
    const start = async (rowId) => { await edit(rowId); await p.keyboard.press("ControlOrMeta+Home"); };
    try {
      await alice2.api(`/api/pages/${id}/comments`, { method: "POST", body: { block_id: "kc1", body: "A question" } });
      const shut = await alice2.api(`/api/pages/${id}/comments`, { method: "POST", body: { block_id: "kc2", body: "An answer" } });
      await alice2.api(`/api/comments/${shut.comment.id}/resolve`, { method: "POST", body: { resolved: true } });
      await p.reload();
      await p.waitForSelector('.blockRowWrap[data-block-id="kc1"] .commentCtl', { state: "attached", timeout: 15000 });

      await start("km2");
      await p.keyboard.press("Backspace");
      await held([["onetwo\n- rest"], ["parent", ["child", ["grand"]], ["next"]], [""], ...tail], "the first line's marker goes");
      await until(async () => (await editing()) === "km1", { what: "the editor on the block above" });
      await p.keyboard.type("X");
      await held([["oneXtwo\n- rest"], ["parent", ["child", ["grand"]], ["next"]], [""], ...tail], "the caret at the seam");
      await p.keyboard.press("ControlOrMeta+z");
      await p.keyboard.press("ControlOrMeta+z");
      await held([["one"], ["- two\n- rest"], ["parent", ["child", ["grand"]], ["next"]], [""], ...tail], "one undo step");
      await until(async () => (await editing()) === "km2", { what: "the editor back on the merged block" });
      await p.keyboard.type("Y");
      await held([["one"], ["Y- two\n- rest"], ["parent", ["child", ["grand"]], ["next"]], [""], ...tail], "the caret back at its start");
      await p.keyboard.press("Backspace");
      await held([["one"], ["- two\n- rest"], ["parent", ["child", ["grand"]], ["next"]], [""], ...tail], "the typing gone");

      await start("kp2");
      await p.keyboard.press("Backspace");
      await held([["one"], ["- two\n- rest"], ["parentchild", ["grand"], ["next"]], [""], ...tail], "into its parent, its children at its place");

      await start("ke2");
      await p.keyboard.press("Backspace");
      await held([["one"], ["- two\n- rest"], ["parentchild", ["grand"], ["next"]], ...tail], "the empty block above goes");
      assertEq(await editing(), "ke2", "and this one's editor stays");
      await p.keyboard.type("Q");
      await held([["one"], ["- two\n- rest"], ["parentchild", ["grand"], ["next"]], ["Q- stays"], ...tail.slice(1)], "with its caret at the start");
      await p.keyboard.press("Backspace");

      // None of these has anywhere to go: nothing moves, the editor stays.
      for (const refused of ["kc1", "kc2", "kf1", "kt1", "kd2"]) {
        await start(refused);
        await p.keyboard.press("Backspace");
        await sleep(150);
        assertEq(await editing(), refused, `${refused} keeps its editor`);
      }
      await held([["one"], ["- two\n- rest"], ["parentchild", ["grand"], ["next"]], ...tail], "nothing merged");
      assertNoProblems(p);
    } finally {
      await p.close();
    }
  });

  await step("notes: the new-block key never cuts a formula, typed with its auto-paired closer, with the completion popup open or not; Tab still takes a completion", async () => {
    const { id, p, held, edit, left, newBlock } = await keysPage("Formulas", [
      ["fm1", "see"], ["fm2", "next"], ["fm3", "see $ab$ here"], ["fm4", "- item"], ["fm5", "tab"],
    ]);
    const popup = p.locator(".latexAcPopup");
    try {
      await edit("fm1");
      await p.keyboard.type(" $x^2");
      await newBlock();
      await p.keyboard.type("A");
      const typed = [["see $x^2$"], ["A"]];
      await held([...typed, ["next"], ["see $ab$ here"], ["- item"], ["tab"]], "the closer stays with its formula, the caret in the new block");

      // The popup opens unasked: Enter closes it and goes on to the same split.
      await edit("fm2");
      await p.keyboard.type(" $\\fr");
      await popup.waitFor();
      await newBlock();
      await popup.waitFor({ state: "hidden" });
      await p.keyboard.type("B");
      typed.push(["next $\\fr$"], ["B"]);
      await held([...typed, ["see $ab$ here"], ["- item"], ["tab"]], "the same with the popup open");

      await edit("fm3");
      await left(7);
      await newBlock();
      await p.keyboard.type("C");
      typed.push(["see $ab$"], ["Chere"]);
      await held([...typed, ["- item"], ["tab"]], "the text after the formula goes on, without its space");

      await edit("fm4");
      await p.keyboard.type(" $y");
      await newBlock();
      await p.keyboard.type("D");
      typed.push(["- item $y$"], ["- D"]);
      await held([...typed, ["tab"]], "a list goes on past it");

      await edit("fm5");
      await p.keyboard.type(" $\\fr");
      await popup.waitFor();
      await p.keyboard.press("Tab");
      await popup.waitFor({ state: "hidden" });
      await until(async () => (await tree(alice2, id)).at(-1)?.content.startsWith("tab $\\frac"), { what: "Tab takes the completion, no block made" });
      assertNoProblems(p);
    } finally {
      await p.close();
    }
  });

  await step("notes: a stray $ on the line above and a backslash before the auto-paired closer cut no formula", async () => {
    const { p, held, edit, newBlock } = await keysPage("Stray dollars", [["sd1", "costs $5\nsee"], ["sd2", "next"]]);
    try {
      await edit("sd1");
      await p.keyboard.type(" $x^2");
      await newBlock();
      await p.keyboard.type("A");
      const typed = [["costs $5\nsee $x^2$"], ["A"]];
      await held([...typed, ["next"]], "the closer stays with its formula, whatever the line above holds");

      await edit("sd2");
      await p.keyboard.type(" $\\");
      await newBlock();
      await p.keyboard.type("B");
      await held([...typed, ["next $\\$"], ["B"]], "a backslash waiting for its command stays in the formula too");
      assertNoProblems(p);
    } finally {
      await p.close();
    }
  });

  await step("notes: in code and in $$ either Enter stays a line break; a highlight's row and a text box's do not split; /text drops a marker; a key that confirms a composed word makes no block", async () => {
    const place = { pageNumber: 3, width: 600, height: 800, boundingRect: { x1: 10, y1: 10, x2: 90, y2: 30 }, rects: [{ x1: 10, y1: 10, x2: 90, y2: 30 }] };
    const { p, held, edit, left, editing, newBlock } = await keysPage("Others", [
      ["ko1", "```\ncode\n```"], ["ko2", "$$\nx\n$$"],
      ["ko3", "on a passage", [], { pdf_position: place, quote: "a quoted passage" }],
      ["ko4", "boxed", [], { text_box: { x: 40, y: 40 }, pdf_page: 2 }],
      ["ko5", "- item"], ["ko6", "word"],
    ]);
    try {
      await edit("ko1");
      await p.keyboard.press("ArrowUp");
      await p.keyboard.press("End");
      await p.keyboard.press("Enter");
      await p.keyboard.press("Shift+Enter");
      await edit("ko2");
      await p.keyboard.press("ArrowUp");
      await p.keyboard.press("End");
      await p.keyboard.press("Enter");
      await p.keyboard.press("Shift+Enter");
      await held([["```\ncode\n\n\n```"], ["$$\nx\n\n\n$$"], ["on a passage"], ["boxed"], ["- item"], ["word"]], "a line break in each");

      await edit("ko3");
      await left(3);
      await newBlock();
      await edit("ko4");
      await left(2);
      await newBlock();
      await held([["```\ncode\n\n\n```"], ["$$\nx\n\n\n$$"], ["on a passage"], [""], ["boxed"], [""], ["- item"], ["word"]], "an empty sibling, the text whole");

      await edit("ko5");
      await p.keyboard.type(" /text");
      await p.locator(".slashMenu .slashMenuItem.selected .slashMenuName", { hasText: "/text" }).waitFor();
      await p.keyboard.press("Enter");
      await held([["```\ncode\n\n\n```"], ["$$\nx\n\n\n$$"], ["on a passage"], [""], ["boxed"], [""], ["item "], ["word"]], "the marker gone");

      // An Enter an input method takes for itself, as each browser marks it.
      // The same event unmarked does make a block.
      await edit("ko6");
      const press = (init) => p.evaluate((init) => {
        document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true, ...init }));
      }, init);
      await press({ isComposing: true });
      await press({ keyCode: 229 });
      await sleep(200);
      assertEq(await editing(), "ko6", "the caret stays");
      assertEq(await p.locator(".blockRow").count(), 8, "no block made");
      await press({});
      await until(async () => (await p.locator(".blockRow").count()) === 9, { what: "the key itself makes one" });
      assertNoProblems(p);
    } finally {
      await p.close();
    }
  });

  await step("notes: code in a list stays whole: Enter and a paste keep the item's indent, Tab indents, a $ stays one; dollars in inline code neither move a split nor stop one", async () => {
    const { p, held, edit, left } = await keysPage("Listed code", [
      ["lc1", "- ```\n  one\n  two\n  ```"], ["lc2", "  ```\n  one\n  ```"], ["lc3", "1. ```\n   one\n   ```"],
      ["lc4", "`$5` and `$6` tail"], ["lc5", "use `$$` for display"], ["lc6", "- item\n- $$\n  x\n  $$"],
    ]);
    const caret = (at) => p.evaluate((at) => {
      const view = document.querySelector(".blockEditorCm .cm-content").cmTile.root.view;
      view.dispatch({ selection: { anchor: at < 0 ? view.state.doc.length + at : at } });
    }, at);
    const paste = (text) => p.evaluate((text) => {
      const data = new DataTransfer();
      data.setData("text/plain", text);
      document.querySelector(".blockEditorCm .cm-content").dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    }, text);
    const rest = [["  ```\n  one\n  ```"], ["1. ```\n   one\n   ```"], ["`$5` and `$6` tail"], ["use `$$` for display"], ["- item\n- $$\n  x\n  $$"]];
    try {
      await edit("lc1");
      await caret("- ```\n  one".length);
      await p.keyboard.press("Enter");
      await p.keyboard.type("new");
      await held([["- ```\n  one\n  new\n  two\n  ```"], ...rest], "a code line in the list item, no block");
      await p.keyboard.press("Shift+Enter");
      await p.keyboard.press("Tab");
      await p.keyboard.type("$");
      await held([["- ```\n  one\n  new\n    $\n  two\n  ```"], ...rest], "the other Enter too; Tab indents and a $ stays one");
      await p.keyboard.press("Backspace");
      await paste("aa\n  bb");
      await held([["- ```\n  one\n  new\n    aa\n    bb\n  two\n  ```"], ...rest], "a paste keeps its lines in the item");
      await paste("cc\n");
      await held([["- ```\n  one\n  new\n    aa\n    bbcc\n  \n  two\n  ```"], ...rest], "and the line break it ends with");
      await edit("lc2");
      await caret(-"\n  ```".length);
      await p.keyboard.press("Enter");
      await edit("lc3");
      await caret(-"\n   ```".length);
      await p.keyboard.press("Enter");
      await edit("lc6");
      await caret(-"\n  $$".length);
      await p.keyboard.press("Enter");
      const whole = [["- ```\n  one\n  new\n    aa\n    bbcc\n  \n  two\n  ```"], ["  ```\n  one\n  \n  ```"], ["1. ```\n   one\n   \n   ```"],
        ["`$5` and `$6` tail"], ["use `$$` for display"], ["- item\n- $$\n  x\n  \n  $$"]];
      await held(whole, "an indented fence, a numbered one and math in a list");

      await edit("lc4");
      await left(" `$6` tail".length + 1);
      await p.keyboard.press("Enter");
      await held([...whole.slice(0, 3), ["`$5` an"], ["d `$6` tail"], ...whole.slice(4)], "the split at the caret, the code span whole");
      await edit("lc5");
      await left(3);
      await p.keyboard.press("Enter");
      await held([...whole.slice(0, 3), ["`$5` an"], ["d `$6` tail"], ["use `$$` for disp"], ["lay"], whole[5]], "a $$ in code stops no split");
      assertNoProblems(p);
    } finally {
      await p.close();
    }
  });

  await step("notes: a fence in a quote or a callout and a ~~~ one stay whole under either Enter, the quote's marks going on; a typed ~~~ fence is one block", async () => {
    const { p, held, edit, left, newBlock } = await keysPage("Fenced", [
      ["qf1", "> ```py\n> abcd\n> ```"], ["qf2", "> [!note] t\n> ```py\n> abcd\n> ```"], ["qf3", "~~~py\ncode1\ncode2\n~~~"], ["qf4", "word"],
    ]);
    const pres = (id) => p.locator(`.blockRowWrap[data-block-id="${id}"] > .blockRow .blockRendered pre`).count();
    try {
      for (const id of ["qf1", "qf2", "qf3"]) assertEq(await pres(id), 1, `${id} renders one code block`);
      for (const [id, up] of [["qf1", 1], ["qf2", 1], ["qf3", 2]]) {
        await edit(id);
        for (let i = 0; i < up; i++) await p.keyboard.press("ArrowUp");
        await p.keyboard.press("End");
        await left(2);
        await p.keyboard.press("Enter");
        await p.keyboard.press("Shift+Enter");
      }
      await held([
        ["> ```py\n> ab\n> \n> cd\n> ```"], ["> [!note] t\n> ```py\n> ab\n> \n> cd\n> ```"], ["~~~py\ncod\n\ne1\ncode2\n~~~"], ["word"],
      ], "a line break in each, no block made");
      await edit("qf4");
      await newBlock();
      await p.keyboard.type("~~~");
      await p.keyboard.press("Enter");
      await p.keyboard.type("x");
      await p.keyboard.press("Enter");
      await p.keyboard.type("~~~");
      await newBlock();
      await p.keyboard.type("next");
      await held([
        ["> ```py\n> ab\n> \n> cd\n> ```"], ["> [!note] t\n> ```py\n> ab\n> \n> cd\n> ```"], ["~~~py\ncod\n\ne1\ncode2\n~~~"], ["word"], ["~~~\nx\n~~~"], ["next"],
      ], "the typed fence is one block, and the key leaves it from its closing line");
      await p.evaluate(() => document.activeElement?.blur());
      await p.waitForSelector(".blockEditorCm", { state: "detached", timeout: 5000 });
      for (const id of ["qf1", "qf2", "qf3"]) assertEq(await pres(id), 1, `${id} still renders one code block`);
      assertNoProblems(p);
    } finally {
      await p.close();
    }
  });

  await step("notes: the new-block key on a hand-typed table is one undo step, the close's pretty-print with it", async () => {
    const raw = "| a | b |\n|---|---|\n| 1 | 22 |";
    const { id, p, held, edit, newBlock } = await keysPage("Table undo", [["ku1", raw]]);
    try {
      await edit("ku1");
      await newBlock();
      await until(async () => {
        const rows = await tree(alice2, id);
        return rows.length === 2 && rows[0].content !== raw;
      }, { what: "the table pretty-printed and the new block saved" });
      await p.keyboard.press("ControlOrMeta+z");
      await held([[raw]], "one undo takes back the block and the print together");
      assertNoProblems(p);
    } finally {
      await p.close();
    }
  });

  await step("notes: the [[ picker lists pages by title first (a block search cut short says so); a typed [[exact title]] links, an unknown one is an unlinked chip", async () => {
    const target = await alice2.api("/api/pages", { method: "POST", body: { title: "Quantum Linkable Target" } });
    const other = await alice2.api("/api/pages", { method: "POST", body: { title: "Quantum Scratch" } });
    const src = await alice2.api("/api/pages", { method: "POST", body: { title: "Picker source" } });
    await alice2.api(`/api/pages/${src.id}/ops`, { method: "POST", body: { client: "e2e", ops: [
      { op: "insert", id: "pkblock", parent: src.id, position: "a0", content: "start" }] } });
    const p2 = await openPage(ctx, `${server.base}/?ws=${second.id}&page=${src.id}`);
    const unroute = await partialBlockSearch(p2);
    try {
      await editRow(p2, "start");
      await p2.keyboard.type(" [[linkable");
      const picker = p2.locator('.refPopup[data-guide="editor.refSearch"]');
      await picker.waitFor();
      assertEq(await picker.locator(".refPopupHead").first().textContent(), "Pages", "pages come first");
      assertEq(await picker.locator(".refPopupItem.selected .refPopupText").innerText(), "Quantum Linkable Target");
      assertEq(await picker.locator(".refPopupItem.selected .refPopupText mark.searchMark").innerText(), "Linkable", "the typed text is marked");
      await until(async () => (await picker.locator(".refPopupFooter").innerText()).startsWith("Block search stopped early"),
        { what: "the footer says the block search stopped early" });
      await unroute();
      await p2.keyboard.press("Enter");
      await until(async () => (await tree(alice2, src.id))[0]?.content === `start [[${target.id}]]`, { what: "Enter links the page" });
      // Tab picks too, like every completion popup.
      await p2.keyboard.type(" [[quantum scr");
      await picker.locator(".refPopupItem.selected", { hasText: "Quantum Scratch" }).waitFor();
      await p2.keyboard.press("Tab");
      await until(async () => (await tree(alice2, src.id))[0]?.content === `start [[${target.id}]] [[${other.id}]]`, { what: "Tab links the page" });
      // "]]" typed after the exact title of one page links it; an unknown title stays text.
      await p2.keyboard.type(" [[quantum linkable target]] and [[Nothing By This Name]]");
      await until(async () => (await tree(alice2, src.id))[0]?.content === `start [[${target.id}]] [[${other.id}]] [[${target.id}]] and [[Nothing By This Name]]`,
        { what: "the typed title resolved to its page" });
      await closeEditor(p2);
      const r = row(p2, "start");
      assertEq(JSON.stringify(await r.locator(".blockRefChip").allInnerTexts()),
        JSON.stringify(["Quantum Linkable Target", "Quantum Scratch", "Quantum Linkable Target"]));
      assertEq(await r.locator(".unlinkedRef").innerText(), "Nothing By This Name", "the unknown title is an unlinked chip");
      assertNoProblems(p2);
    } finally {
      await p2.close();
    }
  });

  // A tap or a click elsewhere in the note moves the caret with no edit: the
  // picker goes, and a Return after it is the editor's, never a pick.
  await step("notes: the [[ picker closes once the caret leaves its [[ with no edit, and stays closed; Enter is then the editor's", async () => {
    const target = await alice2.api("/api/pages", { method: "POST", body: { title: "Quantum Caret Target" } });
    const src = await alice2.api("/api/pages", { method: "POST", body: { title: "Picker caret source" } });
    await alice2.api(`/api/pages/${src.id}/ops`, { method: "POST", body: { client: "e2e", ops: [
      { op: "insert", id: "pcblock", parent: src.id, position: "a0", content: "lead" }] } });
    const p2 = await openPage(ctx, `${server.base}/?ws=${second.id}&page=${src.id}`);
    try {
      await editRow(p2, "lead");
      await p2.keyboard.type(" [[caret target");
      const picker = p2.locator('.refPopup[data-guide="editor.refSearch"]');
      await picker.locator(".refPopupItem.selected", { hasText: "Quantum Caret Target" }).waitFor();
      await p2.keyboard.press("Home");
      await picker.waitFor({ state: "detached" });
      await p2.keyboard.press("End");
      await p2.keyboard.press("Enter");
      await closeEditor(p2);
      await until(async () => (await tree(alice2, src.id)).some((b) => b.content.startsWith("lead [[caret target")), { what: "the typed text saved as typed" });
      assert(!(await tree(alice2, src.id)).some((b) => b.content.includes(target.id)), "Enter linked nothing");
      assertEq(await picker.count(), 0, "the picker stayed closed");
      assertNoProblems(p2);
    } finally {
      await p2.close();
    }
  });

  // Each change of the query searches anew; an answer that comes after a
  // newer query's is another query's, and its rows never show (useRefRows).
  await step("notes: the [[ picker shows the newest query's blocks, never a late answer to an earlier one", async () => {
    const src = await alice2.api("/api/pages", { method: "POST", body: { title: "Picker race source" } });
    await alice2.api(`/api/pages/${src.id}/ops`, { method: "POST", body: { client: "e2e", ops: [
      { op: "insert", id: "prlead", parent: src.id, position: "a0", content: "start" },
      { op: "insert", id: "prlatch", parent: src.id, position: "a1", content: "Latchkey racing block" },
      { op: "insert", id: "prlatte", parent: src.id, position: "a2", content: "Lattermost racing block" }] } });
    const p2 = await openPage(ctx, `${server.base}/?ws=${second.id}&page=${src.id}`);
    try {
      // the answer to "latc" is held until the answer to "latte" shows
      let release;
      const held = new Promise((resolve) => { release = resolve; });
      const search = (url) => url.pathname.endsWith("/api/block-search");
      await p2.route(search, async (route) => {
        if (blockSearchQuery(route.request()) === "latc") await held;
        await route.fallback();
      });
      const asked = p2.waitForRequest((r) => search(new URL(r.url())) && blockSearchQuery(r) === "latc");
      await editRow(p2, "start");
      await p2.keyboard.type(" [[latc");
      await asked;
      await p2.keyboard.press("Backspace");
      await p2.keyboard.type("te");
      const picker = p2.locator('.refPopup[data-guide="editor.refSearch"]');
      await picker.locator(".refPopupItem", { hasText: "Lattermost racing block" }).waitFor();
      const late = p2.waitForResponse((r) => search(new URL(r.url())) && blockSearchQuery(r.request()) === "latc");
      release();
      await late;
      await sleep(300); // the late answer's rows would land on the render after its body is read
      assertEq(await picker.locator(".refPopupItem", { hasText: "Latchkey racing block" }).count(), 0, "the earlier query's late answer is dropped");
      assert(await picker.locator(".refPopupItem", { hasText: "Lattermost racing block" }).isVisible(), "the newest query's blocks stay");
      await p2.keyboard.press("Escape");
      await closeEditor(p2);
      assertNoProblems(p2);
    } finally {
      await p2.close();
    }
  });

  // [[id|words]] (docs/dev/mentions.md "Page links with words of their own"):
  // the chip shows the words, what it links to its hover title, in the
  // rendered view and the editor; a "|" ends the picker's query, and
  // [[exact title|words]] typed by hand links that page with the words.
  await step("notes: a [[id|words]] link shows its words, titled by its page; a | ends the picker's query and [[exact title|words]] links with them", async () => {
    const target = await alice2.api("/api/pages", { method: "POST", body: { title: "Aliased Link Target" } });
    const src = await alice2.api("/api/pages", { method: "POST", body: { title: "Alias source" } });
    await alice2.api(`/api/pages/${src.id}/ops`, { method: "POST", body: { client: "e2e", ops: [
      { op: "insert", id: "alblock", parent: src.id, position: "a0", content: `see [[${target.id}|the target]] now` }] } });
    // The target's label is held until the pointer rests on the chip: its
    // landing draws the block's links anew under a pointer that does not
    // move, and the card still comes (LinkCard.jsx LinkHover).
    const labelFetch = new RegExp(`/api/block-search\\?ids=.*${target.id}`);
    const held = [];
    const hold = (route) => { held.push(route); };
    ctx ??= await alice2.context(browser);
    await ctx.route(labelFetch, hold);
    const p2 = await openPage(ctx, `${server.base}/?ws=${second.id}&page=${src.id}`);
    try {
      const chip = row(p2, "now").locator(".blockRefChip");
      await until(async () => (await chip.innerText()) === "the target", { what: "the chip shows its words" });
      // Its link card names the page (the words show at once, the card's
      // title once the target's label arrives).
      await chip.hover();
      await until(() => held.length > 0, { what: "the page asks for the target's label" });
      for (const route of held) await route.continue();
      await ctx.unroute(labelFetch, hold);
      const cardTitle = p2.locator(".linkCard .citePreviewTitle");
      await until(async () => (await cardTitle.count()) && (await cardTitle.innerText()) === "Aliased Link Target",
        { what: "its card names the page" });
      await p2.mouse.move(0, 0);
      await p2.locator(".linkCard").waitFor({ state: "detached" });
      await editRow(p2, "now");
      const cmChip = p2.locator(".blockEditorCm .cmRefChip");
      assertEq(await cmChip.innerText(), "the target", "the editor's chip shows the words too");
      assertEq(await cmChip.getAttribute("title"), "Aliased Link Target");
      await p2.keyboard.type(" [[Aliased Link Tar");
      const picker = p2.locator('.refPopup[data-guide="editor.refSearch"]');
      await picker.waitFor();
      await p2.keyboard.type("get|");
      await picker.waitFor({ state: "hidden" });
      await p2.keyboard.type("my words]] end");
      await until(async () => (await tree(alice2, src.id))[0]?.content === `see [[${target.id}|the target]] now [[${target.id}|my words]] end`,
        { what: "the typed title linked its page, keeping the words" });
      await closeEditor(p2);
      assertEq(JSON.stringify(await row(p2, "now").locator(".blockRefChip").allInnerTexts()), JSON.stringify(["the target", "my words"]));
      await row(p2, "now").locator(".blockRefChip", { hasText: "my words" }).click();
      await until(() => new URL(p2.url()).searchParams.get("block") === target.id, { what: "the chip opens its page" });
      assertNoProblems(p2);
    } finally {
      await ctx.unroute(labelFetch, hold);
      await p2.close();
    }
  });

  // The link card (shared/ui/LinkCard.jsx): a hover previews where a link
  // goes, a right-click pins the card, its ✎ edits the words; Ctrl+K on
  // selected words opens its form, whose Link field searches pages; an
  // address pasted over words links them.
  await step("notes: a link's card previews its page, edits its words; Ctrl+K links selected words to a page; an address pasted over words links them", async () => {
    const target = await alice2.api("/api/pages", { method: "POST", body: { title: "Card Link Target" } });
    const src = await alice2.api("/api/pages", { method: "POST", body: { title: "Card source" } });
    await alice2.api(`/api/pages/${src.id}/ops`, { method: "POST", body: { client: "e2e", ops: [
      { op: "insert", id: "lcblock", parent: src.id, position: "a0", content: `see [[${target.id}]] here` }] } });
    const p2 = await openPage(ctx, `${server.base}/?ws=${second.id}&page=${src.id}`);
    const content = async () => (await tree(alice2, src.id))[0]?.content;
    try {
      const chip = row(p2, "here").locator(".blockRefChip");
      await chip.hover();
      const card = p2.locator(".linkCard");
      await card.waitFor();
      assertEq(await card.locator(".citePreviewTitle").innerText(), "Card Link Target", "the card names the page");
      assert((await card.locator(".citePreviewOpen").innerText()).startsWith("Open page"), "and opens it");
      await chip.click({ button: "right" });
      await card.getByRole("button", { name: "Edit link" }).click();
      const words = card.locator(".linkCardForm .linkCardInput").first();
      assertEq(await words.getAttribute("placeholder"), "Card Link Target", "empty words show the page's title");
      await words.fill("my words");
      await p2.keyboard.press("Enter");
      await until(async () => (await content()) === `see [[${target.id}|my words]] here`, { what: "the card's words saved" });
      await card.waitFor({ state: "detached" });
      assertEq(await row(p2, "here").locator(".blockRefChip").innerText(), "my words");

      await editRow(p2, "here");
      await p2.keyboard.type(" and the target");
      for (let i = 0; i < "the target".length; i++) await p2.keyboard.press("Shift+ArrowLeft");
      await p2.keyboard.press("Control+k");
      const form = p2.locator(".linkCard .linkCardForm");
      await form.waitFor();
      await p2.waitForFunction(() => document.activeElement?.classList.contains("linkCardInput"));
      assertEq(await p2.evaluate(() => document.activeElement.placeholder), "Search pages or paste a link", "the cursor is in Link");
      await p2.keyboard.type("Card Link Tar");
      await form.locator(".refPopupItem.selected", { hasText: "Card Link Target" }).waitFor();
      await p2.keyboard.press("Enter");
      await form.locator(".linkCardTarget", { hasText: "Card Link Target" }).waitFor();
      await p2.waitForFunction(() => document.activeElement?.classList.contains("linkCardInput"));
      await p2.keyboard.press("Enter");
      await until(async () => (await content()) === `see [[${target.id}|my words]] here and [[${target.id}|the target]]`,
        { what: "Ctrl+K linked the selected words to the page" });

      await p2.keyboard.type(" read paper");
      for (let i = 0; i < "paper".length; i++) await p2.keyboard.press("Shift+ArrowLeft");
      await p2.evaluate(() => {
        const data = new DataTransfer();
        data.setData("text/plain", "https://example.org/paper");
        document.activeElement.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      });
      await until(async () => (await content())?.endsWith(" read [paper](https://example.org/paper)"), { what: "the paste linked the words" });
      await closeEditor(p2);
      assertNoProblems(p2);
    } finally {
      await p2.close();
    }
  });

  // A note's web links stay chips in its editor (docs/dev/mentions.md "The
  // link card"): the site's title for a bare address, a Markdown link's
  // words; a press shows the card without the address, and only a link being
  // typed, or one the caret steps into, shows as source.
  await step("notes: web links stay chips while their note is edited; a press shows the card, typing or stepping in shows the source", async () => {
    const src = await alice2.api("/api/pages", { method: "POST", body: { title: "Web chips source" } });
    const video = "https://example.org/video/1";
    await alice2.api(`/api/pages/${src.id}/ops`, { method: "POST", body: { client: "e2e", ops: [
      { op: "insert", id: "wcblock", parent: src.id, position: "a0", content: `trip ${video} and [the guide](https://example.org/guide) end` }] } });
    const p2 = await openPage(ctx);
    await p2.route("https://icons.duckduckgo.com/**", (route) => route.fulfill({ status: 404, body: "" }));
    await p2.route("**/api/link-preview?**", (route) => {
      const url = new URL(route.request().url()).searchParams.get("url");
      route.fulfill({ json: url === video ? { url, host: "example.org", title: "Video One", author: "Uploader" }
        : { url, host: "example.org", title: null, author: null } });
    });
    await p2.goto(`${server.base}/?ws=${second.id}&page=${src.id}`);
    const content = async () => (await tree(alice2, src.id))[0]?.content;
    const chips = p2.locator(".blockEditorCm .cmLinkChip .linkChipText");
    const source = () => p2.locator(".blockEditorCm .cm-content").innerText();
    try {
      await until(async () => same(await row(p2, "end").locator(".linkChip").allInnerTexts(), ["Video One", "the guide"]),
        { what: "the rendered chips show the site's title and the link's words" });
      await editRow(p2, "end");
      assert(same(await chips.allInnerTexts(), ["Video One", "the guide"]), "the editor shows the same chips");
      assert(!(await source()).includes("example.org"), "and no address");

      await chips.first().click();
      const card = p2.locator(".linkCard");
      await card.waitFor();
      assertEq(await card.locator(".citePreviewTitle").innerText(), "Video One", "a press shows the link's card");
      assertEq(await card.locator(".citePreviewPage").innerText(), "Uploader · example.org/video/1", "with its author");
      assert(!(await source()).includes(video), "the chip stays a chip");
      await p2.keyboard.press("Escape");
      await card.waitFor({ state: "detached" });
      await p2.locator(".blockEditorCm").waitFor();

      await p2.keyboard.press("End");
      await p2.keyboard.type(" https://example.org/new");
      assert((await source()).includes("https://example.org/new"), "an address being typed shows as typed");
      await p2.keyboard.type(" ");
      await until(async () => same(await chips.allInnerTexts(), ["Video One", "the guide", "example.org"]),
        { what: "the caret off it, it is a chip" });
      await p2.keyboard.press("ArrowLeft");
      assertEq(await chips.count(), 3, "a caret at a chip's edge keeps it");
      await p2.keyboard.press("ArrowLeft");
      await until(async () => (await source()).includes("https://example.org/new"), { what: "a caret inside shows its source" });
      await card.waitFor();
      await closeEditor(p2);
      await until(async () => (await content())?.trimEnd() === `trip ${video} and [the guide](https://example.org/guide) end https://example.org/new`,
        { what: "the typed address saved" });
      assertNoProblems(p2);
    } finally {
      await p2.close();
    }
  });

  // Notion's /page: a new page inside this one (a sub-page, with no folders
  // of its own: it is filed where its top is), linked where the command was
  // typed and opened with its title ready.
  await step("notes: /page makes a page inside this one, links it where it was typed and opens it; Back shows the link under its title", async () => {
    const src = await alice2.api("/api/pages", { method: "POST", body: { title: "Subpage source" } });
    await alice2.file(src.id, { folders: ["Projects"] });
    const folder = await alice2.folder("Projects");
    await alice2.api(`/api/pages/${src.id}/ops`, { method: "POST", body: { client: "e2e", ops: [
      { op: "insert", id: "spblock", parent: src.id, position: "a0", content: "See" }] } });
    const p2 = await openPage(ctx, `${server.base}/?ws=${second.id}&page=${src.id}`);
    try {
      await editRow(p2, "See");
      await p2.keyboard.type(" /page");
      await p2.waitForSelector(".slashMenu");
      assertEq(await p2.locator(".slashMenu .slashMenuItem.selected .slashMenuLabel").innerText(), "New page", "/page is the new page");
      await p2.keyboard.press("Enter");
      await p2.waitForSelector(".titleEdit", { timeout: 5000 });
      const made = await until(() => { const id = new URL(p2.url()).searchParams.get("block"); return id !== src.id && id; }, { what: "the new page opens" });
      await until(async () => (await tree(alice2, src.id))[0]?.content === `See [[${made}]]`, { what: "its link replaced the command" });
      const madeProps = (await alice2.api(`/api/blocks/${made}/subtree`)).block.properties;
      assertEq(madeProps.parent_page, src.id, "inside the source page");
      assertEq(madeProps.folders, undefined, "with no folders of its own");
      assertEq(JSON.stringify((await alice2.api(`/api/blocks/${src.id}/subtree`)).block.properties.folders), JSON.stringify([folder]),
        "the source page stays in its folder");
      await p2.keyboard.type("Meeting notes");
      await p2.keyboard.press("Enter");
      await until(async () => (await alice2.api(`/api/blocks/${made}/subtree`)).block.content === "Meeting notes", { what: "the title saved" });
      await p2.getByRole("button", { name: "Back", exact: true }).click();
      await until(() => new URL(p2.url()).searchParams.get("block") === src.id, { what: "Back returns to the source page" });
      await until(async () => (await row(p2, "See").locator(".blockRefChip").innerText()) === "Meeting notes", { what: "the link shows the title" });
      assertNoProblems(p2);
    } finally {
      await p2.close();
    }
  });

  // Ctrl+F on a page opens the compact find bar (until its toggle is left expanded). With no
  // PDF to step through it still counts what the details would list, and
  // says when the notes search stopped early.
  await step("notes: the compact find bar on a notes page counts the results and says when the search stopped early", async () => {
    const pg = await alice2.api("/api/pages", { method: "POST", body: { title: "Compact find" } });
    await alice2.api(`/api/pages/${pg.id}/ops`, { method: "POST", body: { client: "e2e", ops: [
      { op: "insert", id: "cfnote", parent: pg.id, position: "a0", content: "a quokkafind note here" }] } });
    const p2 = await openPage(ctx, `${server.base}/?ws=${second.id}&page=${pg.id}`);
    const unroute = await partialBlockSearch(p2);
    try {
      await row(p2, "quokkafind").waitFor();
      await p2.click("button[aria-label='Search']");
      await p2.waitForSelector(".searchPopover .searchInput");
      const details = p2.locator("button[aria-label='Toggle result details']");
      if ((await details.getAttribute("aria-expanded")) === "true") await details.click();
      await p2.fill(".searchPopover .searchInput", "quokkafind");
      const summary = p2.locator(".searchPopover .searchResult", { hasText: "Show 1 result" });
      await summary.waitFor();
      await p2.locator(".searchPopover .searchHint", { hasText: "Stopped early — refine the search to see more." }).waitFor();
      assertEq(await p2.locator(".searchPopover .searchSection").count(), 0, "compact: no result lists");
      await summary.click();
      await p2.locator(".searchPopover .searchSection", { hasText: "Notes on this page" }).waitFor();
      await p2.keyboard.press("Escape");
      assertNoProblems(p2);
    } finally {
      await unroute();
      await p2.close();
    }
  });

  // "Paste as → Blocks" splits an outline into blocks (POST
  // /api/markdown-blocks); pasted into an empty line, they take its place.
  await step("notes: Paste as Blocks counts every block it made and leaves no empty line behind", async () => {
    const pg = await alice2.api("/api/pages", { method: "POST", body: { title: "Paste blocks" } });
    await alice2.api(`/api/pages/${pg.id}/ops`, { method: "POST", body: { client: "e2e", ops: [
      { op: "insert", id: "pbfirst", parent: pg.id, position: "a0", content: "above the paste" }] } });
    const p2 = await openPage(ctx, `${server.base}/?ws=${second.id}&page=${pg.id}`);
    try {
      await editRow(p2, "above the paste");
      await p2.keyboard.press("Enter");
      await p2.waitForFunction(() => {
        const ed = document.activeElement?.closest(".cm-content");
        return !!ed && (ed.querySelector(".cm-placeholder") != null || ed.textContent === "");
      }, null, { timeout: 5000 });
      await p2.evaluate((text) => {
        const dt = new DataTransfer();
        dt.setData("text/plain", text);
        document.activeElement.closest(".cm-content")
          .dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      }, "- one\n  - one a\n  - one b\n- two");
      await p2.locator(".slashMenu .slashMenuItem", { hasText: "Blocks" }).first().click();
      await p2.getByText("Pasted 4 blocks.").waitFor();
      await until(async () => same(await tree(alice2, pg.id), [
        { content: "above the paste", children: [] },
        { content: "- one", children: [{ content: "- one a", children: [] }, { content: "- one b", children: [] }] },
        { content: "- two", children: [] },
      ]), { what: "the list took the empty line's place, its markers kept" });
      await until(async () => (await p2.locator(".blockEditorCm .cm-content").innerText()).endsWith("two"),
        { what: "the caret ends in the last pasted block" });
      // The blocks are part of the paste: one Ctrl+Z takes them back to the
      // empty line, never to the pasted text.
      await p2.keyboard.press("ControlOrMeta+z");
      await until(async () => same(await tree(alice2, pg.id), [
        { content: "above the paste", children: [] }, { content: "", children: [] },
      ]), { what: "one undo takes the whole paste back" });
      await closeEditor(p2);
      assertNoProblems(p2);
    } finally {
      await p2.close();
    }
  });

  // Notes copied whole carry two flavours (editor/blockClipboard.js): the
  // Markdown outline other apps paste, and the notes as they are, which a
  // paste in Gamma takes back whole, in any tab: a note whose own text is a
  // list stays one note under its child, no bullet is added, and one plain
  // note pastes as its text. With notes selected, a paste lands after them.
  // The copy is the keys' real Ctrl+C; the pastes carry what it wrote.
  await step("notes: notes copied whole paste back as they were in another tab, one plain note as its text, and after the notes selected", async () => {
    const pg = await alice2.api("/api/pages", { method: "POST", body: { title: "Copy blocks" } });
    await alice2.api(`/api/pages/${pg.id}/ops`, { method: "POST", body: { client: "e2e", ops: [
      { op: "insert", id: "cbtop", parent: pg.id, position: "a0", content: "plain top" },
      { op: "insert", id: "cblist", parent: "cbtop", position: "a0", content: "- a list block" },
      { op: "insert", id: "cbown", parent: pg.id, position: "a1", content: "- its own\n- list" },
      { op: "insert", id: "cbkid", parent: "cbown", position: "a0", content: "own kid" },
      { op: "insert", id: "cbend", parent: pg.id, position: "a2", content: "target" }] } });
    const n = (content, children = []) => ({ content, children });
    const top = n("plain top", [n("- a list block")]);
    const own = n("- its own\n- list", [n("own kid")]);
    const p2 = await openPage(ctx, `${server.base}/?ws=${second.id}&page=${pg.id}`);
    let p3 = null;
    // What a copy put on the clipboard, read off its copy event.
    const recordCopies = (p) => p.evaluate(() => {
      window.__copied = null;
      document.addEventListener("copy", (e) => {
        window.__copied = { text: e.clipboardData.getData("text/plain"), notes: e.clipboardData.getData("application/x-gamma-blocks") };
      });
    });
    const paste = (p, clip, target = "editor") => p.evaluate(([c, at]) => {
      const dt = new DataTransfer();
      dt.setData("text/plain", c.text);
      if (c.notes) dt.setData("application/x-gamma-blocks", c.notes);
      const el = at === "editor" ? document.activeElement.closest(".cm-content") : document.body;
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    }, [clip, target]);
    const emptyLine = async (p, text) => {
      await editRow(p, text);
      await p.keyboard.press("End");
      await p.keyboard.press("Enter");
      await p.waitForFunction(() => {
        const ed = document.activeElement?.closest(".cm-content");
        return !!ed && (ed.querySelector(".cm-placeholder") != null || ed.textContent === "");
      }, null, { timeout: 5000 });
    };
    try {
      await recordCopies(p2);
      await editRow(p2, "plain top");
      await row(p2, "its own").locator(".blockBody").click({ modifiers: ["Shift"] });
      await p2.locator(".blockRow.selected").nth(3).waitFor();
      await p2.keyboard.press("ControlOrMeta+c");
      await p2.getByText("Copied 2 blocks.").waitFor();
      const copied = await p2.evaluate(() => window.__copied);
      assertEq(copied.text, "- plain top\n  - - a list block\n- - its own\n  - list\n  - own kid", "other apps get the outline");
      const notes = JSON.parse(copied.notes);
      assertEq(notes.type, "gamma/blocks");
      assert(notes.from && notes.page, "the copy knows its workspace and page");
      assert(!/cbtop|cbown|cbkid|cblist/.test(copied.notes) && !copied.notes.includes(second.id), "no id on the clipboard");

      // Another tab: nothing remembered there, the clipboard's notes are all.
      p3 = await openPage(ctx, `${server.base}/?ws=${second.id}&page=${pg.id}`);
      await emptyLine(p3, "target");
      await paste(p3, copied);
      await p3.getByText("Pasted 4 blocks.").waitFor();
      assertEq(await p3.locator(".slashMenu").count(), 0, "no chooser for Gamma's own notes");
      await until(async () => same(await tree(alice2, pg.id), [top, own, n("target"), top, own]),
        { what: "the notes came back as they were, the list note whole" });
      await closeEditor(p3);

      // One plain note: its text at the caret, no bullet.
      await recordCopies(p3);
      const wrap = p3.locator('.sortableBlockWrap[data-block-id="cbend"]').first();
      await wrap.hover();
      await wrap.locator(".dragHandle").first().click();
      await p3.getByRole("menuitem", { name: "Copy", exact: true }).click();
      await p3.getByText("Copied 1 block.").waitFor();
      const one = await p3.evaluate(() => window.__copied);
      assertEq(one.text, "target", "one note is its own text");
      await emptyLine(p3, "own kid");
      await paste(p3, one);
      await until(async () => (await p3.locator(".blockEditorCm .cm-content").innerText()) === "target", { what: "pasted as text" });
      await closeEditor(p3);

      // Notes selected, no editor: the paste lands after them and is selected.
      await p3.locator('.blockRowWrap[data-block-id="cbend"] .blockBody').click();
      await p3.locator(".blockEditorCm .cm-content").waitFor();
      await p3.keyboard.press("Escape");
      await p3.locator(".blockRow.selected").first().waitFor();
      await paste(p3, copied, "body");
      // The first paste already put a copy after target and its toast can
      // still be up. Wait for both copies on disk and the new selection.
      await until(async () => same((await tree(alice2, pg.id)).slice(2), [n("target"), top, own, top, own]),
        { what: "two copies after the selected note" });
      await until(async () => (await p3.locator(".blockRow.selected .blockRendered").count()) === 4,
        { what: "the pasted notes are selected" });
      assertNoProblems(p2);
      assertNoProblems(p3);
    } finally {
      await p2.close();
      await p3?.close();
    }
  });

  // A paste the server will not split (past 5 MB or MAX_BLOCKS blocks: a
  // 413) stays in its block as text, and the status line says so.
  await step("notes: Paste as Blocks the server refuses stays as text and says so", async () => {
    const pg = await alice2.api("/api/pages", { method: "POST", body: { title: "Paste refused" } });
    await alice2.api(`/api/pages/${pg.id}/ops`, { method: "POST", body: { client: "e2e", ops: [
      { op: "insert", id: "prfirst", parent: pg.id, position: "a0", content: "above the refused paste" }] } });
    const p2 = await openPage(ctx, `${server.base}/?ws=${second.id}&page=${pg.id}`);
    try {
      await p2.route("**/api/markdown-blocks*", (route) => route.fulfill({
        status: 413, contentType: "application/json", body: JSON.stringify({ detail: "text exceeds 5 MB" }) }));
      await editRow(p2, "above the refused paste");
      await p2.keyboard.press("Enter");
      await p2.waitForFunction(() => {
        const ed = document.activeElement?.closest(".cm-content");
        return !!ed && (ed.querySelector(".cm-placeholder") != null || ed.textContent === "");
      }, null, { timeout: 5000 });
      await p2.evaluate((text) => {
        const dt = new DataTransfer();
        dt.setData("text/plain", text);
        document.activeElement.closest(".cm-content")
          .dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      }, "- kept one\n- kept two");
      await p2.locator(".slashMenu .slashMenuItem", { hasText: "Blocks" }).first().click();
      await p2.getByText("The paste is too large to split into blocks; it stays as text.").waitFor();
      await closeEditor(p2);
      await until(async () => {
        const blocks = await tree(alice2, pg.id);
        return blocks.length === 2 && /kept one[\s\S]*kept two/.test(blocks[1].content);
      }, { what: "the paste stayed in its block as text" });
      assertNoProblems(p2, [/markdown-blocks.* -> 413$/]);
    } finally {
      await p2.close();
    }
  });

  // "Paste as → Titled link" writes the page's title from /api/link-preview,
  // the site's name when there is none or the request failed, and asks
  // again for an address whose request failed (shared/lib/webLinks.js).
  await step("notes: Paste as Titled link writes the page's title, else the site's name, and asks again after a failed request", async () => {
    const pg = await alice2.api("/api/pages", { method: "POST", body: { title: "Titled links" } });
    await alice2.api(`/api/pages/${pg.id}/ops`, { method: "POST", body: { client: "e2e", ops: [
      { op: "insert", id: "tlfirst", parent: pg.id, position: "a0", content: "links:" }] } });
    const ctxL = await alice2.context(browser);
    const p2 = await openPage(ctxL, `${server.base}/?ws=${second.id}&page=${pg.id}`);
    const paper = "https://example.org/paper", flaky = "https://example.org/flaky";
    let down = true;
    try {
      await p2.route("https://icons.duckduckgo.com/**", (route) => route.fulfill({ status: 404, body: "" }));
      await p2.route("**/api/link-preview?**", (route) => {
        const url = new URL(route.request().url()).searchParams.get("url");
        if (url === flaky && down) return route.fulfill({ status: 503, json: { detail: "unavailable" } });
        route.fulfill({ json: { url, host: "example.org", title: url === paper ? "The Paper" : url === flaky ? "Back Up" : null, author: null } });
      });
      // The open editor's source: a bare address's chip already reads as the
      // site's name, so only the source tells the link was written.
      const source = () => p2.locator(".blockEditorCm .cm-content").evaluate((el) => el.cmTile.root.view.state.doc.toString());
      const pasteTitled = async (url, label) => {
        await p2.keyboard.type(" ");
        await p2.evaluate((text) => {
          const dt = new DataTransfer();
          dt.setData("text/plain", text);
          document.activeElement.closest(".cm-content")
            .dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
        }, url);
        await p2.locator(".slashMenu .slashMenuItem", { hasText: "Titled link" }).first().click();
        await until(async () => (await source()).endsWith(`[${label}](${url})`), { what: `the link written as [${label}](${url})` });
      };
      await editRow(p2, "links:");
      await p2.keyboard.press("End");
      await pasteTitled(paper, "The Paper");
      await pasteTitled(flaky, "example.org");
      down = false;
      await pasteTitled(flaky, "Back Up");
      await closeEditor(p2);
      await until(async () => (await tree(alice2, pg.id))[0]?.content
        === `links: [The Paper](${paper}) [example.org](${flaky}) [Back Up](${flaky})`, { what: "the three links saved" });
      assertNoProblems(p2, [/link-preview.* -> 503$/]);
    } finally {
      await p2.close();
      await ctxL.close();
    }
  });

  // Text over the server's limit (collabSession's MAX_CONTENT, 200,000
  // characters) is held back: the notice says why, and the editor stays open
  // on it (App's onStartEdit) until it is short enough to save.
  await step("notes: a note over the length limit says so, is not saved, and keeps its editor open until shortened", async () => {
    const pg = await alice2.api("/api/pages", { method: "POST", body: { title: "Long note" } });
    await alice2.api(`/api/pages/${pg.id}/ops`, { method: "POST", body: { client: "e2e", ops: [
      { op: "insert", id: "longnote", parent: pg.id, position: "a0", content: "short" }] } });
    const p2 = await openPage(ctx, `${server.base}/?ws=${second.id}&page=${pg.id}`);
    try {
      await editRow(p2, "short");
      await p2.keyboard.insertText(" " + "word ".repeat(40001));
      const notice = p2.getByText(/^A note is too long to save \(at most 200,000 characters\)/);
      await notice.waitFor();
      // The whole sentence shows: the pill wraps rather than ending in "…".
      assert(await p2.locator(".statusPill.error .pillText").evaluate((el) => el.scrollWidth <= el.clientWidth + 1
        && getComputedStyle(el).whiteSpace === "normal"), "the notice wraps");
      await p2.evaluate(() => document.activeElement?.blur());
      await sleep(300);
      assertEq(await p2.locator(".blockEditorCm").count(), 1, "the editor stays open on the long text");
      assertEq((await tree(alice2, pg.id))[0].content, "short", "the long text is not saved");
      await p2.locator(".blockEditorCm .cm-content").click();
      await p2.keyboard.press("ControlOrMeta+a");
      await p2.keyboard.insertText("short again");
      await notice.waitFor({ state: "detached" });
      await until(async () => (await tree(alice2, pg.id))[0].content === "short again", { what: "the shortened text saved" });
      await closeEditor(p2);
      assertNoProblems(p2);
    } finally {
      await p2.close();
    }
  });

  await step("notes: 'Linked from' is off until the setting turns it on, then opens the linking block; folding it is remembered", async () => {
    const target = await alice2.api("/api/pages", { method: "POST", body: { title: "Link target" } });
    await alice2.api(`/api/pages/${target.id}/ops`, { method: "POST", body: { client: "e2e", ops: [
      { op: "insert", id: "blown", parent: target.id, position: "a0", content: "the target's own note" }] } });
    const source = await alice2.api("/api/pages", { method: "POST", body: { title: "Link source" } });
    await alice2.api(`/api/pages/${source.id}/ops`, { method: "POST", body: { client: "e2e", ops: [
      { op: "insert", id: "blfiller", parent: source.id, position: "a0", content: "filler" },
      { op: "insert", id: "blsource", parent: source.id, position: "a1", content: `See [[${target.id}]] for more` }] } });
    const url = `${server.base}/?ws=${second.id}&page=${target.id}`;
    const p2 = await openPage(ctx, url);
    try {
      const panel = p2.locator(".backlinksPanel");
      // Off by default (Settings → Reading & editing › Notes › Linked from).
      await until(async () => (await p2.locator(".blockRowWrap").count()) > 0, { what: "the notes render" });
      assertEq(await panel.count(), 0, "the section is off until the account turns it on");
      await alice2.api("/api/prefs/profile", { method: "PATCH", body: { set: { backlinksVisible: true } } });
      await p2.goto(url);
      await panel.waitFor();
      assert((await panel.locator(".backlinksHead").innerText()).includes("Linked from 1 page"), "the head counts pages");
      const [own, box] = [await row(p2, "the target's own note").boundingBox(), await panel.boundingBox()];
      assert(box.y > own.y + own.height - 1, "the section sits under the notes");
      assertEq(await panel.locator(".backlinkPageTitle").innerText(), "Link source");
      assertEq(await panel.locator(".backlinkSnippet .blockRefChip").innerText(), "Link target", "the [[ref]] renders as a chip");
      await panel.locator(".backlinkItem").click();
      await until(async () => (await p2.locator('.blockRowWrap[data-block-id="blsource"] > .blockRow.focused').count()) === 1,
        { what: "the linking page opens with its block focused" });
      // Folded here, still folded after a reload.
      await p2.goto(url);
      await panel.waitFor();
      await panel.locator(".backlinksHead").click();
      // the entries fold away (a closing body stays, inert, until it has folded)
      await until(async () => (await panel.locator(".backlinkItem").count()) === 0, { what: "folding hides the entries" });
      await p2.reload();
      await panel.waitFor();
      assertEq(await panel.locator(".backlinksHead").getAttribute("aria-expanded"), "false", "the fold is remembered");
      await panel.locator(".backlinksHead").click();
      assertNoProblems(p2);
    } finally {
      await p2.close();
    }
  });

  await step("notes: Export… as an Obsidian vault downloads a zip", async () => {
    await page.click("button[aria-label='View']");
    await page.locator(".menuPopover .ctxMenuItem", { hasText: "Export…" }).click();
    const dialog = page.getByRole("dialog", { name: "Export", exact: true });
    await dialog.waitFor();
    await dialog.getByRole("button", { name: "Obsidian", exact: true }).click();
    await dialog.getByRole("button", { name: "Next", exact: true }).click();
    const download = page.waitForEvent("download", { timeout: 15000 });
    await dialog.getByRole("button", { name: "Export", exact: true }).click();
    const file = await download;
    assert(/-obsidian\.zip$/.test(file.suggestedFilename()), `vault zip name: ${file.suggestedFilename()}`);
    await dialog.getByRole("heading", { name: "Export ready", exact: true }).waitFor();
    assert((await dialog.innerText()).includes("Unzip it into a vault"), "what to do with the vault");
    await dialog.getByRole("button", { name: "Done", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    assertNoProblems(page);
  });

  await step("notes: the account menu lists both workspaces and switches", async () => {
    await page.click("button[aria-label='Account & settings']");
    await page.waitForSelector(".userPopover .wsItem");
    const names = await page.$$eval(".userPopover .wsItem .wsItemName", (els) => els.map((e) => e.textContent.trim()));
    assert(names.includes("Second") && names.includes("alice"), `workspaces listed: ${names.join(", ")}`);
    await page.locator(".userPopover .wsItem", { hasText: "alice" }).click();
    await page.waitForURL((u) => u.searchParams.get("ws") === alice.defaultWs, { timeout: 15000 });
    await page.waitForSelector(".folderNewBtn, .blockRow", { timeout: 15000 });
    assertNoProblems(page);
  });
  if (ctx) await ctx.close();

  await step("notes: Enter-as-a-line-break preference, in the default workspace: the two keys swap, and a list goes on on either", async () => {
    // The Enter key is an account preference: the profile's copy wins over this browser's.
    const { value: profile } = await alice.api("/api/prefs/profile");
    const ctxD = await alice.context(browser);
    try {
      await alice.api("/api/prefs/profile", { method: "PUT", body: { value: { ...(profile || {}), enterNewBlock: false } } });
      await ctxD.addInitScript(() => { try { localStorage.setItem("gamma-enter-new-block", "0"); } catch {} });
      const p = await openPage(ctxD, `${server.base}/?ws=${alice.defaultWs}`);
      const id = await newPageViaUi(p, "Default ws page");
      await p.keyboard.type("hello");
      await p.keyboard.press("Enter");
      await p.keyboard.type("there");
      await p.keyboard.press("Shift+Enter");
      await p.keyboard.type("- world");
      await p.keyboard.press("Enter");
      await p.keyboard.type("two");
      await p.keyboard.press("Shift+Enter");
      await p.keyboard.type("three");
      await closeEditor(p);
      await until(async () => same(await tree(alice, id), [
        { content: "hello\nthere", children: [] }, { content: "- world\n- two", children: [] }, { content: "- three", children: [] },
      ]), { what: "the line breaks and the blocks saved" });
      assertNoProblems(p);
    } finally {
      await ctxD.close();
      // Workers reuse Alice in later groups; Enter must keep its default meaning.
      await alice.api("/api/prefs/profile", { method: "PUT", body: { value: profile || {} } });
    }
  });

  await step("notes: a slow hover reaches the table's add strips and a small image's toolbar clears its grips", async () => {
    const doc = await alice2.api("/api/pages", { method: "POST", body: { title: "Hover targets" } });
    const up = await alice2.upload("/api/upload-image", PNG_1PX, "small.png", "image/png");
    const content = `| a | b |\n|---|---|\n| 1 | 2 |\n\nafter\n\n![|80](${up.url})`;
    await alice2.api("/api/blocks", { method: "POST", body: { parent_id: doc.id, content } });
    const context = await alice2.context(browser);
    try {
      const p = await openPage(context, `${server.base}/?ws=${second.id}&page=${doc.id}`);
      const table = p.locator(".mdTableEditable");
      await table.waitFor();
      for (const side of ["Col", "Row"]) {
        await table.hover();
        const add = table.locator(`.mdTableAdd${side}`);
        const r = await add.boundingBox();
        // Cross the gap, then the full width of the strip, a pixel at a time.
        for (let d = -3; d < (side === "Col" ? r.width : r.height) - 1; d++) {
          await p.mouse.move(r.x + (side === "Col" ? d : r.width / 2), r.y + (side === "Row" ? d : r.height / 2));
        }
        assert(await add.evaluate((el) => el.matches(":hover")), `Add ${side} stays reachable`);
      }
      await p.locator(".mdImgFrame").hover();
      const controls = p.locator(".mdImgTools .ctlBtn, .mdImgFrame .mdResizeGrip");
      assert(await controls.evaluateAll((buttons) => buttons.every((button) => {
        const r = button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      })), "the toolbar buttons and both grips take their own presses");
      assertNoProblems(p);
    } finally { await context.close(); }
  });

  await step("notes: images and tables are objects — a press selects, a drag lands between or inside blocks, right-click edits the source", async () => {
    const up = await alice2.upload("/api/upload-image", PNG_1PX, "dot4.png", "image/png");
    const table = "| a | b |\n|---|---|\n| 1 | two words |";
    const withTable = await alice2.api("/api/blocks", { method: "POST", body: { parent_id: pageId, content: `intro\n\n${table}\n\nafter` } });
    const withImage = await alice2.api("/api/blocks", { method: "POST", body: { parent_id: pageId, content: `![|200](${up.url})` } });
    const landing = await alice2.api("/api/blocks", { method: "POST", body: { parent_id: pageId, content: "para one\n\npara two" } });
    const ctxO = await alice2.context(browser);
    const p = await openPage(ctxO, `${server.base}/?ws=${second.id}&page=${pageId}`);
    const children = async () => (await alice2.api(`/api/blocks/${pageId}/subtree`)).block.children;
    const content = async (id) => (await children()).find((b) => b.id === id)?.content;
    const frameOf = (id, kind) => p.locator(`.blockRowWrap[data-block-id="${id}"] .mdObject-${kind}`);

    // A press on the frame's margin still opens the editor there (click to
    // source) — and in the editor the table stays a table.
    const tableFrame = frameOf(withTable.id, "table");
    await tableFrame.waitFor();
    // The page's pictures in first, and the press placed in the frame when it
    // is made: a picture that loaded after the box was read pushed the table
    // down under a press measured before. The left margin halfway down: the
    // corner handle is at the top left, the + strips along the right and the
    // bottom, and the paragraph below lies over the frame's bottom edge (its
    // negative margin), where a press is that paragraph's.
    await p.waitForFunction(() => [...document.images].every((img) => img.complete));
    const fb = await tableFrame.boundingBox();
    await tableFrame.click({ position: { x: 1, y: fb.height / 2 } });
    await p.waitForSelector(".blockEditorCm .cm-content", { timeout: 5000 });
    await p.locator(".blockEditorCm .cmTableWidget").waitFor();
    assertEq(await p.locator(".mdObjectSelected").count(), 0, "the margin press did not select the table");
    // A click on a cell of the editor's table closes the editor onto that
    // cell's field, the caret where the click was, as a click on the
    // rendered table's puts it.
    const drawnCell = await p.locator(".blockEditorCm .cmTableWidget td").nth(1).boundingBox();
    await p.mouse.click(drawnCell.x + drawnCell.width - 4, drawnCell.y + drawnCell.height / 2);
    await cellField(p).waitFor();
    assertEq(await p.locator(".blockEditorCm[data-block-id]").count(), 0, "the cell click closed the raw editor");
    assertEq(JSON.stringify(await cellState(p)), JSON.stringify(["two words", 9, 9]), "the clicked cell's field opened, the caret at the click");
    // A drag inside the field selects part of its text: the table's frame
    // around it does not start dragging the table instead.
    const field = await p.locator(".mdTableCellInput").boundingBox();
    const midY = field.y + field.height / 2;
    await p.mouse.move(field.x + 3, midY);
    await p.mouse.down();
    await p.mouse.move(field.x + field.width * 0.4, midY, { steps: 8 });
    await p.mouse.up();
    const [, selFrom, selTo] = await cellState(p);
    assert(selFrom === 0 && selTo > 0 && selTo < "two words".length, `a drag selected part of the cell's text (${selFrom}-${selTo})`);
    // The arrows walk the cells; each opens with its text selected, so ←
    // and → step on at once.
    for (const [key, text] of [["ArrowUp", "b"], ["ArrowLeft", "a"], ["ArrowDown", "1"]]) {
      await p.keyboard.press(key);
      await until(async () => (await cellState(p).catch(() => []))[0] === text, { what: `${key} moved to the cell "${text}"` });
    }
    assertEq(JSON.stringify(await cellState(p)), JSON.stringify(["1", 0, 1]), "the reached cell's text is selected");
    assertEq(await p.locator(".selTools").count(), 0, "the selection a cell opens with brings no toolbar");
    await p.keyboard.press("Escape");
    await p.locator(".mdTableCellInput").waitFor({ state: "detached" });
    // A click on the table's own body (a cell) edits the cell, not the source.
    await frameOf(withTable.id, "table").locator("td").first().click();
    await cellField(p).waitFor();
    assertEq(await p.locator(".blockEditorCm[data-block-id]").count(), 0, "a cell press never opens the raw editor");
    await p.keyboard.press("Escape");
    await p.locator(".mdTableCellInput").waitFor({ state: "detached" });
    // A mouse drag over the table's text selects it, as any text's: no
    // field opens, no editor, and the table does not move.
    const textEnd = (n) => p.evaluate(([id, n]) => {
      const cell = document.querySelectorAll(`.blockRowWrap[data-block-id="${id}"] .mdObject-table th, .blockRowWrap[data-block-id="${id}"] .mdObject-table td`)[n];
      const r = document.createRange();
      r.selectNodeContents(cell);
      const b = r.getBoundingClientRect();
      return { x: n ? b.right - 1 : b.left + 1, y: b.top + b.height / 2 };
    }, [withTable.id, n]);
    const [from, to] = [await textEnd(0), await textEnd(3)];
    await p.mouse.move(from.x, from.y);
    await p.mouse.down();
    await p.mouse.move(to.x, to.y, { steps: 10 });
    await p.mouse.up();
    const picked = await p.evaluate(() => window.getSelection().toString());
    assert(picked.includes("a") && picked.includes("two words"), `the drag selected the table's text (${JSON.stringify(picked)})`);
    assertEq(await p.locator(".mdTableCellInput, .blockEditorCm").count(), 0, "a drag opens no field and no editor");
    const kept = await content(withTable.id);
    assert(kept.startsWith("intro\n\n|") && kept.includes("two words") && kept.endsWith("|\n\nafter"), `the drag left the table where it was (${JSON.stringify(kept)})`);
    await p.evaluate(() => window.getSelection().removeAllRanges());

    // One HTML5 drag of an object frame: dragstart on it, dragover on the
    // target row ("top": its top edge → a new block above; "gap": between the
    // row's two paragraphs → inside the block), then drop + dragend.
    const dragTo = async (srcSel, targetId, where) => {
      await p.evaluate(([srcSel, targetId, where]) => {
        const src = document.querySelector(srcSel);
        const wrap = document.querySelector(`.blockRowWrap[data-block-id="${targetId}"]`);
        const row = wrap.querySelector(".blockRow");
        const dt = new DataTransfer();
        const fire = (el, type, x, y) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
        fire(src, "dragstart", 0, 0);
        const r = wrap.getBoundingClientRect();
        let y = r.top + 2;
        if (where === "gap") {
          const ps = wrap.querySelectorAll(".blockRendered > p");
          y = (ps[0].getBoundingClientRect().bottom + ps[1].getBoundingClientRect().top) / 2;
        }
        // Near the row's left edge: a sibling (further right nests under the row).
        fire(row, "dragover", r.left + 20, y);
        window.__e2eObj = { src, row, dt, x: r.left + 20, y };
      }, [srcSel, targetId, where]);
    };
    const release = () => p.evaluate(() => {
      const { src, row, dt, x, y } = window.__e2eObj;
      const fire = (el, type) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
      fire(row, "drop");
      fire(src, "dragend");
    });

    // The table to the landing row's top edge: a block of its own, right above it.
    await dragTo(`.blockRowWrap[data-block-id="${withTable.id}"] .mdObject-table`, landing.id, "top");
    await p.locator(".dropIndicator").waitFor({ timeout: 3000 }); // the between-blocks line shows before the drop
    await release();
    await until(async () => (await content(withTable.id)) === "intro\n\nafter", { what: "the table left its block, the blank lines closed up" });
    // Closing the raw editor above pretty-printed the table (formatTables).
    const sameTable = (c) => (c || "").replace(/[ -]+/g, "") === table.replace(/[ -]+/g, "");
    const kids = await children();
    const tableBlock = kids.find((b) => sameTable(b.content));
    assert(tableBlock, "the table is a block of its own");
    assertEq(kids[kids.indexOf(tableBlock) + 1]?.id, landing.id, "the new block sits right above the landing row");
    assertEq(await p.locator(".dropIndicator").count(), 0, "the line is gone after the drop");

    // The image into the gap between the landing block's two paragraphs.
    await dragTo(`.blockRowWrap[data-block-id="${withImage.id}"] .mdObject-image`, landing.id, "gap");
    await p.locator(".dropIndicatorInside").waitFor({ timeout: 3000 }); // the inside-block line shows in the gap
    await release();
    await until(async () => (await content(landing.id)) === `para one\n\n![|200](${up.url})\n\npara two`, { what: "the image landed between the paragraphs" });
    assertEq(await content(withImage.id), "", "its old block is empty");

    // Out of the block being edited, with a real mouse drag of the editor's
    // picture widget: back to the (now empty) block it came from.
    await frameOf(landing.id, "image").click({ button: "right", position: { x: 2, y: 2 } });
    await p.getByRole("menuitem", { name: "Edit markdown source" }).click();
    await p.waitForSelector(".blockEditorCm .cm-content", { timeout: 5000 });
    await p.keyboard.press("ControlOrMeta+End");
    const widget = p.locator(".blockEditorCm .cmImgWidget");
    await widget.waitFor();
    // First within the block being edited: onto the top of its first line —
    // the picture becomes the first paragraph (the editor's own drop, not
    // CodeMirror's paste-at-caret, so no copy is left behind).
    const imgMd = `![|200](${up.url})`;
    {
      const w0 = await widget.boundingBox();
      const l0 = await p.locator(".blockEditorCm .cm-line").first().boundingBox();
      await p.mouse.move(w0.x + w0.width / 2, w0.y + w0.height / 2);
      await p.mouse.down();
      await p.mouse.move(w0.x + w0.width / 2 + 6, w0.y + w0.height / 2 + 6);
      await p.mouse.move(l0.x + 30, l0.y + 2, { steps: 10 });
      await p.mouse.move(l0.x + 32, l0.y + 3);
      await p.locator(".dropIndicatorInside").waitFor({ timeout: 3000 });
      await p.mouse.up();
      await until(async () => (await content(landing.id)) === `${imgMd}\n\npara one\n\npara two`, { what: "the picture moved to the top of the block being edited, once" });
    }
    await p.keyboard.press("ControlOrMeta+End");
    await widget.waitFor();
    const wb = await widget.boundingBox();
    const tb = await p.locator(`.blockRowWrap[data-block-id="${withImage.id}"]`).boundingBox();
    await p.mouse.move(wb.x + wb.width / 2, wb.y + wb.height / 2);
    await p.mouse.down();
    await p.mouse.move(wb.x + wb.width / 2 + 6, wb.y + wb.height / 2 + 6);
    await p.mouse.move(tb.x + 20, tb.y + 3, { steps: 10 });
    await p.mouse.move(tb.x + 22, tb.y + 4); // the engine here sends no repeat dragover: nudge once
    await p.locator(".dropIndicator").waitFor({ timeout: 3000 });
    await p.mouse.up();
    await until(async () => (await content(landing.id)) === "para one\n\npara two", { what: "the picture dragged out of the block being edited" });
    const now = await children();
    const picBlock = now.find((b) => b.content === imgMd);
    assert(picBlock, "the picture is a block of its own");
    assertEq(now[now.indexOf(picBlock) + 1]?.id, withImage.id, "dropped on the row's top edge: right above it");
    await closeEditor(p).catch(() => {});

    // A press in the blank beside the centred picture opens the editor with
    // the caret right after it (the picture stays rendered there).
    const picFrame = frameOf(picBlock.id, "image");
    await picFrame.scrollIntoViewIfNeeded();
    const pb = await picFrame.boundingBox();
    await p.mouse.click(pb.x + pb.width + 60, pb.y + pb.height / 2);
    await p.waitForSelector(".blockEditorCm .cm-content", { timeout: 5000 });
    await p.locator(".blockEditorCm .cmImgWidget").waitFor();
    await p.keyboard.type("X");
    await closeEditor(p);
    await until(async () => (await content(picBlock.id)) === `${imgMd}X`, { what: "typed right after the picture" });

    // Double-clicking the picture zooms it (a click selects; the lightbox
    // closes on Escape); a press on it selects, and Delete removes it.
    const img = frameOf(picBlock.id, "image").locator("img.mdImg");
    await img.waitFor();
    await img.dblclick({ position: { x: 4, y: 190 } }); // the hover toolbar pill sits at the top
    await p.locator(".lightbox").waitFor();
    await p.keyboard.press("Escape");
    await p.locator(".lightbox").waitFor({ state: "detached" });
    await img.click({ position: { x: 4, y: 190 } });
    await p.waitForSelector(".mdObjectSelected");
    assertEq(await p.locator(".blockEditorCm").count(), 0, "pressing the picture selects it, no editor");
    await p.keyboard.press("Delete");
    await until(async () => (await content(picBlock.id)) === "X", { what: "Delete removed the selected image" });

    // Right-click → "Edit markdown source": the editor opens with the caret
    // inside the table, so its source shows; with the caret past its end the
    // table is a widget again, and that widget drags like the frame does.
    await frameOf(tableBlock.id, "table").click({ button: "right", position: { x: 2, y: 2 } });
    await p.getByRole("menuitem", { name: "Edit markdown source" }).click();
    await p.waitForSelector(".blockEditorCm .cm-content", { timeout: 5000 });
    assertEq(await p.locator(".blockEditorCm .cmTableWidget").count(), 0, "the source shows with the caret inside the table");
    assert((await p.$eval(".blockEditorCm .cm-content", (el) => el.textContent)).includes("| a"), "raw table text in the editor");
    await p.keyboard.press("ControlOrMeta+End");
    await p.locator(".blockEditorCm .cmTableWidget").waitFor();
    await dragTo(".blockEditorCm .cmTableWidget", landing.id, "top");
    await p.locator(".dropIndicator").waitFor({ timeout: 3000 }); // a drag from the editor's widget shows the line too
    await release();
    await until(async () => (await content(tableBlock.id)) === "", { what: "the table left the block being edited" });
    const after = await children();
    const moved = after.find((b) => sameTable(b.content));
    assertEq(after[after.indexOf(moved) + 1]?.id, landing.id, "dragged out of the editor into a new block above the landing row");
    await closeEditor(p);
    assertNoProblems(p);
    await ctxO.close();
  });

  // A table's cells hold what a note's text does, and the table keeps its
  // shape while they are edited: a picture sized in its cell writes the
  // size's pipe escaped (a bare one split the row into a third column), a
  // long address shows whole in the cell's field, which grows down at the
  // column's width, a picture pasted into the field goes in, math reads
  // \| as |x|, and the block's editor draws the table as the rendered view.
  await step("notes: a table's cells take pictures, long links and |x| math, and the table keeps its shape while edited", async () => {
    const ctxT = await alice2.context(browser);
    const p = await openPage(ctxT, `${server.base}/?ws=${second.id}`);
    await p.route("https://icons.duckduckgo.com/**", (route) => route.fulfill({ status: 404, body: "" }));
    await p.route("**/api/link-preview?**", (route) =>
      route.fulfill({ json: { url: new URL(route.request().url()).searchParams.get("url"), host: "example.org", title: null, author: null } }));
    try {
      const png = async (w, h) => Buffer.from(await p.evaluate(async ([w, h]) => {
        const canvas = Object.assign(document.createElement("canvas"), { width: w, height: h });
        canvas.getContext("2d").fillRect(0, 0, w, h);
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
        return btoa(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer())));
      }, [w, h]), "base64");
      const pic = await alice2.upload("/api/upload-image", await png(160, 120), "cell.png", "image/png");
      const link = `https://example.org/explore/${"a1b2c3d4".repeat(6)}?xsec_token=${"Z".repeat(60)}&xsec_source=pc_search`;
      const cellsPage = await alice2.api("/api/pages", { method: "POST", body: { title: "Table cells" } });
      const block = await alice2.api("/api/blocks", { method: "POST", body: { parent_id: cellsPage.id,
        content: `intro\n\n| link | picture |\n| --- | --- |\n| ![](${pic.url}) | $\\|x\\|$ |\n| ${link} | |` } });
      await p.goto(`${server.base}/?ws=${second.id}&page=${cellsPage.id}`);
      const content = async () => (await alice2.api(`/api/blocks/${cellsPage.id}/subtree`)).block.children[0].content;
      const cellsOf = (text, has) => text.split("\n").find((l) => l.includes(has)).split(/(?<!\\)\|/).length - 2;
      const wrap = p.locator(`.blockRowWrap[data-block-id="${block.id}"]`);
      const table = wrap.locator(".mdObject-table table");
      const cell = (n) => wrap.locator(".mdObject-table td").nth(n);
      const field = p.locator(".mdTableCellInput");
      await p.waitForFunction(() => [...document.querySelectorAll(".mdObject-table img.mdImg")].some((img) => img.complete && img.naturalWidth));
      const math = await cell(1).locator(".katex-html").textContent();
      assert(math.includes("x") && !math.includes("∥"), `the cell's $\\|x\\|$ reads |x| (${math})`);

      // The picture's grip sizes it in its cell, its size's pipe escaped.
      const ib = await cell(0).locator("img.mdImg").boundingBox();
      await p.mouse.move(ib.x + ib.width / 2, ib.y + ib.height / 2);
      const gb = await cell(0).locator(".mdResizeGrip.right").boundingBox();
      await p.mouse.move(gb.x + gb.width / 2, gb.y + gb.height / 2);
      await p.mouse.down();
      await p.mouse.move(gb.x - 30, gb.y + gb.height / 2, { steps: 6 });
      await p.mouse.up();
      await until(async () => /\| !\[\\\|\d+\]\(\/api\/uploads\//.test(await content()), { what: "the size written as ![\\|N](…) in its cell" });
      assertEq(cellsOf(await content(), "![\\|"), 2, "the picture's row keeps its two cells");

      // The long address's cell: the field draws it as the note's editor
      // does, a chip, and with the caret inside it its source whole, the
      // field growing right over the cells beside it to the note's edge,
      // then wrapping and growing down; the table keeps its width.
      const width = (await table.boundingBox()).width;
      const edge = await wrap.locator(".blockRendered").first().evaluate((el) => el.getBoundingClientRect().right);
      const lb = await cell(2).boundingBox();
      await cell(2).click({ position: { x: lb.width - 4, y: lb.height / 2 } }); // the row handle lies over its left edge
      await field.waitFor();
      assertEq((await cellState(p))[0], link, "the field holds the whole address");
      assertEq(await field.locator(".linkChip").count(), 1, "the address is a chip, as in the note's editor");
      await cellField(p).evaluate((el) => el.cmTile.root.view.dispatch({ selection: { anchor: 8 } }));
      await field.locator(".linkChip").waitFor({ state: "detached" });
      const fb = await field.boundingBox();
      assert(fb.width > lb.width && Math.abs(fb.x + fb.width - edge) <= 1 && fb.height > lb.height * 1.8,
        `the field reaches the note's edge and grows down (${fb.x}+${fb.width}×${fb.height} over ${lb.width}×${lb.height}, edge ${edge})`);
      assertEq((await table.boundingBox()).width, width, "the table keeps its width while the cell is edited");

      // Tab to the empty cell beside it; a pasted picture goes in at the caret.
      await p.keyboard.press("Tab");
      await until(async () => (await cellState(p).catch(() => []))[0] === "", { what: "Tab moved to the empty cell" });
      const shot = (await png(40, 30)).toString("base64");
      await p.evaluate((b64) => {
        const dt = new DataTransfer();
        dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], "shot.png", { type: "image/png" }));
        document.querySelector(".mdTableCellInput .cm-content")
          .dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      }, shot);
      await until(async () => /^!\[\]\(\/api\/uploads\/\w+\.png\)$/.test((await cellState(p))[0]), { what: "the pasted picture's markdown in the field" });
      await p.keyboard.press("Enter");
      await field.waitFor({ state: "detached" });
      await until(async () => { const row = (await content()).split("\n").find((l) => l.includes(link)); return /\| !\[\]\(\/api\/uploads\//.test(row); },
        { what: "the pasted picture saved in its cell" });
      assertEq(cellsOf(await content(), link), 2, "the address's row keeps its two cells");

      // The block's editor draws the table as the rendered view: as wide,
      // the address a chip, the pictures drawn.
      await p.waitForFunction((id) => [...document.querySelectorAll(`.blockRowWrap[data-block-id="${id}"] img.mdImg`)].every((img) => img.complete), block.id);
      const rendered = await table.boundingBox();
      await wrap.locator(".blockRendered > p", { hasText: "intro" }).click();
      const drawn = wrap.locator(".blockEditorCm .cmTableWidget table");
      await drawn.waitFor();
      await p.waitForFunction((id) => [...document.querySelectorAll(`.blockRowWrap[data-block-id="${id}"] .cmTableWidget img`)].every((img) => img.complete), block.id);
      const db = await drawn.boundingBox();
      assert(Math.abs(db.width - rendered.width) <= 1 && Math.abs(db.height - rendered.height) <= 1,
        `the editor's table is the rendered one's size (${db.width}×${db.height} vs ${rendered.width}×${rendered.height})`);
      assertEq(await wrap.locator(".cmTableWidget .linkChip").count(), 1, "the address is a chip in the editor's table");
      assertEq(await wrap.locator(".cmTableWidget img.mdImg").count(), 2, "and its pictures are pictures");
      await closeEditor(p);
      assertNoProblems(p);
    } finally {
      await ctxT.close();
    }
  });

  // A cell edits as the note's text does (TableCellField.jsx): the
  // selection toolbar over what is selected in it and the formatting keys;
  // and what was typed is kept when the next press lands on the note's own
  // text, which opens the note's editor over the table without the cell's
  // field ever losing the focus.
  await step("notes: a table cell edits like the note's text — the selection toolbar, Ctrl+B, and a press on the note's text keeps the typing", async () => {
    const ctxF = await alice2.context(browser);
    const p = await openPage(ctxF, `${server.base}/?ws=${second.id}`);
    try {
      const fmtPage = await alice2.api("/api/pages", { method: "POST", body: { title: "Cell formatting" } });
      const block = await alice2.api("/api/blocks", { method: "POST", body: { parent_id: fmtPage.id,
        content: "Schedule\n\n| day | hotel |\n| --- | --- |\n| D2 | Guanlan x2, 215 |" } });
      await p.goto(`${server.base}/?ws=${second.id}&page=${fmtPage.id}`);
      const content = async () => (await alice2.api(`/api/blocks/${fmtPage.id}/subtree`)).block.children[0].content;
      const wrap = p.locator(`.blockRowWrap[data-block-id="${block.id}"]`);
      const cell = wrap.locator(".mdObject-table td").nth(1);
      await cell.waitFor();
      const cb = await cell.boundingBox();
      await cell.click({ position: { x: cb.width - 4, y: cb.height / 2 } });
      await cellField(p).waitFor();
      // "215" selected: the toolbar comes over it, and its strikethrough
      // marks it with the focus staying in the cell.
      for (let i = 0; i < 3; i++) await p.keyboard.press("Shift+ArrowLeft");
      await p.locator(".selTools").waitFor();
      await p.locator('.selTools [data-command="block.strike"]').click();
      await until(async () => (await cellState(p))[0] === "Guanlan x2, ~~215~~", { what: "the toolbar's strikethrough marked the selection" });
      assert(await p.evaluate(() => !!document.activeElement?.closest(".mdTableCellInput")), "the toolbar kept the focus in the cell");
      await p.keyboard.press("Home");
      for (let i = 0; i < 7; i++) await p.keyboard.press("Shift+ArrowRight");
      await p.keyboard.press("ControlOrMeta+b");
      await until(async () => (await cellState(p))[0] === "**Guanlan** x2, ~~215~~", { what: "Ctrl+B bolded the selection" });
      // A press on the note's text above the table: its editor opens there
      // and the cell's typing is in the note.
      await p.keyboard.press("End");
      await p.keyboard.type(" booked");
      const typed = (await cellState(p))[0];
      assert(typed.startsWith("**Guanlan** x2, ~~215") && typed.includes(" booked"), `typed into the cell (${typed})`);
      await wrap.locator(".blockRendered p", { hasText: "Schedule" }).click();
      await p.locator(".blockEditorCm[data-block-id]").waitFor();
      await until(async () => (await content()).includes(`| ${typed} |`), { what: "the cell's edit saved as the note's editor opened" });
      await closeEditor(p);
      await sleep(400);
      assertEq(await cellField(p).count(), 0, "the cell's field does not come back as the editor closes");
      assertNoProblems(p);
    } finally {
      await ctxF.close();
    }
  });

  await step("notes: the object menu's Copy image — a PNG as it is, a JPEG as a PNG, an SVG as itself plus a PNG twice its size", async () => {
    const ctxC = await alice2.context(browser, { permissions: ["clipboard-read", "clipboard-write"] });
    const p = await openPage(ctxC, `${server.base}/?ws=${second.id}`);
    try {
      // A 40×30 JPEG, which the clipboard refuses as such.
      const jpeg = Buffer.from(await p.evaluate(async () => {
        const canvas = Object.assign(document.createElement("canvas"), { width: 40, height: 30 });
        canvas.getContext("2d").fillRect(0, 0, 40, 30);
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg"));
        return btoa(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer())));
      }), "base64");
      const png = await alice2.upload("/api/upload-image", PNG_1PX, "copy.png", "image/png");
      const jpg = await alice2.upload("/api/upload-image", jpeg, "copy.jpg", "image/jpeg");
      const svg = await alice2.upload("/api/upload-image", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="60" height="40"><rect width="60" height="40" fill="rgb(50, 100, 200)"/></svg>'), "copy.svg", "image/svg+xml");
      const block = await alice2.api("/api/blocks", { method: "POST", body: { parent_id: pageId, content: `![|100](${png.url})\n\n![|120](${jpg.url})\n\n![|120](${svg.url})` } });
      const withTable = await alice2.api("/api/blocks", { method: "POST", body: { parent_id: pageId, content: "| a |\n|---|\n| 1 |" } });
      await p.goto(`${server.base}/?ws=${second.id}&page=${pageId}`);
      const imgs = p.locator(`.blockRowWrap[data-block-id="${block.id}"] img.mdImg`);
      await until(async () => (await imgs.evaluateAll((els) => els.filter((el) => el.complete && el.naturalWidth > 0).length)) === 3, { what: "the three pictures load" });
      // The clipboard's one item: each type, an image as its pixel size.
      const clipboard = () => p.evaluate(async () => {
        const [item] = await navigator.clipboard.read();
        const out = {};
        for (const type of item.types) {
          const blob = await item.getType(type);
          out[type] = type === "image/png" ? await createImageBitmap(blob).then((b) => `${b.width}x${b.height}`) : await blob.text();
        }
        return out;
      });
      const copyNth = async (n) => {
        await p.evaluate(() => navigator.clipboard.writeText("before"));
        const box = await imgs.nth(n).boundingBox();
        await imgs.nth(n).click({ button: "right", position: { x: box.width / 2, y: box.height - 4 } }); // clear of the toolbar and the grips
        await p.getByRole("menuitem", { name: "Copy image", exact: true }).click();
        await until(async () => !(await clipboard())["text/plain"], { what: `picture ${n} reached the clipboard` });
        return clipboard();
      };
      assertEq(JSON.stringify(await copyNth(0)), JSON.stringify({ "image/png": "1x1" }), "a PNG keeps its own pixels, not its shown size");
      await p.getByText("Copied image", { exact: true }).waitFor();
      assertEq(JSON.stringify(await copyNth(1)), JSON.stringify({ "image/png": "40x30" }), "a JPEG becomes a PNG of the same size");
      const vector = await copyNth(2);
      assertEq(vector["image/png"], "240x160", "an SVG's PNG is twice its shown size");
      assert(/<svg[^>]* width="120" height="80"/.test(vector["image/svg+xml"]) && vector["image/svg+xml"].includes('viewBox="0 0 60 40"'),
        `the SVG at its shown size, scaled: ${vector["image/svg+xml"]}`);
      // A table has no picture to copy.
      await p.locator(`.blockRowWrap[data-block-id="${withTable.id}"] .mdObject-table`).click({ button: "right", position: { x: 2, y: 2 } });
      await p.getByRole("menuitem", { name: "Copy as markdown", exact: true }).waitFor();
      assertEq(await p.getByRole("menuitem", { name: "Copy image", exact: true }).count(), 0, "no Copy image on a table");
      await p.keyboard.press("Escape");
      assertNoProblems(p);
    } finally { await ctxC.close(); }
  });

  return { second, alice2, pageId };
}
