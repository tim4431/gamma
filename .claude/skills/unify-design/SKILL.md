---
name: unify-design
description: Review a feature or diff for platform-specific shortcuts and duplicated decisions. Use when asked to unify design across Gamma clients, audit exceptions, or implement a shared rule.
---

# Unify design

Use the requested area, or start with the current diff. Read its topic doc and
[One app on every device](../../../docs/design/interaction.md#one-app-on-every-device).

1. Trace one action through its entry points, keyboard shortcut, background reads and failure handling. Find where they disagree.
2. Name the fact that should decide each behavior. A picker can preserve paths, a panel can fit, a server can permit an action. Look for a counterexample where the platform name gives the wrong answer.
3. Put each decision with the code that knows that fact. Reuse existing helpers. Keep native operations and proven workarounds in their adapters. When runtimes cannot share code, share test cases.
4. Check both sides of the rule, including a failure or a change while the feature is open. Preserve permissions, older clients and recovery from unanswered requests.

For a review, report reproducible differences with file references and the smallest fix. When asked to implement, change the callers together, add regression tests, update the topic docs and report what you verified and what remains device-specific.
