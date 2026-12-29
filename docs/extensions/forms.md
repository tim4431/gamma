# Forms and custom dialogs

Use `gamma.ui.form` for a question with several fields. A command or a view
can open it. Use `ui.Form` to keep the same fields in a view. For a live
preview, a custom layout or buttons that read React state, use
[`gamma.ui.dialog`](#render-a-custom-dialog).

Check for the methods you use if a browser may run an older Gamma app.
See [compatibility](standard.md#declare-compatibility) and the
[TypeScript declarations](../../examples/gamma-extension/forms.d.ts).

## Ask for several values

This view opens a form, validates it and saves the submitted values. The
same options work in a command handler with access to `gamma`.

```js
const task = {
  title: "New task",
  message: "Choose a title and an optional due date.",
  fields: {
    title: { type: "text", label: "Title", required: true, maxLength: 80 },
    priority: { type: "select", label: "Priority", options: ["High", "Medium", "Low"] },
    deadline: { type: "date", label: "Due date" },
    notify: { type: "toggle", label: "Notify me", default: true }
  },
  validate(values) {
    if (values.priority === "High" && !values.deadline) {
      return { deadline: "Choose a due date for a high priority task." }
    }
  },
  confirmLabel: "Create"
}

export default function Planner({ React, ui, gamma }) {
  const h = React.createElement
  if (!gamma.ui?.form) return h("p", null, "Update Gamma to create tasks.")
  return h(ui.AsyncButton, {
    run: async () => {
      const values = await gamma.ui.form(task)
      if (values === null) return
      await gamma.storage.set("lastTask", values)
      gamma.ui.message({ text: "Task saved.", level: "success" })
    }
  }, "New task")
}
```

The promise resolves to an object keyed by field name. Cancel, Escape or
pressing the backdrop resolves to `null`. Use `title`, `message`,
`confirmLabel`, `cancelLabel` and `danger` to customize the prompt. Both
dialog methods accept `size` of `compact` (default), `regular` or `wide`,
limited by the screen.

### Field types

Give each field a `type`. The field name doubles as the visible label
unless you supply `label`. Use `hint` for instructions and `placeholder`
for an empty text or choice field. A `default` uses the same type as the
returned value.

| Type | Value and behavior |
|---|---|
| `text`, `textarea` | String. Set a positive `maxLength` to limit input. Use `textarea` for multiple lines. |
| `number`, `integer` | Finite number. Integers must be safe JavaScript integers. Zero is preserved. |
| `date`, `time` | Local calendar date (`YYYY-MM-DD`) or clock time (`HH:mm`) without a time zone. |
| `select` | A string from `options`. Each option is a string or `{ label, value, disabled? }`. Use distinct nonempty string values. At least one option must be enabled. |
| `toggle` | Always a boolean, initially `false` unless set. A required toggle must be checked. |

Blank optional fields are omitted. `required: true` blocks submission
while a field is blank. Whitespace alone counts as blank. Use
`validate(values)` for rules spanning several fields. It may be async.

- Return nothing or `null` to accept.
- Return a string for a form error, or a map such as
  `{ title: "That title is taken." }` for errors beside individual fields.
- Throw or reject to display an error and keep the draft for another try.

Keep validation free of writes. A user can cancel during an async check.
The host ignores a late result, and any work already started may continue.
You can await another question from the same extension in a validator or
custom dialog handler. For example, `if (!await gamma.ui.confirm("Create?"))
return "Review your draft."` keeps the form open when the user declines.
Gamma pauses the parent dialog while the child is open and preserves the
draft. Other extensions' questions wait for the whole interaction to finish.

## Embed a form

Use the `task` definition above in an existing view. Return the promise
from `onSubmit` so a failed save keeps the form open and the values
editable. Gamma disables repeated submissions while validation or saving
is pending. Supply `onCancel` to add a cancel button.

```js
return React.createElement(ui.Form, {
  ...task, busy,
  onSubmit: async values => {
    await gamma.storage.set("lastTask", values)
    gamma.ui.message("Task saved.")
  }
})
```

Mount a fresh form with a different React `key` when switching records.
For an action with manual `inputs`, [`ui.ActionForm`](widgets.md#use-the-same-forms-as-gamma)
already understands its manifest fields.

## Render a custom dialog

The host supplies React, the [view widgets](widgets.md), the calling
extension's client and two ways to finish. `close(value)` resolves the
promise with that value. `cancel()`, `close()` and the host close controls
resolve it with `null`. The renderer is a React component and can use hooks.

```js
const name = await gamma.ui.dialog({
  title: "Preview label",
  size: "regular",
  render({ React, ui, close }) {
    const h = React.createElement
    const [draft, edit] = React.useState("")
    const value = draft.trim()
    return h(ui.Section, null,
      h(ui.Input, { label: "Label", value: draft, onChange: edit }),
      h("p", null, value ? "#" + value : "Enter a label to preview it."),
      h(ui.Button, {
        variant: "primary", disabled: !value, onClick: () => close(value)
      }, "Use label"))
  },
  buttons: [{ label: "Cancel", value: null }]
})
```

Each optional footer button has a distinct `label`, a fixed `value`
(default `null`), an optional `disabled` flag and a `variant` of `default`,
`primary`, `danger` or `ghost`. Put controls that depend on the current
draft in the renderer. If rendering fails, Gamma offers Retry and keeps
the host close control available.

## Edit schedules without losing changes

Pass the view props directly. A package without a view gets this same
editor automatically when an action supports scheduling.

```js
return React.createElement(ui.ScheduleForm, { actions, state, gamma, busy })
```

The first edit captures the displayed revision. Save sends the zone and
schedule map with that revision through `gamma.configure`. Clear a cron
field to remove its schedule. If a new revision arrives during editing,
the form keeps the draft and disables Save. Copy any changes you want
to keep before choosing Reload. Reload discards the draft and shows the
latest settings. For a custom save flow, use [`ui.ScheduleFields`](widgets.md#use-the-same-forms-as-gamma).
