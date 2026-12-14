import { nativeHost } from "./host.js";

// iOS Safari and older web views can expose webkitdirectory yet return
// ordinary files. Their type filters can also grey out unknown note formats.
// New shells can describe each behavior independently.
function legacyMobilePicker(host, nav) {
  const ua = nav?.userAgent || "";
  return host?.platform === "android" || host?.platform === "ipad"
    // ui-allow pointer-kind: iPadOS desktop-mode Safari identifies as Macintosh with multiple touch points.
    || /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && nav.maxTouchPoints > 1);
}

export function canPickFolder(host = nativeHost(), nav = globalThis.navigator, input = document.createElement("input")) {
  return "webkitdirectory" in input && (host?.pickFolder ?? !legacyMobilePicker(host, nav));
}

export function canFilterExtensions(host = nativeHost(), nav = globalThis.navigator) {
  return host?.filterExtensions ?? !legacyMobilePicker(host, nav);
}

// The system file picker, opened from code. iOS Safari may not open it for
// an <input> outside the document, or may drop that input before its
// `change`; so the input joins the page, hidden, for the pick and leaves
// after it. `onPick(files)` runs when something was picked. `directory`
// picks a folder: its files, each with `webkitRelativePath` from the
// folder's name down (empty folders are not listed).
export function pickFiles({ accept = "", multiple = false, directory = false } = {}, onPick) {
  const input = document.createElement("input");
  if (directory && !canPickFolder(nativeHost(), globalThis.navigator, input)) return;
  input.type = "file";
  input.accept = accept;
  input.multiple = multiple;
  input.webkitdirectory = directory;
  input.hidden = true;
  input.addEventListener("change", () => {
    input.remove();
    if (!input.files?.length || (directory && !input.files[0].webkitRelativePath)) return;
    onPick(input.files);
  }, { once: true });
  input.addEventListener("cancel", () => input.remove(), { once: true });
  document.body.append(input);
  input.click();
}
