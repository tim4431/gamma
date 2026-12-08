// What a computer agent's step unfolds to in the chat's transcript
// (chat/ChatTranscript.jsx, a chip with a `detail`: computerChat.js
// stepDetail), as Codex's and Claude Code's own apps show a step: a
// command drawn as a reply's code block is (its Copy with it), under it
// the folder it ran in, the shell a wrapper ran it through and its exit
// code or that it still runs, then its output as a terminal leaves it, in
// the box Gamma AI's raw calls unfold to, following its end as it grows
// while it is read there; an edit's lines as a small diff (DiffBox). What
// the server cut says so.
import { useLayoutEffect, useRef } from "react";
import { t } from "../../shared/i18n/i18n.js";
import { CodeBlock } from "../../shared/ui/Widgets";
import DiffBox from "./DiffBox";
import { scrolledToEnd } from "./computerChat.js";

// The highlighter's language of a shell's command line (bash where Gamma
// read no wrapper: what both agents run on macOS and Linux).
const LANG = { PowerShell: "powershell" };

export default function StepDetail({ detail }) {
  if (detail.diff != null) {
    const note = detail.whole ? t("What it wrote: the text it replaced is not shown.")
      : detail.cut ? t("Only the start of the change was kept.") : "";
    return (
      <div className="chatStepDetail">
        {note ? <div className="chatStepNote">{note}</div> : null}
        <DiffBox diff={detail.diff} files={false} />
      </div>
    );
  }
  return <RunDetail run={detail.run} />;
}

function RunDetail({ run }) {
  const { command, shell, cwd, exit, output, cut, running } = run;
  const box = useRef(null);
  const atEnd = useRef(true); // the reader follows the tail until they scroll up
  useLayoutEffect(() => {
    if (box.current && atEnd.current) box.current.scrollTop = box.current.scrollHeight;
  }, [output]);
  const notes = [
    cwd ? t("In {path}", { path: cwd }) : "",
    shell ? t("Through {shell}", { shell }) : "",
    exit != null ? t("Exit code {code}", { code: exit }) : running ? t("Running…") : "",
  ].filter(Boolean);
  return (
    <div className="chatStepDetail">
      {command ? <CodeBlock code={command} lang={LANG[shell] || "bash"} /> : null}
      {notes.length ? <div className={`chatStepNote${exit ? " err" : ""}`}>{notes.join(" · ")}</div> : null}
      {output ? (
        <>
          {cut ? <div className="chatStepNote">{t("Only the end of its output was kept.")}</div> : null}
          <pre ref={box} className="chatToolDetail chatStepOutput"
            onScroll={(e) => { atEnd.current = scrolledToEnd(e.currentTarget); }}>{output}</pre>
        </>
      ) : output === "" && !running ? <div className="chatStepNote">{t("No output.")}</div> : null}
    </div>
  );
}
