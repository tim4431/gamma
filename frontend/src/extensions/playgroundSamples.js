// Examples are data. The preview binds its own callbacks instead of
// evaluating arbitrary code or giving the sample access to an account.
const options = ["Reading", "Writing", "Review"];
const pages = [{ id: "a", title: "Notes", folders: ["Library"] }, { id: "b", title: "Fieldwork" }];
const schedule = {
  actions: [{ id: "digest", title: "Digest", schedule: true }],
  state: { zone: "UTC", schedules: { digest: "0 8 * * 1" }, revision: "demo" },
};

export const samples = {
  Input: { label: "Page title", placeholder: "Untitled", value: "Research notes", hint: "A short title" },
  TextArea: { label: "Abstract", value: "Describe the experiment.", rows: 4 },
  Field: { label: "Topic", hint: "A custom input" },
  DatePicker: { label: "Due date", value: "2027-01-15" },
  Select: { label: "Stage", options, value: options[0] },
  MultiSelect: { label: "Labels", options, value: options.slice(0, 2) },
  PagePicker: { label: "Destination", pages, value: "b" },
  PaperPicker: { label: "Reference", papers: [{ id: "p1", title: "Light and matter", authors: ["A. Lee"], year: "2026" }], value: "p1" },
  Toggle: { label: "Include notes", checked: true },
  Button: { variant: "primary", children: "Add page" },
  AsyncButton: { children: "Save draft" },
  Menu: { label: "Actions", items: [{ label: "Copy" }, { label: "Remove", danger: true }] },
  Form: { title: "Reading task", fields: {
    title: { type: "text", label: "Title", required: true },
    stage: { type: "select", label: "Stage", options },
    notify: { type: "toggle", label: "Notify me", default: true },
  } },
  ActionForm: { action: { title: "Count", inputs: { count: { type: "integer", description: "Pages", required: true } } } },
  ScheduleFields: schedule,
  ScheduleForm: schedule,
  Notice: { tone: "success", children: "Changes saved." },
  Spinner: { label: "Fetching references…" },
  Progress: { label: "Import", value: 65, max: 100 },
  EmptyState: { title: "No references", description: "Select a paper to get started." },
  Section: { title: "Notes", children: "Group related fields together." },
  SplitPane: { label: "Resize panes", first: "Library", second: "Details", defaultSize: 40 },
  Tabs: { label: "Paper", value: "info", items: [
    { value: "info", label: "Summary", content: "Reading notes" },
    { value: "refs", label: "References", content: "Three papers" },
  ] },
  Table: { label: "Papers", filterable: true, pageSize: 2, selected: [],
    columns: [{ key: "title", label: "Title" }, { key: "year", label: "Year" }],
    rows: [{ id: "a", title: "Fieldwork", year: 2023 }, { id: "b", title: "Optics", year: 2026 }, { id: "c", title: "Climate", year: 2025 }] },
  Tree: { label: "Library", items: [{ label: "Papers", value: "all", children: [
    { label: "Methods", value: "methods" }, { label: "Results", value: "results" },
  ] }], value: "methods", defaultExpanded: ["all"] },
  Markdown: { text: "### Research log\n\n**Today's plan**\n\n- Review two papers\n- Write notes" },
};

export function binding(name) {
  if (name === "Table") return ["selected", "onSelectionChange"];
  if (name === "Toggle") return ["checked", "onChange"];
  if (name !== "Progress" && Object.hasOwn(samples[name], "value")) return ["value", "onChange"];
  return [];
}

export function exampleSource(name, props) {
  const [value, change] = binding(name);
  const extras = {
    Field: 'children: h("input", { className: "aiKeyInput" })',
    Button: 'onClick: () => gamma.showMessage("Clicked")',
    AsyncButton: 'run: async () => gamma.showMessage("Saved")',
    Form: "onSubmit: values => gamma.showMessage(JSON.stringify(values))",
    ActionForm: "onSubmit: values => gamma.showMessage(JSON.stringify(values))",
    ScheduleForm: "actions, state, gamma, busy",
    Menu: "items: props.items.map(item => ({ ...item, onClick: () => gamma.showMessage(item.label) }))",
  };
  const lines = [
    "export default function Example({ React, ui, gamma, actions, state, busy }) {",
    "  const h = React.createElement",
  ];
  if (name !== "ScheduleForm") lines.push("  const props = " + JSON.stringify(props, null, 2).replaceAll("\n", "\n  "));
  if (value) lines.push("  const [value, setValue] = React.useState(props." + value + ")");
  lines.push('  if (!ui?.' + name + ') return h("p", null, "Update Gamma")');
  const args = [
    name !== "ScheduleForm" && "...props",
    value && value + ": value, " + change + ": setValue",
    extras[name],
  ].filter(Boolean);
  return [...lines, "  return h(ui." + name + ", { " + args.join(", ") + " })", "}"].join("\n");
}
