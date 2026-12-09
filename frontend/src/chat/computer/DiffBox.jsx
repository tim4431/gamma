// A unified diff drawn a row a line (computerChat.js diffRows): the lines
// taken out struck, the lines put in tinted, a file's or a hunk's head
// muted. What an ask's card shows of a change (ApprovalCard.jsx AskCard)
// and what an edit's step unfolds to (StepDetail.jsx); `files` false for
// one file's rows, which name no file. Nothing for no rows.
import { forwardRef } from "react";
import { diffRows } from "./computerChat.js";

const DiffBox = forwardRef(function DiffBox({ diff, files = true, onScroll }, ref) {
  const rows = diffRows(diff, files);
  if (!rows.length) return null;
  return (
    <div ref={ref} className="chatApprovalDiff chatAskDiff" onScroll={onScroll}>
      {rows.map((row, i) => (row.kind === "del" ? <del key={i}>{row.text}</del>
        : row.kind === "ins" ? <ins key={i}>{row.text}</ins>
        : <span key={i} className={row.kind === "head" ? "chatAskDiffHead" : undefined}>{row.text}</span>))}
    </div>
  );
});

export default DiffBox;
