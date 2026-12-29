// The library as a package reads it (gamma.workspace.papers). The shape is
// the extension API's own, so what a page stores can still change.
import { libraryDocument, isLibraryPdf } from "../documents/library.js";
import { pageDocument, sourceAddress } from "../documents/pageDocument.js";
import { givenFirst, libraryTree, pageBlocksOf } from "../library/libraryUtils.js";

const text = (value) => (typeof value === "string" || typeof value === "number" ? String(value).trim() : "");

export function libraryPages(listing) {
  const rows = (listing.children || []).map((page) => ({ ...page, _parentPage: page.parent || "" }));
  return pageBlocksOf(rows, libraryTree(listing)).map((page) => ({
    id: page.id, title: page.content, folders: page._folderChips.map((folder) => folder.name),
  }));
}

// `listing`: GET /blocks/root/children. A paper is a page with a record or
// with a PDF of its own. Plain notes and files read in place are left out.
export function libraryPapers(listing) {
  const rows = (listing.children || []).map((page) => ({ ...page, _parentPage: page.parent || "" }));
  return pageBlocksOf(rows, libraryTree(listing)).flatMap((page, i) => {
    const meta = rows[i].properties?.meta || {};
    if (!libraryDocument(rows[i]) || !(text(meta.title) || isLibraryPdf(rows[i]))) return [];
    return [{
      id: page.id, title: text(meta.title) || page.content,
      authors: (Array.isArray(meta.authors) ? meta.authors : []).map((name) => givenFirst(text(name))).filter(Boolean),
      year: text(meta.year), doi: text(meta.doi), arxivId: text(meta.arxiv_id), url: sourceAddress(pageDocument(rows[i])),
      folders: page._folderChips.map((folder) => folder.name), added: page._createdAt,
    }];
  });
}
