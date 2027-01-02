import React, { useId, useState } from "react";
import { t } from "../shared/i18n/i18n.js";
import { AlertCircleIcon, ChevronDownIcon, ChevronUpIcon, FileIcon, MicIcon, VoiceIcon } from "../shared/ui/Icons";
import { keepSelection } from "../shared/ui/press.js";
import { fmtClock } from "../replay/clock.js";
import { LIVE_INITIAL_SECONDS, LIVE_RATES } from "./liveUsage.js";
import { fmtPrice } from "./tokenUsage.js";
import { latestActivity, VoiceActivity } from "./VoiceActivity.jsx";
import VoiceOrb from "./VoiceOrb.jsx";

function LiveUsage({ usage }) {
  const { provider, active, paused } = usage;
  return (
    <div className="chatVoiceUsage">
      <strong>{provider ? t("Personal API · {provider}", { provider }) : t("Personal OpenAI API")}</strong>
      <div>{t("Billed as active · {time} at {price}/min", { time: fmtClock(active * 1000), price: fmtPrice(LIVE_RATES.active) })}</div>
      <div>{t("Billed as standby · {time} at {price}/min", { time: fmtClock(paused * 1000), price: fmtPrice(LIVE_RATES.standby) })}</div>
      <div>{t("The first {seconds} seconds are prepaid and count toward this call. Voice estimate only. Chat and tools are billed separately.", { seconds: LIVE_INITIAL_SECONDS })}</div>
    </div>
  );
}

// The disclosure owns presentation only. Moving between the composer and
// the floating panel can reset it without touching the call or its tasks.
export default function LiveDock({ engine, label, level, muted, usage, price, locationLabel, cursor,
  captions, activity, approving, stop, floating, children }) {
  const [open, setOpen] = useState(floating);
  const detailsId = useId();
  const Chevron = open ? ChevronDownIcon : ChevronUpIcon;
  const caller = captions.callerLast || !captions.output;
  const caption = caller ? captions.input : captions.output;
  const Speaker = caller ? MicIcon : VoiceIcon;
  const latest = latestActivity(activity);
  const failures = React.useMemo(() => activity.filter((item) => item.failed).length, [activity]);
  const warning = failures > 0 && (latest?.failed ? latest.message : t("{n} failed earlier", { n: failures }));
  const meter = usage && fmtClock(usage.elapsed * 1000) + " · " + price;
  const target = locationLabel && <span className="chatVoiceTarget" title={locationLabel}>
    <FileIcon size={14} /><span>{locationLabel}</span>
  </span>;

  return (
    <section className="chatVoiceLive" aria-label={engine}>
      <div className="chatVoiceDetails" id={detailsId} hidden={!open}>
        {open && <>
          {target}
          {cursor}
          {(captions.input || captions.output) && <div className="chatVoiceCaptions">
            {captions.input && <><b>{t("You")}</b><span>{captions.input}</span></>}
            {captions.output && <><b>{engine}</b><span>{captions.output}</span></>}
          </div>}
          <VoiceActivity rows={activity} inline />
          {usage && <LiveUsage usage={usage} />}
          {!activity.length && !caption && <div>{t("Try “next page”, “enable translation” or “open the paper …”. Say “approve once” or “deny” for a pending action.")}</div>}
        </>}
      </div>
      {captions.reader && <div className="chatVoiceTask" role="status">{t("Reader")} · {captions.reader}</div>}
      {captions.working && <div className="chatVoiceTask">
        <span role="status">{captions.permissionPrompt ? t("Waiting for confirmation")
          : approving ? t("Say “approve once”, “deny” or “allow in this chat”.") : t("Working in chat…")}</span>
        {stop && <button type="button" className="uiBtn sm" onClick={stop.onClick}>{stop.label}</button>}
      </div>}
      {captions.permissionPrompt && <div className="chatVoicePlan" role="status">{captions.permissionPrompt}</div>}
      {(latest?.notice || latest?.failed) && <div className={"chatVoiceNotice" + (latest.failed ? " chatVoiceIssue" : "")} role="status">
        {latest.message}
      </div>}
      <div className={"chatComposerBar chatVoice" + (muted ? " muted" : "")}>
        <button type="button" className="chatVoiceSummary" aria-label={t("Call details")}
          title={warning || t("Call details")} aria-description={[label, meter, warning].filter(Boolean).join(" · ")}
          aria-expanded={open} aria-controls={detailsId} onMouseDown={keepSelection} onClick={() => setOpen(!open)}>
          <VoiceOrb level={level} still={muted} />
          <span className="chatVoiceStatus">
            <strong role="status" title={label}>{label}</strong>
            {warning && <AlertCircleIcon className="chatVoiceIssue" size={14} />}
            <Chevron size={14} />
          </span>
          {meter && <span className="chatVoicePrice">{meter}</span>}
        </button>
        {children}
      </div>
      {!open && (cursor || caption || target) && <div className="chatVoiceLine">
        {cursor || (!caption && target)}
        {caption && <span className="chatVoiceLatest" title={caption}>
          <Speaker size={14} aria-label={caller ? t("You") : engine} />
          <span><bdi>{caption}</bdi></span>
        </span>}
      </div>}
    </section>
  );
}
