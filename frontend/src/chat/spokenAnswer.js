import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { gfm } from "micromark-extension-gfm";
import { math } from "micromark-extension-math";
import { normalizeChatMarkdown } from "../shared/lib/diagramMarkdown.js";
import { isSourceLink, parseGammaLink } from "../shared/model/gammaLinks.js";

// Parse the same Markdown as ChatMarkdown. Only prose goes to the audio
// model. In particular citation targets contain IDs and entire PDF quotes.
const syntax = { extensions: [gfm(), math()], mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()] };

function prose(node) {
  switch (node.type) {
    case "text": return node.value;
    case "link":
      if (isSourceLink(parseGammaLink(node.url)) || node.children[0]?.value === node.url) return "";
      break;
    case "paragraph":
    case "heading":
      return node.children.map(prose).join("") + "\n";
    case "table":
    case "footnoteDefinition":
    case "delete":
      return "";
    case "break":
    case "inlineMath":
    case "inlineCode":
      return " ";
  }
  // Fenced code, display math, HTML, images and definitions have no
  // children. Lists, emphasis and ordinary link labels keep their prose.
  return node.children?.map(prose).join("") || "";
}

export function spokenAnswer(answer) {
  const tree = fromMarkdown(normalizeChatMarkdown(answer.slice(0, 32000)), syntax);
  const text = prose(tree).replace(/\s+/g, " ").replace(/ +([,.!?，。？！])/g, "$1").trim();
  return text.slice(0, 2000).replace(/[\uD800-\uDBFF]$/, "");
}
