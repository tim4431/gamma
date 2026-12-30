#!/usr/bin/env node
import { existsSync, mkdirSync, readdirSync, writeFileSync, copyFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const usage = "create-gamma-extension FOLDER [--template js|ts|react|python] [--id publisher.name] [--repository OWNER/REPO]";
try {
  const { values, positionals } = parseArgs({
    options: {
      id: { type: "string" }, template: { type: "string", default: "js" },
      repository: { type: "string" }, help: { type: "boolean" },
    },
    allowPositionals: true,
  });
  if (values.help) {
    console.log(usage);
    console.log("--repository adds a marketplace README, a description and a GitHub check. Choose your own license.");
  } else {
    if (positionals.length !== 1) throw new Error(usage);
    create(resolve(positionals[0]), values.template, values.id, values.repository);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

function github(repository) {
  if (repository === undefined) return null;
  const match = /^([a-z0-9][a-z0-9-]{0,38})\/([a-z0-9._-]{1,104})$/i.exec(repository);
  const name = match?.[2].replace(/\.git$/, "");
  if (!name || name === "." || name === "..") throw new Error("Use --repository OWNER/REPO, for example acme/reading-tools.");
  const owner = match[1].toLowerCase();
  return { name, path: match[1] + "/" + name, prefix: (/^\d/.test(owner) ? "github." : "") + owner + "." };
}

function create(folder, template, requestedId, repository) {
  const kind = ({ javascript: "js", typescript: "ts" })[template] || template;
  if (!["js", "ts", "react", "python"].includes(kind)) throw new Error(usage);
  const repo = github(repository);
  const name = repo?.name ?? basename(folder);
  const prefix = repo?.prefix ?? "local.";
  const id = requestedId ?? prefix + name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (!/^[a-z][a-z0-9.-]{0,62}[a-z0-9]$/.test(id) || id.includes("..")) {
    throw new Error("Use --id " + prefix + "name with up to 64 lowercase letters, digits, dots or hyphens.");
  }
  if (repo && !id.startsWith(prefix)) throw new Error("The marketplace id must start with " + prefix);
  if (repo && id.endsWith(".json")) throw new Error("The marketplace id must not end in .json.");
  if (existsSync(folder) && readdirSync(folder).length) throw new Error("Choose an empty directory. Existing files were left alone.");
  const files = ["gamma.schema.json", ...kind === "python" ? [] : ["gamma.d.ts", "widgets.d.ts", "forms.d.ts"]];
  const workflow = ".github/workflows/check.yml";
  if (repo) files.push(workflow);
  const source = (file) => {
    const packed = new URL("./types/" + basename(file), import.meta.url);
    if (existsSync(packed)) return packed;
    const path = file.endsWith("json") ? "../../docs/extensions/" : "../../examples/gamma-extension/";
    return new URL(path + file, import.meta.url);
  };
  for (const file of files) if (!existsSync(source(file))) throw new Error("SDK is missing " + file);
  mkdirSync(folder, { recursive: true });
  if (repo) mkdirSync(join(folder, ".github/workflows"), { recursive: true });
  const write = (file, data) => writeFileSync(join(folder, file), (typeof data === "string" ? data.trim() : JSON.stringify(data, null, 2)) + "\n", { flag: "wx" });
  const manifest = { $schema: "./gamma.schema.json", id, name, version: "0.1.0", apiVersion: "^2.7.0" };
  const typed = kind === "ts" || kind === "react";
  for (const file of files) copyFileSync(source(file), join(folder, file));
  if (repo || typed) write(".gitignore", "node_modules/\n*.tsbuildinfo\n.venv/\n__pycache__/\n*.py[cod]\n.env\n.DS_Store");
  if (repo) {
    manifest.description = kind === "python" ? "Count words in text on your Gamma server."
      : "Preview a title in a temporary message in Gamma.";
    write("README.md", readme(manifest, kind, typed));
  }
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
    }
  }
  write("gamma.json", manifest);
  console.log("Created " + id + " in " + folder);
  if (typed) console.log("In the new folder run npm install and npm run build. Use npm run dev to watch.");
  console.log("Run these from Gamma's backend directory with its virtual environment active.");
  console.log('python -m gamma.extensions check "' + folder + '"');
  console.log('python -m gamma.extensions dev "' + folder + '"');
  if (repo) {
    console.log("Before publishing, update the description and README, choose a license and add its text to LICENSE.");
    if (typed) console.log("Stop the watcher, run npm run build and commit ui.js.");
    console.log("Check the release from the root of a Gamma checkout.");
    console.log('python tools/extension_directory.py try "' + folder + '" --repository ' + repo.path + ' --ref v' + manifest.version);
  }
}

function readme({ name, id, description }, kind, typed) {
  const use = kind === "python"
    ? "Enter text and select **Count words**. The result counts groups of characters separated by whitespace."
    : "Type a title under **Notebook** and select **Preview**.";
  const data = kind === "python"
    ? "The text goes to the Gamma server for counting. The action writes nothing to extension storage and needs no extra Python packages."
    : "The title stays in the browser while the tab is open. The extension uses Gamma's React instance and needs no extra server packages.";
  const build = typed
    ? "Run `npm install` and `npm run build` in this directory. Use `npm run dev` while editing. Stop the watcher and rebuild before committing `ui.js` for a release."
    : "No build step is needed.";
  return `# ${name}

${description}

Requires Gamma extension API 2.7.0 or later in major version 2.
Enable **${name}** (\`${id}\`) in **Settings → Extensions** and open it. ${use}

## Data and dependencies

${data}
The extension contacts no external services and sends no data to AI models.

## Development

${build}
See [local preview](https://github.com/tim4431/Gamma/blob/main/docs/extensions/development.md)
and [publishing](https://github.com/tim4431/Gamma/blob/main/docs/extensions/publishing.md).
`;
}
