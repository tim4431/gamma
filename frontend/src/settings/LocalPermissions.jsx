// Local chat and Settings share the same rules and controls. Gamma's
// workspace tools belong to the account. Asking for more computer access
// still goes through the shell, and never has an unchecked Allow option.
import { useEffect, useRef, useState } from "react";
import { T, t } from "../shared/i18n/i18n.js";
import { IS_DESKTOP } from "../shared/lib/connector.js";
import { ShieldIcon, SlidersIcon } from "../shared/ui/Icons";
import { Chevron } from "../shared/ui/MotionWidgets";
import { askShellWatching } from "../vault/useVault.js";
import { patchLocalAgent, readLocalAgents } from "../chat/useLocalAgents.js";
import { countsLine, permissionCounts } from "../chat/toolCatalog.js";
import { AgentToolPicker, PermissionMenu } from "./AssistantTools";
import { Row } from "./SettingsKit";

export default function LocalPermissions({ agent, chat = false, onChanged }) {
  const [expanded, setExpanded] = useState(chat);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const watching = useRef(null);
  useEffect(() => () => watching.current?.stop(), []);
  const asking = agent.runs === "ask";
  const mine = agent.enabled && agent.mine;
  const rules = mine && agent.permissions;
  const runLabel = t("What {agent} may run", { agent: agent.label });
  const toolsLabel = t("Gamma tools for {agent}", { agent: agent.label });
  const codex = agent.name === "codex";
  const limited = codex ? T("Sandbox only") : T("No commands");
  const hint = codex
    ? asking ? t("Asks before going outside the sandbox") : t("Edits and runs commands inside the sandbox")
    : asking ? t("Edits files and asks before running commands") : t("Edits files in its directory");

  async function save(patch) {
    if (saving || !mine) return;
    setSaving(true);
    setError("");
    try {
      await patchLocalAgent(agent.name, patch);
      onChanged?.();
    } catch (err) {
      setError(t("Couldn’t save permissions. {message}", { message: err.message || String(err) }));
      readLocalAgents();
    } finally {
      setSaving(false);
    }
  }

  function changeRuns(next) {
    if (next === "off") return save({ runs: "never" });
    if (!IS_DESKTOP || !mine) return;
    watching.current?.stop();
    const runs = (listing) => listing?.agents?.find((a) => a.name === agent.name)?.runs;
    watching.current = askShellWatching("set-agent-runs", { agent: agent.name, ask: true },
      () => readLocalAgents().then(runs), () => agent.runs);
  }

  const computer = <Row icon={ShieldIcon} label={runLabel} hint={hint}>
    {mine && (IS_DESKTOP || asking) ? (
      <PermissionMenu label={runLabel} state={asking ? "ask" : "off"} states={["ask", "off"]}
        labels={{ ask: T("Ask first"), off: limited }}
        disabled={saving} onChange={changeRuns} />
    ) : <span className="uiTag">{asking ? t("Ask first") : t(limited)}</span>}
  </Row>;
  const picker = rules && expanded ? <>
    <AgentToolPicker kind="local" label={agent.label} rules={rules} disabled={saving}
      onPatch={(permissions) => save({ permissions })} />
    <div className="popoverHint">{t("Applies to your {agent} chats on this computer. File and command access is separate.", { agent: agent.label })}</div>
  </> : null;
  const failure = error ? <div className="chatApprovalError" role="alert">{error}</div> : null;

  if (chat) return <>
    <section className="chatSetSection">
      {failure}
      {computer}
      {!mine || (!IS_DESKTOP && !asking) ? <div className="popoverHint">{agent.lentBy
        ? t("The owner manages permissions for this agent.")
        : t("Enable requests in the Gamma desktop app on {computer}.", { computer: agent.where || t("this computer") })}</div> : null}
    </section>
    {rules ? <section className="chatSetSection" data-guide="chat.tools">
      <div className="popoverSection">{toolsLabel}</div>
      {picker}
    </section> : null}
  </>;
  return <>
    {computer}
    {rules ? <>
      <Row icon={SlidersIcon} label={toolsLabel} hint={countsLine(permissionCounts("local", rules))}>
        <button type="button" className="uiBtn sm" aria-expanded={expanded} aria-label={toolsLabel}
          onClick={() => setExpanded((v) => !v)}>{t("Customize")}<Chevron open={expanded} dir="right" /></button>
      </Row>
      {expanded ? <div className="localToolSettings">{picker}</div> : null}
    </> : null}
    {failure}
  </>;
}
