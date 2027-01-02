// Traverse the displayed neighbours of a row or a temporary slot, across
// open folds, without walking Markdown, editors, menus or embedded notes.
// Both the toolbar and the drag preview need just the nearby rows.
export function* adjacentRows(list, edge, forward) {
  const walker = document.createTreeWalker(list, NodeFilter.SHOW_ELEMENT, (node) => {
    if (node.matches(".blockRowWrap, .subPagesPanel, .backlinksPanel")) return NodeFilter.FILTER_ACCEPT;
    return node.matches(".listMotion, .sortableBlockWrap, .blockFold, .collapseBody, .blockChildren")
      ? NodeFilter.FILTER_SKIP : NodeFilter.FILTER_REJECT;
  });
  walker.currentNode = edge.closest(".blockRowWrap") || edge;
  const step = () => forward ? walker.nextNode() : walker.previousNode();
  for (let row = step(); row; row = step()) yield row;
}
