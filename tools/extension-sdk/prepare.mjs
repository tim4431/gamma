// The starter is the source of truth. Never ship a second hand-edited copy.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
const generated = new URL("./types/", import.meta.url);
mkdirSync(generated, { recursive: true });
for (const name of ["gamma.d.ts", "widgets.d.ts", "forms.d.ts"]) {
  const source = readFileSync(new URL("../../examples/gamma-extension/" + name, import.meta.url), "utf8");
  // Native ESM consumers with NodeNext resolution need explicit suffixes.
  writeFileSync(new URL(name, generated), source.replace(/from "(\.\/\w+)"/g, 'from "$1.js"'));
}
copyFileSync(new URL("../../docs/extensions/gamma.schema.json", import.meta.url), new URL("gamma.schema.json", generated));
copyFileSync(new URL("../../examples/gamma-extension/.github/workflows/check.yml", import.meta.url), new URL("check.yml", generated));
