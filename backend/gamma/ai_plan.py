"""A reply's plan (docs/dev/ai.md "The plan"): the steps an agent says it
takes for a request and how far it got, which the chat draws as a checklist
under the reply's steps pill. One shape for every agent: ``[{text,
status}]``, ``status`` one of ``STATUSES`` (the vocabulary of the agents'
own plan tools), the newest list with steps the agent gave, whole: an empty
one keeps the plan before (an agent may clear its list as it finishes).

Gamma AI keeps one with ``update_plan`` (``SPEC``), a tool of the chat's own
that the loop answers itself (ai_agent.AgentLoop) and that only a reply
streaming to an app that draws plans is given (``armed``); a computer's
agent with its own (Codex's update_plan, Claude Code's TodoWrite,
Antigravity's update_steps: gamma/local_agents/), which its driver gives as a plan
event. A step's words are read as an agent's line is anywhere
(``events.one_line``); chat/plan.js reads a stored plan by the same rule,
which tests/shared/plan.json holds the two to.
"""

from .local_agents.events import one_line

TOOL = "update_plan"
STATUSES = ("pending", "in_progress", "completed")
MAX_STEPS = 20       # steps a plan keeps
MAX_TEXT = 200       # characters of a step
FREE_ROUNDS = 8      # rounds of a reply that only kept its plan, which no round budget counts
ANSWER = "Plan updated: the user sees it under your reply."
NO_PLAN = "No plan was kept: give update_plan a list of steps, each with its step and status."

SPEC = {
    "name": TOOL,
    "description": (
        "Show the user your plan for a request that takes several steps, as a checklist under your "
        "reply, and keep it current. Call it once you know the steps (three to seven, a few words "
        "each), then each time a step starts or is done, with the whole list every time; at most one "
        "step in_progress. Skip it for a single lookup or a question you answer at once."),
    "parameters": {
        "type": "object",
        "properties": {
            "plan": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "step": {"type": "string", "description": "The step, a few words."},
                        "status": {"type": "string", "enum": list(STATUSES)},
                    },
                    "required": ["step", "status"],
                },
            },
        },
        "required": ["plan"],
    },
}

# How the agents' tools spell a status that Gamma keeps another way (Codex's
# app-server writes in_progress as inProgress).
_SPELLED = {"inProgress": "in_progress"}


def plan_of(raw, key: str = "text") -> list[dict] | None:
    """``raw``, a list of steps each a mapping with its words under ``key``
    (``text`` as stored; ``step`` for Codex's and Gamma AI's update_plan,
    ``content`` for Claude Code's TodoWrite) and its ``status``, as a reply
    keeps its plan: at most ``MAX_STEPS`` steps, each its first line within
    ``MAX_TEXT`` characters, a status Gamma does not know read as pending, a
    step whose words are none or no text left out; None for no plan (not a
    list, or no step left). Total over any JSON."""
    if not isinstance(raw, list):
        return None
    plan = []
    for item in raw:
        words = item.get(key) if isinstance(item, dict) else None
        text = one_line(words, MAX_TEXT) if isinstance(words, str) else ""
        if not text:
            continue
        status = item.get("status")
        status = _SPELLED.get(status, status) if isinstance(status, str) else ""
        plan.append({"text": text, "status": status if status in STATUSES else "pending"})
        if len(plan) == MAX_STEPS:
            break
    return plan or None


def armed(scope: dict, names) -> bool:
    """Whether a chat's reply is given ``update_plan``: it has tools
    (``names``, the armed ones), it streams to the person's own app (the
    scope's ``app``, as show_page) and that app draws plans (``plan``: the
    request's ``shows_plan``, which a tab from before plans never sends)."""
    return bool(names) and bool(scope.get("app")) and bool(scope.get("plan"))
