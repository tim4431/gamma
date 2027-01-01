import { useLayoutEffect, useState } from "react";

// Keep the call above the dock so moving or folding Chat leaves audio
// alone. Chat only publishes actions for the call's own conversation.
function createCall(owner) {
  let adapter = null;
  const listeners = new Set();
  return {
    owner,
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
  return { call, open, end };
}
