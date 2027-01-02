// A strip group's editor (docs/dev/strip_groups.md), Chrome's bubble under
// a group's chip: the group's name, kept as it is typed (Enter or Esc
// closes), its colour, one of nine, and what may be done with the group:
// Ungroup, Move left and Move right (the chip's drag and Ctrl+←/→, for a
// finger), Move group to the other pane (split), Close group. A small dialog
// in a menu's surface, which is then no menu (role="none", ui-design.md
// "Menus and submenus"), so its rows are plain buttons.
import React, { useRef, useState } from "react";
import { ContextMenu, MenuDivider, MenuItem, usePlacedFocus } from "../shared/ui/Menus";
import { SplitColumnsIcon, UngroupIcon, XIcon } from "../shared/ui/Icons";
import { composing } from "../shared/lib/hotkeys.js";
import { t } from "../shared/i18n/i18n.js";
import { MAX_GROUP_TITLE } from "./stripGroups.js";
import { GroupColorRow } from "./GroupColors.jsx";

// `anchor`: where it opens, the chip's menuAnchor (placement.js). `moves`:
// the Move left and Move right rows (useStripGroups), or null.
export default function StripGroupMenu({ group, anchor, onClose, onChange, onUngroup, onCloseTabs, onMoveToPane, moves = null }) {
  const [name, setName] = useState(group.title);
  const field = useRef(null);
  usePlacedFocus(field);
  const act = (fn) => () => { onClose(); fn(); };
  return (
    <ContextMenu {...anchor} onClose={onClose} role="none" className="stripGroupMenu">
      <div role="dialog" aria-label={t("Tab group")}>
        <input ref={field} className="aiKeyInput" value={name} maxLength={MAX_GROUP_TITLE}
          placeholder={t("Name this group")} aria-label={t("Group name")}
          onChange={(event) => { setName(event.target.value); onChange({ title: event.target.value }); }}
          onKeyDown={(event) => {
            if (composing(event) || event.key !== "Enter") return;
            event.preventDefault();
            onClose();
          }} />
        <GroupColorRow value={group.color} label={t("Group color")} onPick={(color) => onChange({ color })} />
        <MenuDivider />
        <MenuItem icon={UngroupIcon} title={t("The tabs stay where they are, in no group")} onClick={act(onUngroup)}>{t("Ungroup")}</MenuItem>
        {moves}
        {onMoveToPane ? (
          <MenuItem icon={SplitColumnsIcon} onClick={act(onMoveToPane)}>{t("Move group to the other pane")}</MenuItem>
        ) : null}
        <MenuItem icon={XIcon} onClick={act(onCloseTabs)}>{t("Close group")}</MenuItem>
      </div>
    </ContextMenu>
  );
}
