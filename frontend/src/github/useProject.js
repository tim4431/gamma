import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWorkspace } from "../shared/lib/utils.js";
import { endpoint, github } from "./api.js";

// Editing reads Gamma only. Check the branch tip (two small
// GitHub requests, including the repository identity) at most once every
// ten minutes while an owner's editor is visible. No incoming files here.
const CHECK_MS = 10 * 60 * 1000;
const PROJECT_MS = 60 * 1000;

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
        session.tip = { folder, head: detail.remote, checked: Date.now() };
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
    let live = true;
    async function check() {
      if (document.hidden || getCurrentWorkspace() !== session.ws) return;
      const tip = session.tip;
      if (tip?.folder === folder && Date.now() - tip.checked < CHECK_MS) {
        setIncoming(tip.head !== project.head);
        return;
      }
      try {
        const { head } = await github(path + "/head", {});
        if (!live || session.tip !== tip) return;
        session.tip = { folder, head, checked: Date.now() };
        setIncoming(head !== project.head);
      } catch {
        // The sync dialog reports connection errors when explicitly opened.
      }
    }
    const initial = setTimeout(check, 1200);
    const interval = setInterval(check, CHECK_MS);
    document.addEventListener("visibilitychange", check);
    return () => {
      live = false;
      clearTimeout(initial);
      clearInterval(interval);
      document.removeEventListener("visibilitychange", check);
    };
  }, [folder, hidden, session, path, project?.owner, project?.head]);

  return { project, incoming, error };
}
