// Plain text of a rendered element tree (link labels arrive as React
// children). Shared by the note renderer and the chat's link card. A
// formula (shared/ui/Formula.js, one element with no children) reads as its
// source between dollars.
export function textOf(children) {
  if (children == null) return "";
  if (typeof children === "string" || typeof children === "number") return String(children);
  if (Array.isArray(children)) return children.map(textOf).join("");
  const formula = children.props?.node?.tagName === "gamma-formula" ? children.props.node.properties : null;
  if (formula) return formula.display ? `$$${formula.tex}$$` : `$${formula.tex}$`;
  if (children.props?.children != null) return textOf(children.props.children);
  return "";
}
