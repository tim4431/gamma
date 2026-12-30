// A queued question owns its field definitions. Keep callbacks and the
// custom dialog's opaque return values, copy all data the host draws.
const record = (value) => value && typeof value === "object" && !Array.isArray(value);
const text = (value) => typeof value === "string" && value.trim();

function copyStrings(target, source, names) {
  for (const key of names) {
    if (source[key] === undefined) continue;
    if (typeof source[key] !== "string") throw new TypeError(key + " must be text.");
    target[key] = source[key];
  }
}

function flag(source, key) {
  if (source[key] !== undefined && typeof source[key] !== "boolean") throw new TypeError(key + " must be boolean.");
  return source[key] === true;
}

function question(input) {
  if (!record(input)) throw new TypeError("Expected question options.");
  const size = input.size ?? "compact";
  if (!["compact", "regular", "wide"].includes(size)) throw new TypeError("Expected size compact, regular or wide.");
  const result = { size };
  copyStrings(result, input, ["title", "message"]);
  return result;
}

function choices(name, options) {
  if (!Array.isArray(options) || !options.length) throw new TypeError(name + " needs options.");
  const seen = new Set();
  const rows = options.map((option) => {
    const row = typeof option === "string" ? { value: option, label: option } : option;
    if (!text(row?.label) || !text(row.value) || seen.has(row.value)) {
      throw new TypeError(name + " needs option labels and unique nonempty string values.");
    }
    seen.add(row.value);
    return { label: row.label, value: row.value, disabled: flag(row, "disabled") };
  });
  if (rows.every((row) => row.disabled)) throw new TypeError(name + " needs an enabled option.");
  return rows;
}

function field(name, spec) {
  const type = spec?.type;
  if (!name.trim() || !["text", "textarea", "integer", "number", "date", "time", "select", "toggle"].includes(type)) {
    throw new TypeError("Invalid field name or type for " + name + ".");
  }
  const result = { label: name, type, required: flag(spec, "required") };
  copyStrings(result, spec, ["label", "hint", "placeholder"]);
  if (!text(result.label)) throw new TypeError(name + " needs a label.");
  const initial = spec.default;
  const invalid = () => { throw new TypeError("Invalid default for " + name + "."); };
  if (spec.maxLength !== undefined) {
    if (!["text", "textarea"].includes(type) || !Number.isSafeInteger(spec.maxLength)
      || spec.maxLength < 1 || initial?.length > spec.maxLength) throw new TypeError("Invalid maxLength for " + name + ".");
    result.maxLength = spec.maxLength;
  }
  if (type === "toggle") {
    if (initial !== undefined && typeof initial !== "boolean") invalid();
    result.default = initial ?? false;
  } else if (type === "number" || type === "integer") {
    if (initial !== undefined && (!Number.isFinite(initial) || (type === "integer" && !Number.isSafeInteger(initial)))) invalid();
    result.default = initial ?? "";
  } else {
    if (initial !== undefined && typeof initial !== "string") invalid();
    if (type === "select") {
      result.options = choices(name, spec.options);
      if (initial && !result.options.some((row) => row.value === initial && !row.disabled)) invalid();
    }
    // Avoid submitting a default the native input silently rendered as blank.
    if (initial && type === "date") {
      const date = new Date(initial);
      if (!Number.isFinite(date.getTime()) || date.getUTCFullYear() < 1 || date.toISOString().slice(0, 10) !== initial) invalid();
    }
    if (initial && type === "time" && !/^([01]\d|2[0-3]):[0-5]\d$/.test(initial)) invalid();
    if (initial && type === "text" && /[\r\n]/.test(initial)) invalid();
    result.default = initial ?? "";
  }
  return result;
}

export function normalizeForm(input) {
  const options = question(input);
  copyStrings(options, input, ["confirmLabel", "cancelLabel"]);
  if (!record(input.fields) || !Object.keys(input.fields).length) throw new TypeError("Expected one or more form fields.");
  if (input.validate !== undefined && typeof input.validate !== "function") throw new TypeError("Expected a validate function.");
  options.validate = input.validate;
  options.danger = flag(input, "danger");
  options.fields = Object.fromEntries(Object.entries(input.fields).map(([name, spec]) => [name, field(name, spec)]));
  return options;
}

export function normalizeDialog(input) {
  const options = question(input);
  if (typeof input.render !== "function") throw new TypeError("Expected a dialog render function.");
  options.render = input.render;
  if (input.buttons !== undefined) {
    if (!Array.isArray(input.buttons)) throw new TypeError("Expected a list of dialog buttons.");
    const labels = new Set();
    options.buttons = input.buttons.map((button) => {
      const variant = button?.variant ?? "default";
      if (!text(button?.label) || labels.has(button.label) || !["default", "primary", "danger", "ghost"].includes(variant)) {
        throw new TypeError("Expected distinct dialog button labels and supported variants.");
      }
      labels.add(button.label);
      return { label: button.label, value: button.value, variant, disabled: flag(button, "disabled") };
    });
  }
  return options;
}
