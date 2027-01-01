import { useLayoutEffect, useState } from "react";

// The call belongs to this signed-in workspace. Chat publishes the current
// conversation's adapter after each commit. Only the voice host subscribes,
// so a caption, a permission change or a meter tick never rerenders App.
function createCall(owner) {
  let adapter = null;
  const listeners = new Set();
  return {
    owner,
    readers: { mounted: new Map() },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot: () => adapter,
    publish(next) {
      adapter = next;
      for (const listener of listeners) listener();
    },
  };
}

export function useWorkspaceVoice(owner, enabled) {
  const [session, setSession] = useState(null);
  const call = enabled && session?.owner === owner ? session : null;
  useLayoutEffect(() => {
    if (session && !call) setSession(null);
  }, [call, session]);
  function open() {
    if (!enabled) return;
    if (call) call.show?.();
    else setSession((current) => current?.owner === owner ? current : createCall(owner));
  }
  function end() {
    setSession((current) => current === call ? null : current);
  }
  return { call, open, end, readers: call?.readers };
}
