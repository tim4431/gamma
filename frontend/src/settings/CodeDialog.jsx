// Signing in to a service with a code (OAuth's device flow, backend
// gamma/cloud_oauth.py DeviceSignIn): a cloud backup destination
// (BackupCloud.jsx) and the GitHub account (github/GitHubAccount.jsx). A
// code is asked for as the dialog opens (POST <endpoint>/connect with
// `body`), unless one already waits. One button copies it and opens the
// service's page, and the dialog asks the server (POST …/poll, at the
// service's interval) until the person says yes, which closes it, or no,
// or the code runs out, which say why and offer a new code. Closing it
// stops waiting (DELETE …/connect). `status` is the read those routes
// answer with too: {connected, pending: {user_code, verification_url,
// interval} | null, error}.
import React from "react";
import { apiJson, copyText, jsonInit } from "../shared/lib/utils";
import { t } from "../shared/i18n/i18n.js";
import { ExternalLinkIcon, XIcon } from "../shared/ui/Icons";
import { CopyField, DialogButtons, Field, SubDialog } from "./DialogKit";
import { FormNotice } from "./SettingsKit";

export default function CodeDialog({ title, company, lead, endpoint, body, status, onStatus, onClose, onConnected }) {
  const [error, setError] = React.useState("");
  const [asking, setAsking] = React.useState(false);
  const [copied, setCopied] = React.useState(false);
  const pending = status.pending;
  const before = React.useRef(status.connected_at); // connecting again: the old connection still answers `connected`

  async function start() {
    setAsking(true); setError(""); setCopied(false);
    try { onStatus(await apiJson(`${endpoint}/connect`, jsonInit("POST", body))); }
    catch (err) { setError(err.message); }
    finally { setAsking(false); }
  }
  React.useEffect(() => { if (!pending) start(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Ask the server at the service's interval, one request at a time, while
  // a code is shown. A yes closes the dialog; a no or an expired code shows why.
  const code = pending?.user_code;
  React.useEffect(() => {
    if (!code) return undefined;
    let stopped = false;
    let timer = 0;
    const ask = async () => {
      try {
        const value = await apiJson(`${endpoint}/poll`, jsonInit("POST"));
        if (stopped) return;
        onStatus(value);
        if (value.pending) {
          setError("");
          timer = setTimeout(ask, Math.max(2, value.pending.interval) * 1000);
        } else if (value.error) setError(value.error);
        else if (value.connected && value.connected_at !== before.current) onConnected(value);
        else setError(t("This code is no longer valid. Get a new one.")); // cancelled elsewhere, or the server restarted
      } catch (err) {
        if (stopped) return;
        setError(err.message);
        timer = setTimeout(ask, Math.max(2, pending.interval) * 1000);
      }
    };
    timer = setTimeout(ask, Math.max(2, pending.interval) * 1000);
    return () => { stopped = true; clearTimeout(timer); };
  }, [code]); // eslint-disable-line react-hooks/exhaustive-deps

  async function close() {
    if (pending) {
      try { onStatus(await apiJson(`${endpoint}/connect`, jsonInit("DELETE"))); } catch { /* it expires on its own */ }
    }
    onClose();
  }
  const where = (pending?.verification_url || "").replace(/^https?:\/\//, "");
  return (
    <SubDialog title={title} onClose={close}>
      <p className="settingsPaneHint">{lead}</p>
      {pending ? <>
        <Field group label={t("Your code")}>
          <CopyField label={t("Your code")} value={pending.user_code} action={t("Copy the code")} />
        </Field>
        <a className="uiBtn primary cloudOpenPage" href={pending.verification_url} target="_blank" rel="noopener noreferrer"
          onClick={() => { copyText(pending.user_code).then((ok) => setCopied(!!ok)); }}>
          {t("Copy the code and open {company}", { company })}<ExternalLinkIcon size={14} />
        </a>
        <ol className="oauthInstructions">
          <li>{copied ? t("The code is copied: paste it on {company}'s page.", { company })
            : t("Enter the code on {company}'s page ({where}).", { company, where })}</li>
          <li>{t("Choose your account and allow access. This closes by itself once {company} says yes.", { company })}</li>
        </ol>
        {error ? <div className="aiKeyCheck aiKeysError" role="status"><XIcon size={14} /> {error}</div>
          : <div className="aiKeyCheck" role="status"><span className="transferSpin inline" /> {t("Waiting for {company}…", { company })}</div>}
      </> : asking ? (
        <div className="aiKeyCheck" role="status"><span className="transferSpin inline" /> {t("Asking {company} for a code…", { company })}</div>
      ) : error ? <FormNotice>{error}</FormNotice> : null}
      <DialogButtons>
        {!pending && !asking && error ? (
          <button type="button" className="uiBtn primary" onClick={start}>{t("Get a new code")}</button>
        ) : null}
        <button type="button" className="uiBtn" onClick={close}>{t("Cancel")}</button>
      </DialogButtons>
    </SubDialog>
  );
}
