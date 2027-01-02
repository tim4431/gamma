import { t } from "../shared/i18n/i18n.js";
import { STRIP_GROUP_COLORS, groupTint } from "./stripGroups.js";

// A group's colour as a menu row's icon, one component per colour.
export const GROUP_DOTS = Object.fromEntries(STRIP_GROUP_COLORS.map(([color]) => [color, function GroupDot() {
  return <span className="stripGroupDot" style={groupTint(color)} />;
}]));

// The nine colours as swatches, the one `value` pressed, `label` the row's
// name: where a tab group and a flag (library/Flags.jsx) pick theirs.
export function GroupColorRow({ value, label, onPick }) {
  return (
    <div className="colorRow" role="group" aria-label={label}>
      {STRIP_GROUP_COLORS.map(([color, name]) => (
        <button key={color} type="button" aria-pressed={color === value} title={t(name)} aria-label={t(name)}
          className={`colorBtn stripGroupSwatch${color === value ? " selected" : ""}`} style={groupTint(color)}
          onClick={() => onPick(color)} />
      ))}
    </div>
  );
}
