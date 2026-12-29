#!/usr/bin/env node
import { existsSync, mkdirSync, readdirSync, writeFileSync, copyFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const usage = "create-gamma-extension FOLDER [--id publisher.name] [--template js|ts|react|python]";
const { values, positionals } = parseArgs({
  options: { id: { type: "string" }, template: { type: "string", default: "js" }, help: { type: "boolean" } },
  allowPositionals: true,
});
if (values.help) {
  console.log(usage);
} else {
  try {
    if (positionals.length !== 1) throw new Error(usage);
    create(resolve(positionals[0]), values.template, values.id);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

function create(folder, template, requestedId) {
  const kind = ({ javascript: "js", typescript: "ts" })[template] || template;
  if (!["js", "ts", "react", "python"].includes(kind)) throw new Error(usage);
  const name = basename(folder);
  const id = requestedId || "local." + name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (!/^[a-z][a-z0-9.-]{0,62}[a-z0-9]$/.test(id) || id.includes("..")) {
    throw new Error("Use --id publisher.name with lowercase letters, digits, dots or hyphens.");
  }
  if (existsSync(folder) && readdirSync(folder).length) throw new Error("Choose an empty directory. Existing files were left alone.");
  const files = ["gamma.schema.json", ...kind === "python" ? [] : ["gamma.d.ts", "widgets.d.ts", "forms.d.ts"]];
  const source = (file) => {
    const packed = new URL("./types/" + file, import.meta.url);
    if (existsSync(packed)) return packed;
    const path = file.endsWith("json") ? "../../docs/extensions/" : "../../examples/gamma-extension/";
    return new URL(path + file, import.meta.url);
  };
  for (const file of files) if (!existsSync(source(file))) throw new Error("SDK is missing " + file);
  mkdirSync(folder, { recursive: true });
  const write = (file, data) => writeFileSync(join(folder, file), (typeof data === "string" ? data.trim() : JSON.stringify(data, null, 2)) + "\n", { flag: "wx" });
  const manifest = { $schema: "./gamma.schema.json", id, name, version: "0.1.0", apiVersion: "^2.7.0" };
  for (const file of files) copyFileSync(source(file), join(folder, file));
  if (kind === "python") {
    manifest.actions = [{ id: "count", title: "Count words", inputs: { text: { description: "Text", type: "string", required: true } } }];
    write("server.py", `def count(ctx, args):
    text = args.get("text")
    if not isinstance(text, str) or not text.strip():
        raise ValueError("Enter text to count.")
    return {"words": len(text.split())}


actions = {"count": count}`);
  } else {
    manifest.views = [{ id: "main", location: "tab" }];
    manifest.cssScope = "view";
    write("ui.css", ".myView { max-width: 42rem; margin-inline: auto; }");
    const typed = kind !== "js";
    const entry = kind === "react" ? "view.tsx" : "view.ts";
    const source = typed ? 'import type { ViewProps } from "./gamma"'
      : '/** @param {import("./gamma").ViewProps} props */';
    const body = kind === "react" ?
      `return <ui.Section title="Notebook" className="myView">
    <ui.Input label="Title" value={value} onChange={edit} />
    <ui.Button variant="primary" disabled={!value.trim()} onClick={show}>Preview</ui.Button>
  </ui.Section>` :
      `return h(ui.Section, { title: "Notebook", className: "myView" },
    h(ui.Input, { label: "Title", value, onChange: edit }),
    h(ui.Button, { variant: "primary", disabled: !value.trim(), onClick: show }, "Preview"))`;
    write(typed ? entry : "ui.js", source + `
export default function Main({ React, ui, gamma }${typed ? ": ViewProps" : ""}) {
  const h = React.createElement
  if (!ui?.useDraft) return h("p", null, "Update Gamma to use this view.")
  const [value, edit] = ui.useDraft("title", "")
  const show = () => gamma.ui?.message(value)
  ${body}
}`);
    if (typed) {
      const build = "esbuild " + entry + " --bundle --format=esm --jsx=transform --outfile=ui.js";
      write("package.json", { name: id, private: true, type: "module",
        scripts: { check: "tsc --noEmit", build: "npm run check && " + build, dev: build + " --sourcemap=inline --watch" },
        devDependencies: { "@types/react": "^19.0.0", esbuild: "^0.25.0", typescript: "^5.8.3" } });
      write("tsconfig.json", { compilerOptions: { strict: true, module: "ESNext", target: "ES2022",
        moduleResolution: "bundler", jsx: "react", noEmit: true }, include: [entry] });
      write(".gitignore", "node_modules/\n*.tsbuildinfo");
    }
  }
  write("gamma.json", manifest);
  console.log("Created " + id + " in " + folder);
  if (kind === "ts" || kind === "react") console.log("In the new folder run npm install and npm run build. Use npm run dev to watch.");
  console.log("From Gamma's backend directory with its virtual environment active:");
  console.log('python -m gamma.extensions check "' + folder + '"');
  console.log('python -m gamma.extensions dev "' + folder + '"');
}
