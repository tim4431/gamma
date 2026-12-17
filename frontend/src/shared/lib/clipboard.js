// Copying text to the clipboard, free of the rest of utils.js so the modules
// that draw a copy button (editor/codeHighlight.js) load in node's tests too;
// shared/lib/utils.js re-exports both.
//
// navigator.clipboard exists only in secure contexts (https / localhost); Gamma
// is typically reached over plain-HTTP LAN, so every copy needs the legacy
// hidden-textarea + execCommand fallback.

// `plain` with other flavours beside it ({type: data}: text/html for Word
// and PowerPoint, Gamma's own blocks, editor/blockClipboard.js), written at
// once, in the gesture: into `dataTransfer` when the browser's own copy event
// is being handled (Edit ▸ Copy), else through a hidden textarea whose
// execCommand("copy") fires a copy event that takes them. Only a copy event
// writes a type of its own (the async clipboard takes text, html and
// images); it works over plain HTTP, in every engine, inside a keydown or a
// click. The textarea carries data-gamma-copy, so a copy listener knows the
// event for its own. True when the clipboard took it.
export function copyFlavours(plain, flavours = {}, dataTransfer = null) {
  const put = (dt) => {
    dt.setData("text/plain", plain);
    for (const [type, data] of Object.entries(flavours)) if (data) dt.setData(type, data);
  };
  if (dataTransfer) {
    put(dataTransfer);
    return true;
  }
  const ta = document.createElement("textarea");
  ta.value = plain;
  ta.setAttribute("readonly", "");
  ta.setAttribute("data-gamma-copy", "");
  ta.style.cssText = "position:fixed;top:0;left:0;width:2em;height:2em;opacity:0";
  const active = document.activeElement;
  document.body.appendChild(ta);
  ta.addEventListener("copy", (e) => {
    e.preventDefault();
    put(e.clipboardData);
  });
  ta.select();
  ta.setSelectionRange(0, plain.length); // iOS Safari ignores select()
  let ok = false;
  try { ok = document.execCommand("copy"); } catch {}
  ta.remove();
  try { active?.focus?.(); } catch {}
  return ok;
}

// Copy plain text; resolves true when the text made it to the clipboard.
export async function copyText(text) {
  const plain = text || "";
  if (window.isSecureContext && navigator.clipboard?.writeText) {
    try { await navigator.clipboard.writeText(plain); return true; } catch {}
  }
  return copyFlavours(plain);
}
