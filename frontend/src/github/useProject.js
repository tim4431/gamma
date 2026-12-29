import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWorkspace } from "../shared/lib/utils.js";
import { endpoint, github } from "./api.js";
import { watchBranch } from "./branchChecks.js";

const PROJECT_MS = 60 * 1000;
const tipOf = ({ folder, branch }) => folder + " " + branch;

export function useProject(folder, session, hash, hidden) {
  const path = endpoint(folder);
  const [project, setProject] = useState(null);
  const [error, setError] = useState("");
  const [incoming, setIncoming] = useState(false);
  const version = useRef(0);
  const load = useCallback(async (since = "") => {
    const id = ++version.current;
    try {
      const info = await github(since ? path + "?since=" + since : path);
      if (id !== version.current) return;
      setError("");
      if (!info.unchanged) setProject(info);
    } catch (err) {
      if (!since && id === version.current) setError(err.message);
    }
  }, [path]);

  useEffect(() => {
    const changed = ({ detail }) => {
      if (detail.folder !== folder) return;
      version.current++;
      setError("");
      setProject(detail);
      if (detail.remote) {
        setIncoming(detail.remote !== detail.head);
        session.tips.set(tipOf(detail), { head: detail.remote, checked: Date.now() });
      }
    };
    load();
    window.addEventListener("gamma-github-changed", changed);
    return () => {
      version.current++;
      window.removeEventListener("gamma-github-changed", changed);
    };
  }, [hash, folder, session, load]);

  // Only the open file has a live page socket. Refresh the folder list
  // and change count after other editors save, without polling GitHub.
  const revision = project?.revision;
  useEffect(() => {
    if (hidden || !revision) return undefined;
    const refresh = () => {
      if (!document.hidden && getCurrentWorkspace() === session.ws) load(revision);
    };
    const interval = setInterval(refresh, PROJECT_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [hidden, load, revision, session.ws]);

  useEffect(() => {
    if (!project?.owner || hidden) return undefined;
    let stop;
    function follow() {
      stop?.();
      if (document.hidden || getCurrentWorkspace() !== session.ws) return;
      stop = watchBranch(session.tips, tipOf(project), () => github(path + "/head", {}),
        (head) => setIncoming(head !== project.head));
    }
    follow();
    document.addEventListener("visibilitychange", follow);
    return () => {
      stop?.();
      document.removeEventListener("visibilitychange", follow);
    };
  }, [folder, hidden, session, path, project?.owner, project?.head, project?.branch]);

  return { project, incoming, error };
}
