import React, { useId, useState } from "react";
import { DialogButtons, Field, SubDialog } from "../settings/DialogKit";
import { t } from "../shared/i18n/i18n.js";
import { touchTyping } from "../shared/lib/pointer.js";
import { CheckIcon } from "../shared/ui/Icons";
import { PUBLISHING, exampleId, githubInput, isPublishTag, publishUrl } from "./market";
import { Link } from "./MarketDetails";

// The repository is the package, so publishing is a request to list it. It
// is a GitHub issue: the checks and the maintainers' answer stay in public,
// and Gamma needs no account with the directory.
export default function PublishExtension({ initial, close }) {
  const [repository, setRepository] = useState(initial.repository || "");
  const [ref, setRef] = useState(initial.ref || "");
  const parsed = githubInput(repository);
  const tag = ref.trim();
  const validTag = isPublishTag(tag);
  const ready = parsed && validTag;
  const hint = useId();
  const needs = [
    t("A public repository with gamma.json, README.md and a license at the top level"),
    t("An id that starts with your GitHub name, such as {example}", { example: exampleId(parsed?.repository.split("/")[0] || "your-name") }),
    t("A tag that matches the version in gamma.json"),
  ];
  return <SubDialog title={t("Publish an extension")} className="marketInstall" onClose={close}>
    <form className="settingsForm" onSubmit={(event) => {
      event.preventDefault();
      if (ready) window.open(publishUrl({ repository: parsed.repository, ref: tag }), "_blank", "noopener");
    }}>
      <p className="marketDescription">{t("List your GitHub repository in the extension directory, so every Gamma server can find it.")}</p>
      <ul className="marketNeeds">{needs.map((need) => <li key={need}><CheckIcon size={14} />{need}</li>)}</ul>
      <Field label={t("Repository")}>
        <input className="aiKeyInput" value={repository} autoFocus={!touchTyping()} spellCheck={false} autoCapitalize="off" maxLength={500}
          placeholder={t("owner/repo or GitHub URL")} onChange={(event) => {
            const release = githubInput(event.target.value);
            if (release?.ref) { setRepository(release.repository); setRef(release.ref); }
            else setRepository(event.target.value);
          }} />
      </Field>
      <Field label={t("Version tag")}>
        <input className="aiKeyInput" value={ref} spellCheck={false} autoCapitalize="off" maxLength={64}
          aria-invalid={tag && !validTag ? true : undefined} aria-describedby={hint}
          placeholder="v1.0.0" onChange={(event) => setRef(event.target.value)} />
      </Field>
      <p id={hint} className={tag && !validTag ? "settingDesc aiKeysError" : "reportModalHint"}>
        {t("Enter a version tag such as 1.2.3 or v1.2.3, without leading zeros.")}
      </p>
      <p className="reportModalHint">{t("The next page is a GitHub form. Gamma checks the files without running the code. New listings and community updates need maintainer approval.")} <Link href={PUBLISHING}>{t("Publishing guide")}</Link></p>
      <DialogButtons>
        <button className="uiBtn" type="button" onClick={close}>{t("Cancel")}</button>
        <button className="uiBtn primary" type="submit" disabled={!ready}>{t("Continue on GitHub")}</button>
      </DialogButtons>
    </form>
  </SubDialog>;
}
