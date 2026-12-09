// What a computer agent's step unfolds to in the chat's transcript
// (chat/ChatTranscript.jsx, a chip with a `detail`: computerChat.js
// stepDetail), as Codex's and Claude Code's own apps show a step: a
// command drawn as a reply's code block is (its Copy with it), under it
// the folder it ran in, the shell a wrapper ran it through and its exit
// code or that it still runs, then its output as a terminal leaves it, in
// the box Gamma AI's raw calls unfold to: while it runs here what it printed
// so far, read as it comes (useLiveOutput), the box following its end while
// its reader is there and holding still while they read up in it; an
// edit's lines as a small diff (DiffBox). What the server cut says so.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { t } from "../../shared/i18n/i18n.js";
import { API, apiJson } from "../../shared/lib/utils";
import { CodeBlock } from "../../shared/ui/Widgets";
import DiffBox from "./DiffBox";
import { OUTPUT_POLL_MS, OUTPUT_WAIT_MS, scrolledToEnd } from "./computerChat.js";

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

// What a running command printed so far, read from `path` (computerChat
// outputPath) at once and every OUTPUT_POLL_MS while its detail is open: one
// read at a time, each given up after OUTPUT_WAIT_MS and tried again at the
// next tick, an answer after the detail folded or its command changed
// dropped. An answer that nothing runs there ends the reading and keeps what
// was read: the command ended (its step brings its own output), or its agent
// tells nothing as it runs. Null for no path, and until a read answers.
function useLiveOutput(path) {
  const [read, setRead] = useState(null); // {path, output, cut}
  useEffect(() => {
    if (!path) return undefined;
    let gone = false;
    let timer = 0;
    let asking = null;
    const next = async () => {
      asking = new AbortController();
      const giveUp = setTimeout(() => asking.abort(), OUTPUT_WAIT_MS);
      try {
        const got = await apiJson(`${API}${path}`, { signal: asking.signal });
        if (!got.running) return;
        if (!gone) setRead({ path, output: String(got.output || ""), cut: got.cut === true });
      } catch {
        // given up, or the server not reached: the next tick tries again
      } finally {
        clearTimeout(giveUp);
      }
      if (!gone) timer = setTimeout(next, OUTPUT_POLL_MS);
    };
    next();
    return () => { gone = true; clearTimeout(timer); asking?.abort(); };
  }, [path]);
  return read?.path === path ? read : null;
}

function RunDetail({ run }) {
  const { command, shell, cwd, exit, running, follow } = run;
  const live = useLiveOutput(follow);
  const output = live ? live.output : run.output;
  const cut = live ? live.cut : run.cut;
  const box = useRef(null);
  const atEnd = useRef(true); // the reader follows the tail until they scroll up
  // While it runs, what the box held when its reader scrolled up stays: its end moving on would slide
  // the lines they read away. Back at the end, it follows again.
  const [held, setHeld] = useState(null);
  const shown = running && held != null ? held : output;
  useLayoutEffect(() => {
    if (box.current && atEnd.current) box.current.scrollTop = box.current.scrollHeight;
  }, [shown]);
  const notes = [
    cwd ? t("In {path}", { path: cwd }) : "",
    shell ? t("Through {shell}", { shell }) : "",
    exit != null ? t("Exit code {code}", { code: exit }) : running ? t("Running…") : "",
  ].filter(Boolean);
  return (
    <div className="chatStepDetail">
      {command ? <CodeBlock code={command} lang={LANG[shell] || "bash"} /> : null}
      {notes.length ? <div className={`chatStepNote${exit ? " err" : ""}`}>{notes.join(" · ")}</div> : null}
      {shown ? (
        <>
          {cut ? <div className="chatStepNote">{t("Only the end of its output was kept.")}</div> : null}
          <pre ref={box} className="chatToolDetail chatStepOutput"
            onScroll={(e) => {
              atEnd.current = scrolledToEnd(e.currentTarget);
              setHeld((was) => (atEnd.current ? null : was ?? output));
            }}>{shown}</pre>
        </>
      ) : output === "" && !running ? <div className="chatStepNote">{t("No output.")}</div> : null}
    </div>
  );
}
