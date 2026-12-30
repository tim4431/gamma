import React, { createContext, useContext, useLayoutEffect, useState } from "react";
import { extensionUI } from "./ExtensionUI";
import ActionForm, { Form, ScheduleForm } from "./ActionForm";

const Drafts = createContext(null);

// Only the preview hands off drafts to a new module. A keyed hook lets
// authors opt in without guessing which hooks match after a source edit.
export function DraftProvider({ drafts, id, children }) {
  const [values] = useState(() => drafts ? drafts.get(id) || new Map() : null);
  useLayoutEffect(() => {
    if (!drafts) return undefined;
    drafts.set(id, values);
    return () => drafts.delete(id);
  }, [drafts, id, values]);
  return <Drafts.Provider value={values}>{children}</Drafts.Provider>;
}

function useDraft(key, initial) {
  const values = useContext(Drafts);
  const state = useState(() => values?.has(key) ? values.get(key) : typeof initial === "function" ? initial() : initial);
  const [value] = state;
  useLayoutEffect(() => { values?.set(key, value); }, [values, key, value]);
  return state;
}

export const ui = Object.freeze({ ...extensionUI, ActionForm, Form, ScheduleForm, useDraft });
