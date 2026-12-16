// The desktop app's tracking dialog over its window (desktop/main.js
// openTrackOverlay; main.jsx loads this module alone, a lazy boundary of its
// own outside the app's startup graph): explorer/TrackDialog.jsx and nothing
// else, on a transparent ground the window shows through. The account and
// the workspace every call carries are set first, as the app sets them
// (shared/lib/utils.js), the window's theme put on (`theme`), then the link
// read; a link still choosing its first files is a fresh one, whose Cancel
// removes it. However it closes, the shell is told (`track-done`, passed on
// by desktop/preload.js, with `outcome` "refused" for a Cancel the server
// refused, which only words the bar), and reads what became of the link
// itself: a
// render that throws tells it too, so a broken dialog never leaves an empty
// view over the window.
import React from "react";
import ReactDOM from "react-dom/client";
import { t } from "../shared/i18n/i18n.js";
import { API, apiJson, setCurrentWorkspace, setExpectedUser } from "../shared/lib/utils.js";
import { THEMES, applyTheme, resolveTheme } from "../app/theme.js";
import { SubDialog } from "../settings/DialogKit.jsx";
import TrackDialog from "./TrackDialog.jsx";

export const trackDone = (linkId, outcome = "") => window.postMessage({ source: "gamma-app", type: "track-done", link: linkId, outcome }, window.location.origin);

class Closes extends React.Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error) {
    console.error("Choose files could not be shown", error);
    this.props.onError();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

export async function renderTrackDialog(linkId, params, sessionRead) {
  const session = await (sessionRead || Promise.resolve(null)).catch(() => null);
  setExpectedUser(session?.user);
  setCurrentWorkspace(params.get("ws") || session?.default_workspace || "");
  if (THEMES.includes(params.get("theme"))) applyTheme(resolveTheme(params.get("theme")));
  const done = () => trackDone(linkId);
  let dialog;
  try {
    const link = await apiJson(`${API}/folder-links/${encodeURIComponent(linkId)}`);
    dialog = <TrackDialog link={link} fresh={!!link.choosing} tick={params.get("tick") || ""} overlay
      onSaved={done} onCancelled={(gone) => trackDone(linkId, gone === false ? "refused" : "")} onClose={done} />;
  } catch (err) {
    dialog = (
      <SubDialog title={t("Choose files")} onClose={done}>
        <p>{t("Could not open Choose files…: {message}", { message: err.message || err })}</p>
      </SubDialog>
    );
  }
  ReactDOM.createRoot(document.getElementById("root")).render(
    <React.StrictMode><Closes onError={done}>{dialog}</Closes></React.StrictMode>,
  );
}
