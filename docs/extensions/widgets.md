# Gamma widgets for extension views

Since extension API 2.7.0, a view gets a `ui` prop alongside `React`,
`gamma` and `state`. Use `ui.Input` to keep a field in your view. For a
single question from a command or view, use
[`await gamma.ui.prompt("Title")`](../dev/extensions.md#browser-entry-point).
Commands have access to the services on `gamma` without mounting a view.

## Try a form

Replace `ui.js` in the [Hello Gamma example](README.md#build-your-first-tab)
with this module. The input and the button share validation. The button
disables itself during the write and displays a rejected write inline.

```js
export default function Topics({ React, ui, gamma, busy }) {
  const h = React.createElement
  const [topic, edit] = React.useState("")
  const [source, choose] = React.useState("Library")
  if (!ui) return h("p", null, "Update the Gamma app to edit topics.")

  const error = topic && !topic.trim() ? "Enter a topic." : ""
  return h(ui.Section, { title: "Reading topic", className: "myTopics" },
    h(ui.Input, {
      label: "Topic", hint: "A word or phrase", value: topic,
      onChange: edit, disabled: busy, error
    }),
    h(ui.Select, {
      label: "Source", options: ["Library", "Inbox"],
      value: source, onChange: choose, disabled: busy
    }),
    h(ui.AsyncButton, {
      variant: "primary", disabled: busy || !topic.trim(),
      run: async () => {
        await gamma.storage.set("lastTopic", { topic: topic.trim(), source })
        gamma.ui?.message({ text: "Topic saved.", level: "success" })
      }
    }, "Save topic"))
}
```

The example writes the most recent choice. For an editor that reads an
existing value, [capture its revision before reading](../dev/extensions.md#storage)
and keep the draft until the user resolves any conflict.

Keep using the supplied React instance. A browser may run an older app
than its server. Check for `ui` before rendering widgets and for
`gamma.ui` before using services on older clients. Keep hooks in the same
order on every render. See [compatibility](standard.md#declare-compatibility).

## Inputs and choices

| Component | Props and behavior |
|---|---|
| `Input` | `label`, `hint`, `error` and text input props such as `type`, `placeholder`, `required`, `maxLength`, `ref` and `disabled`. `onChange(value)` receives a string, even with `type: "number"`. Optional `onEnter(value)` handles Enter in place of form submission and waits for input method composition to finish. |
| `TextArea` | The same value, label and feedback props, with textarea attributes such as `rows`. Enter inserts a line break. |
| `DatePicker` | A native calendar with the same feedback and form behavior as `Input`. Use `YYYY-MM-DD` strings for `min`, `max`, `value` and `onChange(value)`. Clearing the field returns `""`. |
| `Field` | Supply a `label` and a single labelable child, such as a native input. The child must accept ARIA attributes. Hints and errors describe the control. An error sets `aria-invalid` and appears as an alert. Inputs with their own label already include a field. |
| `Select` | Provide `label`, `value`, `onChange(value)` and `options`. Each option is a string or `{ value, label, detail?, group?, keywords?, disabled? }`. Use unique string values. A search box appears above eight options. Set `searchAt: 0` to search any nonempty list. `placeholder` appears when nothing is selected. Accepts `hint`, `error` and `disabled`. |
| `MultiSelect` | A searchable checkbox list with the same options as `Select`. Pass a string array as `value`. `onChange(values)` returns the checked values in option order. Use `placeholder` for the filter. |
| `PagePicker` | Same as `Select` with `pages` in place of `options`. Supply `{ id, title, folders? }` records. Search matches the title, id and folder names. Picking a page returns its id and leaves navigation to the caller. |
| `PaperPicker` | Same as `PagePicker` with `papers` in place of `pages`. Pass the array from `await gamma.workspace.papers()`. Search also includes authors, year, DOI and arXiv id. |
| `Toggle` | `label`, optional `hint`, `disabled`, `checked` and `onChange(checked)` for a boolean setting. |

Use `value` and `onChange` for a controlled input or textarea, or
`defaultValue` for a draft read on submit. Set `name` to include fields
in `new FormData(form)`. Disabled controls and unchecked toggles are
omitted. A checked toggle contributes `"on"`. Selectors submit only
values that still exist and are enabled. A missing or disabled selection
shows feedback without changing the view's state. With `MultiSelect`, use
`data.getAll(name)` to read every selection, even while filtering.
Supply a visible label whenever possible. A field's `error`
explains a problem. Use that same condition to prevent an invalid save.

## Actions and feedback

| Component | Props and behavior |
|---|---|
| `Button` | Takes ordinary button props. Defaults to `type: "button"`. Set `type: "submit"` to submit a form. Choose `variant` from `default`, `primary`, `danger`, `ghost`. Use `size: "sm"` in a compact row. `busy` adds a spinner and disables the button. |
| `AsyncButton` | Supply `run()` in place of `onClick`. Return the promise so the button can block repeat clicks. A thrown error or rejected promise appears below the button until retry. Pass `onError(error)` to handle it yourself. Always a non-submit button. |
| `Menu` | `label`, `disabled`, `items` of `{ label, onClick, danger?, disabled? }`. Use distinct labels. A click closes the menu and calls the handler. Handle asynchronous errors in your handler. |
| `Notice` | Inline children with `tone` set to `info` (default), `success`, `warning` or `error`. Errors are alerts. Other tones use a polite status region. For a temporary floating message use `gamma.ui.message`. |
| `Spinner` | A loading indicator with optional visible `label`. Use an empty label for a decorative spinner beside existing status text. |
| `Progress` | A progress bar with accessible name `label`. Provide `value` and optional `max` (default 100). Omit `value` for unknown progress. You can read a background job's progress from [state.job](../dev/extensions.md#what-the-page-sees). |
| `EmptyState` | A short `title`, optional `description` and optional `action` such as a button. Can also be passed as a table's `empty` prop. |

## Browse data

Use a table for local rows with unique string ids. Filtering matches all
typed words across the declared columns, ignoring case and accents. Sort
and filter work on the original values at each column's `key`. Use
`render(row)` to customize a cell without changing those values.

```js
export default function Queue({ React, ui }) {
  const h = React.createElement
  const [selected, choose] = React.useState([])
  if (!ui?.Table) return h("p", null, "Update Gamma to browse the queue.")
  return h(ui.Table, {
    label: "Reading queue",
    columns: [
      { key: "title", label: "Title" },
      { key: "pages", label: "Length", render: row => row.pages + " pp." }
    ],
    rows: [
      { id: "1", title: "Methods", pages: 12 },
      { id: "2", title: "Results", pages: 4 }
    ],
    pageSize: 10, selected, onSelectionChange: choose,
    empty: h(ui.EmptyState, { title: "No matches" })
  })
}
```

Each column is sortable by default. Set `sortable: false` on an action
column, or `filterable: false` on the table to hide search. The default
page size is 10. Supplying `onSelectionChange(ids)` enables checkboxes.
The header checks or clears just the current page. Keep the ids in
`selected` across page and filter changes. In TypeScript, pass
`ui.Table<MyRow>` to `React.createElement` for a typed `render(row)`.

* `Tree` takes `label`, `items`, `value` and `onChange(value)`. Each
  item has a unique string `value`, a `label` and optional nested
  `children`. Use `defaultExpanded` for initially open branch values.
  Up and Down move through visible items. Right opens a branch or enters
  it. Left closes it or goes to the parent. Enter or Space selects an
  item and toggles its branch.
* `Markdown` renders `text` with GitHub-style tables, task lists and
  strikethrough. It skips raw HTML, shows image alt text without fetching
  images and opens only absolute HTTP and HTTPS links in new tabs.
* `SplitPane` places React nodes `first` and `second` side by side.
  Use `direction: "vertical"` to stack them. `defaultSize` (50) is the
  first pane's initial percentage. `minSize` (10) is the minimum
  percentage of each pane. The separator accepts a custom `label` and
  can be dragged or adjusted with arrow keys. Set the height using
  `style` or a class on the wrapper.

## Use the same forms as Gamma

Use [`ui.Form` and `ui.ScheduleForm`](forms.md) for validated forms and
schedule editing. The same guide covers `gamma.ui.form` and
`gamma.ui.dialog` for commands or views that need a dialog.

The view prop `actions` lists this package's actions. `ui.ActionForm`
renders the manual `inputs` of an action, including its submit button.
It calls `onSubmit(args)` with the entered values. Return the promise to
lock the form until it settles. A rejection keeps the draft and shows the
error. This example runs the first action with inputs. It uses the view's
`ui`, `actions`, `busy`, `gamma` and `h = React.createElement`.

```js
const action = actions?.find(item => item.inputs)
if (action) return h(ui.ActionForm, {
  key: action.id, action, busy,
  onSubmit: args => gamma.backend.call(action.id, args)
})
```

For a custom schedule editor, put `ui.ScheduleFields` inside your own
form. It draws the time zone and cron fields, initialized from `state`.
Pass all schedulable actions, since `gamma.configure` replaces the schedule
map. Capture `before` when opening the editor. Keep it until a save or
an explicit reload, so a remote edit produces a conflict.

```js
const timers = actions.filter(item => item.schedule)
const fields = h(ui.ScheduleFields, { actions: timers, state: before, disabled: busy })

async function save(event) {
  event.preventDefault()
  if (busy) return
  const data = new FormData(event.currentTarget)
  const pairs = timers.map(({ id }) => [id, data.get("action." + id).trim()])
  const schedules = Object.fromEntries(pairs.filter(([, cron]) => cron))
  try {
    await gamma.configure({ zone: data.get("zone").trim(), schedules }, before)
    close()
  } catch (error) {
    gamma.ui.message({ level: "error", text: error.message })
  }
}
return h("form", { onSubmit: save }, fields,
  h(ui.Button, { type: "submit", disabled: busy }, "Save"))
```

## Layout and customization

To keep `ui.css` local to your extension, add `"cssScope": "view"` and
`"apiVersion": "^2.7.0"` to the manifest. Gamma wraps the stylesheet
in a native CSS `@scope` targeting the package's view roots. Use
`:scope` for the root itself, then ordinary selectors for descendants.
Keep imports out of a scoped sheet. Browsers without CSS `@scope` support
ignore these styles. The default remains a shared stylesheet.
Host menus rendered outside the view remain under the app theme.
Code and global CSS names such as keyframes still share the page.

For example, use `--bg-page` for surfaces, `--text-primary` and
`--text-secondary` for text, `--accent-text` for emphasis,
`--border-subtle` for dividers and `--layout-gutter` for spacing.
Check light and dark themes in the [playground](development.md#widget-playground).
Use [`ui.useDraft`](development.md#start-a-preview) with a unique,
stable key per field to keep drafts through preview module edits.

The root of every open view has `data-extension` (package id),
`data-extension-view` (view id) and `data-extension-location` (`tab`,
`dock` or `dialog`). They let one stylesheet adapt to each placement.
With `cssScope`, use `:scope[data-extension-location="dock"] .myTopics`.
When converting a manually prefixed stylesheet, replace the selector
for the package root with `:scope`. In an unscoped stylesheet,
`[data-extension="example.hello"][data-extension-location="dock"] .myTopics`
matches only that package's dock. The dialog's optional manifest
`size` accepts `compact`, `regular` or `wide`. The host fits it to the
available space and uses the full screen on phones.

In a dialog the optional `confirmClose` prop registers a warning for
Escape, the close button and backdrop presses. Pass the same options
as `gamma.ui.confirm`. Return its cleanup from an effect so the prompt
goes away when the draft is clean. Keep the dependencies stable.

```js
React.useEffect(() => {
  if (dirty) return confirmClose?.({ message: "Discard this draft?", confirmLabel: "Discard", danger: true })
}, [dirty, confirmClose])
```

Calling `close()` after saving bypasses the warning. Opening a different
view, disabling a package, switching workspaces or refreshing the page
can also remove the dialog. Persist drafts that should survive those events.

* `Section` is a scrollable vertical layout with an optional `title`.
  Place your own React elements alongside Gamma controls.
* `Tabs` takes a `label`, a selected `value`, `onChange(value)` and
  `items` of `{ value, label, content, disabled? }`. Left and Right cycle
  through enabled tabs. Home and End jump to the ends. Only the current
  panel's content is mounted. Keep drafts above `Tabs` to retain them
  across switches. These tabs live inside your view.
* `className` and `style` reach the input, textarea, button, progress bar,
  section, tab container, toggle row, selector wrapper and the roots of
  `Table`, `Tree`, `Markdown`, `EmptyState` and `SplitPane`. Scope `ui.css`
  to a unique root class. Menus open in the host overlay outside that
  root. Use [theme variables](../../examples/gamma-extension/ui.css) for
  colors, spacing and type. The example above can use these styles.

```css
.myTopics {
  gap: var(--space-4);
  color: var(--text-primary);
  max-width: 36rem;
}
```

## Editor completion

Copy the starter's [widgets.d.ts](../../examples/gamma-extension/widgets.d.ts),
[forms.d.ts](../../examples/gamma-extension/forms.d.ts)
and [gamma.d.ts](../../examples/gamma-extension/gamma.d.ts) beside `ui.js`.
With `@types/react` 19 installed as a development dependency, a helper
can use the widget types from JavaScript without a runtime import.

```js
/** @param {import("./widgets").ExtensionUI} ui */
function primary(ui) {
  return ui.Button
}
```

TypeScript projects can use `import type { ExtensionUI } from "./widgets"`.
Only the compiled `ui.js` and optional `ui.css` are served to the browser.
