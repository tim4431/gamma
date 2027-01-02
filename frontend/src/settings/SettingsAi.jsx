// Settings → AI › Models: the connections that supply the models first
// (a card each, ConnectionCard.jsx; before the first one, every way to
// connect as tiles), then what each task uses (any connection's model: the
// account's roles, ai/useAiModels.js), the browser's Voice settings and,
// for admins, the shared connections. The preceding pane, Local agents
// (SettingsAgents.jsx), shows agents on the account's computers, if any.
// The account's own list, its Test and plan results live in App.jsx (the
// aiKeys* group), its connect dialog in useProviderEditor
// (providerEditor.js) and ProviderForm.jsx — these components only render
// them; the server's shared entries appear among a member's as read-only
// cards. Token usage is SettingsAiUsage.jsx.
// SharedAiProviderSettings is the admins' list of those shared entries
// (/api/admin/ai-providers), the same cards and the same form through the
// same hook over its own state; an admin's Connections hold their own
// alone, each shared entry said once, where it is edited.
import React from "react";
import { API, apiJson } from "../shared/lib/utils";
import { MenuSelect } from "../shared/ui/Menus";
import { VOICE_ENGINES, voiceEngines } from "../chat/voiceEngines.js";
import { LIVE_RATES } from "../chat/liveUsage.js";
import { fmtPrice } from "../chat/tokenUsage.js";
import { Section, Empty, FormNotice, Row, Toggle } from "./SettingsKit";
import { SubDialog } from "./DialogKit";
import { UnitInput } from "./SettingsPaneKit";
import { SECTION_PREFS } from "./sectionPrefs.js";
import { useSettingsRead } from "./settingsReads.js";
import { useSettingsNav } from "./settingsNav.js";
import { useProviderEditor } from "./providerEditor.js";
import { ProviderForm, ServiceTiles } from "./ProviderForm.jsx";
import { GeminiPlan } from "./SettingsAgents.jsx";
import { ConnectionCard } from "./ConnectionCard.jsx";
import { serviceSections } from "./aiServices.js";
import { ActivityIcon, BranchIcon, ChevronRightIcon, GlobeIcon, KeyIcon, LanguagesIcon, MicIcon, PaperIcon, PenIcon, PlusIcon,
  RefreshIcon, SparklesIcon, UserIcon, UsersIcon, VoiceIcon } from "../shared/ui/Icons";
import { allModels, connectionsInUse, modelName, roleStatus, taskRow } from "../ai/aiModels.js";
import { TaskModelMenu } from "../ai/ModelMenu.jsx";
import { ChatModels } from "./ChatModels.jsx";
import { T, getLocale, t } from "../shared/i18n/i18n.js";

// Spoken languages for dictation, voice mode and recordings, by native name.
const DICTATION_LANGS = [
  ["en", t("English")], ["zh", "中文"], ["ja", "日本語"], ["ko", "한국어"],
  ["de", t("Deutsch")], ["fr", t("Français")], ["es", t("Español")], ["pt", t("Português")],
  ["it", t("Italiano")], ["ru", "Русский"], ["hi", "हिन्दी"], ["ar", "العربية"],
];

// The allowance is stored in tokens but set in millions: a real daily
// budget runs to eight or nine digits, which no longer reads as a number
// in a settings box. The backend's ceiling is 1e9 tokens = 1000 M.
const ALLOWANCE_M = 1_000_000;
const ALLOWANCE_MAX_M = 1000;
const inMillions = (tokens) => String(Math.max(0, Number(tokens) || 0) / ALLOWANCE_M);

// Settings → AI → Models › Shared with everyone (admins): connections every
// account on the server may use next to its own (backend
// gamma/ai_settings.py). An API key, write-only like an account's, or a
// ChatGPT subscription signed in here (its e-mail shown to admins only),
// each saying who may use it (every account, guests too, or the accounts
// named). The allowance rows meter them per account per day. The list is
// the pane's read of /api/admin/ai-providers (settingsReads.js), kept while
// the dialog is open; a sign-in's plan windows are read as the list comes
// in and again after a save (a sign-in made again). `health` is App's login
// check by connection id, which covers a shared entry the admin's tasks use
// (`server:<id>`, the same id here), so its card shows the failure;
// `onSaved` hears a change (the account's list and model menus read again),
// `onPassed(id)` a passing Test (the chat's warning strip for it goes).
export function SharedAiProviderSettings({ setStatus, confirm, health = null, onSaved, onPassed }) {
  const base = `${API}/admin/ai-providers`;
  const { data: info, error: readError, set: setInfo } = useSettingsRead("/admin/ai-providers");
  const [ownError, setLoadError] = React.useState("");
  const loadError = ownError || (!info ? readError : "");
  const [tests, setTests] = React.useState({});
  const [usage, setUsage] = React.useState({});
  // The quota entries whose plan was asked for since the last save.
  const asked = React.useRef(new Set());
  const editor = useProviderEditor({ info, setInfo, base, shared: true,
    onSaved: () => { asked.current.clear(); setStatus?.(t("Shared connection saved.")); onSaved?.(); },
    onConnected: (entry) => test(entry) });
  // `toolsModel`: check that model for tools instead (its chip), then read
  // the list again for the verdict.
  async function test(p, toolsModel = "") {
    setTests((prev) => ({ ...prev, [p.id]: { busy: true } }));
    let result;
    try {
      result = await apiJson(`${API}/ai/providers/${encodeURIComponent(p.id)}/test`, toolsModel ? {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tools_model: toolsModel }),
      } : { method: "POST" });
    } catch (err) {
      result = { ok: false, error: err.message };
    }
    setTests((prev) => ({ ...prev, [p.id]: result }));
    if (result.ok) onPassed?.(p.id);
    if (result.tools) {
      try { setInfo(await apiJson(base)); } catch (err) { setLoadError(err.message); }
    }
  }
  // A shared sign-in's subscription windows, read once per entry as the
  // list comes in (and again after a save), as App reads the account's own.
  React.useEffect(() => {
    for (const p of info?.providers || []) {
      if (!p.quota || asked.current.has(p.id)) continue;
      asked.current.add(p.id);
      setUsage((prev) => ({ ...prev, [p.id]: { busy: true } }));
      apiJson(`${API}/ai/providers/${encodeURIComponent(p.id)}/usage`, { method: "POST" })
        .catch((err) => ({ available: false, reason: err.message }))
        .then((result) => setUsage((prev) => ({ ...prev, [p.id]: result })));
    }
  }, [info]);
  const run = async (call) => {
    try { setInfo(await call()); onSaved?.(); } catch (err) { setLoadError(err.message); }
  };
  function remove(p) {
    confirm({
      title: T("Remove shared connection"),
      message: t("Remove the \"{protocol}\" connection? Every account using it loses its models. This cannot be undone.", { protocol: p.label || p.protocol }),
      confirmLabel: t("Remove"),
      danger: true,
      onConfirm: () => run(() => apiJson(`${base}/${encodeURIComponent(p.id)}`, { method: "DELETE" })),
    });
  }
  // The shared allowance: tokens per account (or guest) per rolling 24 h on
  // the shared entries, 0 = unlimited (docs/dev/guests.md). The box counts
  // in millions, the API in tokens. Only the changed field is sent; an
  // invalid or out-of-range entry snaps back to the stored value.
  async function commitAllowance(key, raw) {
    const m = Number(String(raw).trim() || NaN);
    if (!Number.isFinite(m) || m < 0 || m > ALLOWANCE_MAX_M) return;
    const n = Math.round(m * ALLOWANCE_M);
    if (n === (info?.allowance?.[key] ?? 0)) return;
    try {
      setInfo(await apiJson(base, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ allowance: { [key]: n } }),
      }));
      setStatus?.(t("Shared AI allowance saved."));
    } catch (err) { setLoadError(err.message); }
  }
  const providers = info?.providers || [];
  const form = editor.aiKeysForm;
  return <>
    <Section title={t("Shared with everyone")} tag={<span className="uiTag admin">{t("admin")}</span>} density="media" action={info ? (
      <button className="uiBtn sm" onClick={() => editor.startAdd("openai")}><PlusIcon size={14} />{t("Add shared connection")}</button>
    ) : null}>
      {!info && !loadError ? <Empty icon={KeyIcon} loading>{t("Loading…")}</Empty> : null}
      {info && !providers.length ? (
        <Empty icon={UsersIcon}>
          <span>{t("Nothing shared yet")}</span>
          <span className="settingDesc">{t("Each account uses its own connections")}</span>
        </Empty>
      ) : null}
      {providers.map((provider) => (
        <ConnectionCard key={provider.id} provider={{ ...provider, shared: false }} oauth={editor.isOauthProto(provider.protocol)}
          protocol={editor.aiProtocolOf(provider.protocol)} access={provider.access} test={tests[provider.id]}
          health={health?.[provider.id] || null} usage={usage[provider.id]}
          onTest={() => test(provider)} onEdit={() => editor.startEdit(provider)}
          onFix={(open) => editor.startEdit(provider, { open })} onCheckModel={(model) => test(provider, model)}
          onRemove={() => remove(provider)} removeLabel={t("Remove shared connection…")} />
      ))}
      {info && providers.length ? <>
        <Row icon={ActivityIcon} label={t("Allowance per account")} hint={t("Tokens a day on the shared connections; 0 = unlimited")}
          title={t("Input and output tokens each account may spend through the shared connections in any 24 hours, as the providers report them. An account's own connections are never counted.")}>
          <UnitInput unit={t("M tokens")} min={0} max={ALLOWANCE_MAX_M} step="any" label={t("Allowance per account")}
            value={inMillions(info.allowance?.accounts)} onCommit={(raw) => commitAllowance("accounts", raw)} />
        </Row>
        <Row icon={UserIcon} label={t("Allowance per guest")} hint={t("Tokens a day for each guest; 0 = unlimited")}
          title={t("The same allowance for guest accounts, on the shared connections whose access admits guests. Guest accounts are open to anyone who can reach this server.")}>
          <UnitInput unit={t("M tokens")} min={0} max={ALLOWANCE_MAX_M} step="any" label={t("Allowance per guest")}
            value={inMillions(info.allowance?.guests)} onCommit={(raw) => commitAllowance("guests", raw)} />
        </Row>
      </> : null}
      {loadError ? <FormNotice>{loadError}</FormNotice> : null}
    </Section>
    {form ? (
      <SubDialog draft={form} title={form.id && !form.fresh ? t("Edit shared connection") : t("Connect a shared AI service")}
        onClose={editor.close}>
        <ProviderForm value={editor} onCancel={editor.close} />
      </SubDialog>
    ) : null}
  </>;
}

// Speech to text goes through a connection that transcribes (an OpenAI
// key, gamma/ai_settings.transcriber_for), named when the server says which.
function speechHint(info) {
  if (!info) return "";
  if (info.transcriber) return t("Through {connection}", { connection: info.transcriber.provider_name });
  return info.transcribe ? t("Through your OpenAI connection")
    : t("Needs an OpenAI connection: none transcribes");
}

// Translation's pick, which its row says in the line under its name (the
// row's control leads to where it is set, so it names no model): the model
// or service with its connection and billing, or the words every task
// following Chat has (roleStatus) with the model that is; "" leaves the
// line to taskRow (the warning while the pick is no longer offered).
function translatePick(info) {
  const r = info?.roles?.translate;
  const model = modelName(info, r?.model);
  if (!model) return "";
  if (r.state === "follows") return [roleStatus("translate", info).text, model].join(" · ");
  return [model, roleStatus("translate", info).text].filter(Boolean).join(" · ");
}

// `value` is App's AI group plus aiInfo; `admin` adds Shared with everyone
// (whose entries then leave the account's list: they are edited there),
// `confirm` and `setStatus` its confirm dialog and status pill.
export function AiSettings({ value, admin = false, confirm, setStatus }) {
  const nav = useSettingsNav();
  const keys = value.aiKeysInfo;
  const canEdit = !!keys?.can_edit;
  const [showPlan, setShowPlan] = React.useState(false);
  const onGeminiPlan = canEdit ? () => setShowPlan(true) : null;
  const providers = keys?.providers || [];
  const own = providers.filter((provider) => !provider.shared);
  const listed = admin ? own : providers;
  const ai = value.models;
  const info = ai?.aiInfo;
  const decisionModels = allModels(info);
  const form = value.aiKeysForm;
  // The connections the tasks use: what the check when Gamma opens asks about.
  const checked = connectionsInUse(info).map((id) => providers.find((p) => p.id === id)?.label
    || decisionModels.find((m) => m.provider === id)?.provider_name).filter(Boolean);
  const openPlans = nav?.has("usage") ? () => nav.go("usage", t("Plans")) : null;
  const cards = listed.map((provider) => {
    // A shared entry is read-only here: an admin edits it under Shared with everyone.
    const mine = canEdit && !provider.shared;
    return (
      <ConnectionCard key={provider.id} provider={provider}
        protocol={value.aiProtocolOf(provider.protocol)} oauth={value.isOauthProto(provider.protocol)}
        test={value.aiKeyTests?.[provider.id]} health={value.aiHealth?.[provider.id] || null} usage={value.aiKeyUsage?.[provider.id]}
        busy={value.aiKeysBusy} onOpenPlans={openPlans}
        {...(mine ? {
          onTest: () => value.testAiProvider(provider),
          onEdit: () => value.startEdit(provider),
          onFix: (open) => value.startEdit(provider, { open }),
          onCheckModel: (model) => value.testAiProvider(provider, model),
          onRemove: () => value.deleteAiProvider(provider),
          removeLabel: t("Remove connection…"),
        } : {})} />
    );
  });
  const add = canEdit ? (
    <button className="uiBtn sm" onClick={() => value.startAdd()}><PlusIcon size={14} />{t("Add connection")}</button>
  ) : null;
  const notice = !form && value.aiKeysError ? <FormNotice>{value.aiKeysError}</FormNotice> : null;
  const translateRow = info ? taskRow(info, "translate", translatePick(info)) : null;
  const ownNone = admin && !own.length
    ? (
      <Empty icon={KeyIcon}>
        <span>{t("None of your own yet")}</span>
        <span className="settingDesc">{t("Your tasks can use the shared connections below")}</span>
      </Empty>
    ) : null;
  return (
    <>
      {/* Connections: a card each and, while there are some, the check
          when Gamma opens (the account's setting, so the section's tag);
          before the first, a lead over every way to connect. */}
      {!keys ? (
        <Section title={t("Connections")}>
          {value.aiKeysError ? <FormNotice>{value.aiKeysError}</FormNotice> : <Empty icon={KeyIcon} loading>{t("Loading…")}</Empty>}
        </Section>
      ) : !providers.length && canEdit ? (
        // The tiles are their own surface: a plain section, its lead and
        // captions on S1 in the pane's flow (modelsPane.css).
        <Section title={t("Connections")} plain>
          <p className="aiConnLead">{t("Connect an AI service to turn on chat, metadata, translation, handwriting and decisions.")}</p>
          <ServiceTiles sections={serviceSections(keys, { onGeminiPlan })} onPick={(card) => value.startAdd(card.plans[0].id)} />
          {notice}
        </Section>
      ) : !providers.length ? (
        <Section title={t("Connections")}>
          <Empty icon={KeyIcon}>{t("Guest accounts cannot store API keys. Ask the admin for an account.")}</Empty>
          {notice}
        </Section>
      ) : canEdit ? (
        <Section title={t("Connections")} scope="account" prefs={SECTION_PREFS.ai["Connections"]} action={add} density="media">
          {cards}
          {ownNone}
          {notice}
          <Row icon={RefreshIcon} label={t("Check connections when Gamma opens")}
            hint={checked.length ? t("Checks {connections}", { connections: checked.join(", ") }) : t("Checks the connections your tasks use")}
            title={t("A failure (an expired sign-in, a rejected key, an unreachable provider) then shows in the chat window and on its card. The credential check is free; the test request sends a tiny completion and spends a few tokens.")}>
            <MenuSelect
              label={t("Check connections when Gamma opens")}
              value={value.aiLoginCheck}
              onChange={value.setAiLoginCheck}
              options={[
                ["ping", t("Credential check (free)")],
                ["test", t("Test request (uses tokens)")],
                ["off", t("Off")],
              ]}
            />
          </Row>
        </Section>
      ) : (
        <Section title={t("Connections")}>
          {cards}
          {notice}
        </Section>
      )}

      {/* What each task uses: once a model is offered, a row per task, the
          chat's with its list of models under it (ChatModels.jsx); the
          translation's pick is Language & translation's, beside the
          services, so its row says the pick and leads there. */}
      {providers.length ? (
        <Section title={t("What each task uses")}>
          {!info ? <Empty icon={SparklesIcon} loading>{t("Loading…")}</Empty> : <>
            {!decisionModels.length ? (
              <Row icon={SparklesIcon} label={t("No model picked yet")} hint={t("Edit… a connection to choose its models")}
                className="aiTaskMissing" />
            ) : !ai.models.length ? (
              <Row icon={SparklesIcon} label={t("No chat model picked")} hint={t("Add a chat model to use the other AI tasks.")} />
            ) : <>
              <ChatModels ai={ai} />
              {info.roles?.voice && (
                <Row icon={VoiceIcon} label={t("Voice chat model")} {...taskRow(info, "voice")}
                  title={t("Gamma Chat uses this model for voice questions and tools. Your voice engine and typed chat model stay the same.")}>
                  <TaskModelMenu role="voice" ai={ai} label={t("Voice chat model")} />
                </Row>
              )}
              <Row icon={PaperIcon} label={t("Metadata & citations")} {...taskRow(info, "metadata")}
                title={t("Metadata first tries arXiv and DOI records. This model checks which of the records the PDF's text names is this document, reads the metadata off the PDF when no registry has it, and writes the slide citation; a fast, cheap model is usually enough.")}>
                <TaskModelMenu role="metadata" ai={ai} label={t("Metadata & citations")} />
              </Row>
              <Row icon={LanguagesIcon} label={t("Translation")} {...translateRow} className={`${translateRow.className} aiTaskLinkRow`}
                title={t("What translates page text: a model, or a translation service. It is picked in Language & translation, where the services are set up.")}>
                {nav ? (
                  <button type="button" className="uiBtn sm ghost aiTaskLink" title={t("Pick what translates in Language & translation")}
                    onClick={() => nav.go("translation", t("Translate with"))}>
                    {t("Language & translation")}<ChevronRightIcon size={14} />
                  </button>
                ) : null}
              </Row>
              <Row icon={PenIcon} label={t("Handwriting")} {...taskRow(info, "ink")}
                title={t("Redraw as shapes and Convert to text. Converting to text needs a model that sees pictures.")}>
                <TaskModelMenu role="ink" ai={ai} label={t("Handwriting")} />
              </Row>
            </>}
            {info.roles?.decision && decisionModels.length > 0 && (
              <Row icon={BranchIcon} label={t("Decisions")} {...taskRow(info, "decision")}
                title={t("Check conditions, choose between options or score an input. Gamma validates answers from chat models and the Decisions API.")}>
                <TaskModelMenu role="decision" ai={ai} label={t("Decisions")} />
              </Row>
            )}
          </>}
        </Section>
      ) : null}

      {/* Voice preferences can be set before adding a connection. */}
      <Section title={t("Voice")} scope="browser">
        <Toggle icon={VoiceIcon} label={t("Voice mode")}
          hint={info && !voiceEngines(info).length ? t("Voice mode requires your own OpenAI API key") : t("Talk with OpenAI in chat")}
          title={t("Turning this off ends the voice session and hides the voice button in chat. You can still dictate and record.")}
          checked={value.voiceModeEnabled} onChange={value.setVoiceModeEnabled} />
        <Row icon={VoiceIcon} label={t("Voice engine")}
          hint={value.voiceEngine === "live" ? t("Personal API · {active}/min active · {standby}/min on standby", {
            active: fmtPrice(LIVE_RATES.active), standby: fmtPrice(LIVE_RATES.standby),
          })
            : t("Wait for complete commands before acting. Billed by tokens.")}
          title={t("Changing engines ends the current call. Your chat model stays the same.")}>
          <MenuSelect label={t("Voice engine")} value={value.voiceEngine} onChange={value.setVoiceEngine}
            options={Object.entries(VOICE_ENGINES)} />
        </Row>
        <Toggle icon={VoiceIcon} label={t("Check unanswered speech")}
          hint={t("If GPT-Live stays silent, send the latest transcript to the voice chat model to check for a missed request. This can include small talk and cost extra.")}
          disabled={!value.voiceModeEnabled || value.voiceEngine !== "live"}
          checked={value.liveCheckUnanswered} onChange={value.setLiveCheckUnanswered} />
        <Row icon={MicIcon} label={t("Speech to text")} hint={speechHint(info)}
          className={info && !info.transcribe ? "aiTaskMissing" : ""}
          title={t("This model transcribes dictation and recordings only.")}>
          <MenuSelect
            label={t("Speech to text")} value={value.dictationModel} onChange={value.setDictationModel}
            options={[
              ["gpt-4o-transcribe", "gpt-4o-transcribe"],
              ["gpt-4o-mini-transcribe", "gpt-4o-mini-transcribe"],
              ["whisper-1", "whisper-1"],
            ]}
          />
        </Row>
        <Row icon={GlobeIcon} label={t("Spoken language")} hint={t("Shared by dictation, voice mode and recordings")}
          title={t("Choose Auto-detect if you switch between languages while speaking.")}>
          <MenuSelect
            label={t("Spoken language")} value={value.dictationLang} onChange={value.setDictationLang}
            options={[
              ["auto", t("Auto-detect")],
              ["display", `${t("Display language")} (${DICTATION_LANGS.find(([code]) => code === getLocale())?.[1] || getLocale()})`],
              ...DICTATION_LANGS,
            ]}
          />
        </Row>
      </Section>

      {/* A shared change reads the account's list again too: an admin's
          holds the shared entries, which can end the first run. */}
      {admin ? (
        <SharedAiProviderSettings setStatus={setStatus} confirm={confirm} health={value.aiHealth}
          onSaved={() => { ai?.refresh?.(); value.reloadAiKeys?.(); }} onPassed={value.clearAiHealth} />
      ) : null}

      {keys && form ? (
        <SubDialog draft={form} title={form.id && !form.fresh ? t("Edit connection") : t("Connect an AI service")} onClose={value.close}>
          <ProviderForm value={value} onCancel={value.close} onGeminiPlan={onGeminiPlan} />
        </SubDialog>
      ) : null}
      {showPlan && canEdit ? <GeminiPlan onClose={() => setShowPlan(false)} /> : null}
    </>
  );
}
