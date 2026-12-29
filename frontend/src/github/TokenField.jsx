// A GitHub access token as it is pasted: for the account's connection
// (GitHubAccount.jsx) or for one repository (AccessTab.jsx, the Add dialog).
import React from "react";
import { FormNotice, PasswordInput } from "../settings/SettingsKit";
import { t } from "../shared/i18n/i18n.js";
import { ExternalLinkIcon } from "../shared/ui/Icons";

// GitHub fills its form in from these.
const NEW_TOKEN = "https://github.com/settings/personal-access-tokens/new?name=Gamma&contents=write";
const CLASSIC_TOKEN = "https://github.com/settings/tokens/new?description=Gamma&scopes=repo";

function TokenLink({ href, children }) {
  return <a href={href} target="_blank" rel="noopener noreferrer">{children} <ExternalLinkIcon size={14} /></a>;
}

export default function TokenField({ label, hint, value, onChange, ...input }) {
  return (
    <div className="ghStack">
      <div className="reportModalHint">
        <TokenLink href={NEW_TOKEN}>{t("Create a fine-grained token")}</TokenLink>{" "}{hint}
      </div>
      <label className="ghField">{label}
        <PasswordInput value={value} onChange={(e) => onChange(e.target.value)} autoComplete="new-password"
          autoCapitalize="off" spellCheck={false} placeholder="github_pat_…" {...input} />
      </label>
      {!window.isSecureContext && <FormNotice tone="warn">
        {t("Use HTTPS before entering a token. This connection may expose it to others on the network.")}
      </FormNotice>}
      <div className="reportModalHint">
        {t("In a repository you were invited to as an outside collaborator, GitHub accepts only a classic token.")}{" "}
        <TokenLink href={CLASSIC_TOKEN}>{t("Create a classic token")}</TokenLink>
      </div>
    </div>
  );
}
