// The computer agent's grants name the exact commands it can run again.
// Gamma AI has a separate conversation policy (ChatPermissionChip).
import { ShieldIcon, XIcon } from "../shared/ui/Icons";
import { t } from "../shared/i18n/i18n.js";

// `list` the grants in words ("Edit notes, Rename pages"), `title` what the
// chip says of them, `onRevoke` takes them back.
export default function GrantChip({ list, title, onRevoke, disabled = false }) {
  return (
    <button type="button" className="chatAttachToggle chatGrantChip chatGrantShield" onClick={onRevoke} disabled={disabled}
      title={title} aria-label={t("Allowed in this chat: {list}. Ask again", { list })}>
      <ShieldIcon size={14} /><XIcon size={14} />
    </button>
  );
}
