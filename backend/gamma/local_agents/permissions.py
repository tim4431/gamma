"""The Gamma tools of a local chat, independent of the CLI's sandbox.

Rules belong to one account and agent on this computer. A blank conversation
is the setting, a conversation id an exception to Ask. Existing installations
gave turn tokens the full Read and Comment levels, so absent rules allow.
The token's workspace and level remain the upper bound.
"""

from ..ai_permissions import STATES
from ..db import connect_vaults_db

KEYS = ("list", "read", "block_read", "view", "search", "comment")
# These MCP adapter tools aren't registry entries. A link can read a folder,
# a page and its blocks. Export can include pictures and note blocks too.
_EXTRA = {"list_workspaces": ("list",), "read_gamma_link": ("list", "read", "block_read"),
          "export_page": ("read", "block_read", "view")}


def read(agent: str, account: str, conversation: str = "") -> tuple[dict, list]:
    with connect_vaults_db() as conn:
        rows = conn.execute("SELECT conversation_id, permission, state FROM agent_tool_permissions "
                            "WHERE agent = ? AND account = ? AND conversation_id IN ('', ?)",
                            (agent, account, conversation)).fetchall()
    rules = dict.fromkeys(KEYS, "allow")
    rules.update({key: state for chat, key, state in rows if not chat and key in KEYS})
    grants = [key for chat, key, state in rows if chat and state == "allow" and rules.get(key) == "ask"]
    return rules, grants


def save(agent: str, account: str, changes: dict, conversation: str = "", *, answering: bool = False) -> bool:
    """Patch only the named rules, or grant them in this conversation.
    Check ownership in the write transaction. A change to a rule resets
    its exceptions, so a later Ask really asks again."""
    if any(key not in KEYS or value not in STATES or (conversation and value != "allow")
           for key, value in changes.items()):
        raise ValueError("Unknown Gamma tool permission or state.")
    with connect_vaults_db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        if not conn.execute("SELECT 1 FROM computer_agents WHERE enabled AND agent = ? AND set_by = ?",
                            (agent, account)).fetchone():
            return False
        if answering:
            # An old card must never turn a newly disabled tool back on.
            asking = {row[0] for row in conn.execute(
                "SELECT permission FROM agent_tool_permissions WHERE agent = ? AND account = ? "
                "AND conversation_id = '' AND state = 'ask'", (agent, account))}
            if not asking.issuperset(changes):
                return False
        if not conversation:
            conn.executemany("DELETE FROM agent_tool_permissions WHERE agent = ? AND account = ? AND permission = ?",
                             [(agent, account, key) for key in changes])
        conn.executemany("INSERT OR REPLACE INTO agent_tool_permissions "
                         "(agent, account, conversation_id, permission, state) VALUES (?, ?, ?, ?, ?)",
                         [(agent, account, conversation, key, value) for key, value in changes.items()])
    return True


def effective(agent: str, account: str, conversation: str) -> dict:
    rules, granted = read(agent, account, conversation)
    return {**rules, **dict.fromkeys(granted, "allow")}


def decision(rules: dict, tool: str) -> tuple[str, str]:
    """(state, permission) for listing AND dispatch. A composite read
    requires every permission and asks once for the whole call."""
    from ..ai_tools.registry import tool_permission

    keys = _EXTRA.get(tool) or (tool_permission(tool),)
    if any(rules.get(key) not in ("allow", "ask") for key in keys):
        return "off", ""
    asking = next((key for key in keys if rules[key] == "ask"), "")
    return ("ask", asking) if asking else ("allow", "")


def composite(tool: str) -> bool:
    return len(_EXTRA.get(tool, ())) > 1
