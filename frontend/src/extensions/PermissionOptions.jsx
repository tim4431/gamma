// Options → Permissions of one package: the answers, which model its
// requests go to, and how many it made today with their tokens and cost.
import React, { useEffect, useState } from "react";
import { ModelMenuList } from "../ai/ModelMenu.jsx";
import { allModels, modelFor, modelName } from "../ai/aiModels.js";
import { modelChoiceLabel } from "../ai/modelMenu.js";
import { Row, Section, Toggle } from "../settings/SettingsKit";
import { t } from "../shared/i18n/i18n.js";
import { API, apiJson } from "../shared/lib/utils";
import { ActivityIcon, BotIcon } from "../shared/ui/Icons";
import { MenuSelect } from "../shared/ui/Menus";
import { costLabel, fmtTokens } from "../chat/tokenUsage.js";
import { permissionRow } from "./PermissionSheet";
import { unanswered } from "./permissions";

function ModelRow({ item, busy, save }) {
  const [info, setInfo] = useState(null);
  const [problem, setProblem] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    apiJson(API + "/ai/models", { signal: controller.signal }).then(setInfo)
      .catch((err) => { if (!controller.signal.aborted) setProblem(err.message); });
    return () => controller.abort();
  }, []);
  const picked = item.aiModel;
  const offered = (id) => info.models.some((model) => model.id === id);
  const gone = !!info && !!picked && !offered(picked);
  const models = allModels(info);
  const name = (role) => modelChoiceLabel(models.find((m) => m.id === modelFor(info, role)), models) || t("unavailable");
  const defaults = t("Chat — {chat} · Decisions — {decision}", { chat: name("chat"), decision: name("decision") });
  return <Row icon={BotIcon} label={t("Model")} className={gone ? "aiTaskMissing" : ""}
    hint={problem || (!info ? "" : !models.length ? t("Set up an AI model in Settings → AI first.")
      : gone ? t("This model is no longer offered. Using the model set for each task.")
        : picked ? t("This model handles all requests, including decisions.") : defaults)}>
    {info && (info.models.length > 0 || picked) ? <MenuSelect label={t("Model")} options={[]} disabled={busy}
      display={gone ? t("Choose…") : picked ? modelName(info, picked) : t("By task")}
      listbox={(at) => <ModelMenuList {...at} label={t("Model")} models={info.models} missing={info.missing} value={picked}
        onPick={(aiModel) => save({ aiModel })}
        follow={t("Use the model set for each task")} />} /> : null}
  </Row>;
}

// `save(changes)` stores them for this account. `reload` reads today's
// count again as the page opens.
export default function PermissionOptions({ item, busy, save, reload }) {
  useEffect(() => { reload(); }, [reload]);
  const open = unanswered(item);
  // The catalog's `aiToday`: the tokens, and the cost where its requests had
  // a price (the chat's costLabel, "~$0.02+" when some had none). An older
  // server sends `used` alone, and then neither line shows.
  const { used, input = null, output = null, cost = null, unpriced = 0 } = item.aiToday || {};
  const tokens = input === null && output === null ? ""
    : t("{input} in · {output} out", { input: fmtTokens(input), output: fmtTokens(output) });
  const spent = costLabel({ cost, unpriced });
  return <Section title={t("Permissions")}>
    {Object.keys(item.permissions).map((name) => <Toggle key={name} {...permissionRow(item, name)} checked={item.grants[name] === true} disabled={busy}
      tag={open.includes(name) ? <span className="uiTag warn">{t("New permission")}</span> : null}
      onChange={(on) => save({ grants: { [name]: on } })} />)}
    {item.grants.ai && <>
      <ModelRow item={item} busy={busy} save={save} />
      <Row icon={ActivityIcon} label={t("Requests today")} hint={t("Counted from midnight UTC")}>
        <span className="marketValue">{used}</span>
      </Row>
      {tokens ? <Row icon={ActivityIcon} label={t("Tokens today")} hint={t("As the AI provider reported them")}>
        <span className="marketValue">{tokens}</span>
      </Row> : null}
      {spent ? <Row icon={ActivityIcon} label={t("Cost today (estimate)")} hint={t("At the model's public price")}>
        <span className="marketValue">{spent}</span>
      </Row> : null}
    </>}
  </Section>;
}
