import React, { useState } from "react";
import { DialogButtons, SubDialog } from "../settings/DialogKit";
import { FormNotice, Row } from "../settings/SettingsKit";
import { t, tn } from "../shared/i18n/i18n.js";
import { apiJson, jsonInit } from "../shared/lib/utils";
import { base } from "./client";
import { extensionIcon } from "./ExtensionButton";
import { compareUrl, heldBack, reviewOf } from "./market";
import { Link } from "./MarketDetails";

// Several updates confirmed at once, installed one by one from exactly the
// commits listed. One that fails leaves the others alone.
export default function UpdateAll({ items: listed, host, close, edit }) {
  const [items] = useState(listed); // the list shrinks behind the dialog as packages update
  const [states, setStates] = useState({});
  const [running, setRunning] = useState(false);
  const set = (id, state) => setStates((prev) => ({ ...prev, [id]: state }));
  const waiting = items.filter((item) => !states[item.id]);

  async function run() {
    setRunning(true);
    for (const item of items) {
      set(item.id, { working: true });
      try {
        const preview = await apiJson(base + "/market/preview", jsonInit("POST", reviewOf(item.update)));
        const held = { changed: t("The installation changed. Check for updates again."),
          code: t("This version starts to run Python code on the server."),
          permission: t("This version asks for a new permission.") }[heldBack(item, preview)];
        if (!held) await host.manage("install", { token: preview.token });
        set(item.id, held ? { held } : { done: true });
      } catch (err) { set(item.id, { held: err.message }); }
    }
    setRunning(false);
  }

  return <SubDialog title={t("Update extensions")} className="marketInstall" onClose={() => { if (!running) close(); }} closeButton={!running}>
    <div className="setRows" role="list">
      {items.map((item) => {
        const { update, source } = item;
        const { working, done, held } = states[item.id] || {};
        return <Row key={item.id} role="listitem" icon={extensionIcon(item)} label={item.name}
          hint={<>{item.version && item.version !== update.version ? item.version + " → " : ""}{update.version}
            {" · "}<Link href={compareUrl(update.repository, source.commit, update.commit)}>{update.commit.slice(0, 8)}</Link>
            {held ? <span className="marketHeld">{held}</span> : null}</>}>
          <span className="setRowControls" role="status">
            {working ? t("Updating…") : done ? <span className="uiTag ok">{t("Updated")}</span>
              : held ? <button type="button" className="uiBtn sm" disabled={running} onClick={() => edit(reviewOf(update))}>{t("Review…")}</button> : null}
          </span>
        </Row>;
      })}
    </div>
    {waiting.length === items.length && <FormNotice tone="info">{t("Only install code you trust. Open extension views will reload, and an update may change saved data for everyone.")}</FormNotice>}
    <DialogButtons>
      {waiting.length === items.length ? <>
        <button type="button" className="uiBtn" onClick={close}>{t("Cancel")}</button>
        <button type="button" className="uiBtn primary" onClick={run}>{tn("Update {n} extension", "Update {n} extensions", items.length)}</button>
      </> : <button type="button" className="uiBtn primary" disabled={running} onClick={close}>{running ? t("Updating…") : t("Done")}</button>}
    </DialogButtons>
  </SubDialog>;
}
