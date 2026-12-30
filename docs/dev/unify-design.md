# Checking for platform assumptions

When a feature behaves differently across Gamma clients, start with the
feature or the current diff. Read the topic doc and
[One app on every device](../design/interaction.md#one-app-on-every-device).

1. Trace one action through its entry points, keyboard shortcut, background reads and failure handling. Find where they disagree.
2. Name the fact that should decide each behavior. A picker can preserve paths, a panel can fit, a server can permit an action. Look for a counterexample where the platform name gives the wrong answer.
3. Put each decision with the code that knows that fact. Reuse existing helpers. Keep native operations and proven workarounds in their adapters. When runtimes cannot share code, share test cases.
4. Check both sides of the rule, including a failure or a change while the feature is open. Preserve permissions, older clients and recovery from unanswered requests.

In a review, describe how to reproduce each difference, cite the relevant
files and suggest the smallest fix. When implementing a shared rule, change
the callers together, add regression tests and update the topic docs.
Record what you verified and what remains device-specific.
