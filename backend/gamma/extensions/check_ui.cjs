// Parse with the host checkout's parser. Never resolve imports relative to
// a package or run its code. stdin carries source and manifest data only.
const { existsSync, readFileSync } = require("node:fs");
const path = require("node:path");
const { SourceTextModule } = require("node:vm");
const { source, commands, required } = JSON.parse(readFileSync(0, "utf8"));
const parser = path.resolve(__dirname, "../../../frontend/node_modules/@babel/parser");
const issues = [];

async function inspect() {
  const mod = new SourceTextModule(source);
  if ((mod.moduleRequests ?? mod.dependencySpecifiers).length) {
    return { warning: "bundle static imports before checking ui.js exports" };
  }
  // The namespace lists names, including aliases. No evaluate() call.
  if (typeof mod.linkRequests === "function" && typeof mod.instantiate === "function") {
    mod.linkRequests([]);
    mod.instantiate();
  } else {
    await mod.link(() => {});
  }
  const names = Object.getOwnPropertyNames(mod.namespace);
  const missing = required.filter((name) => !names.includes(name));
  if (missing.length) {
    issues.push("ui.js: missing export(s) required by gamma.json: " + missing.join(", "));
  } else if (existsSync(parser)) {
    inspectValues(require(parser).parse);
  } else {
    return { warning: "install Gamma's frontend dependencies to check functions and command keys" };
  }
  return { issues };
}
inspect().then((result) => console.log(JSON.stringify(result)));

function inspectValues(parse) {
  const { program, tokens } = parse(source, { sourceType: "module", tokens: true });
  const bindings = new Map();
  const exported = new Map();
  const references = new Set();

  for (const statement of program.body) {
    if (statement.type === "ExportDefaultDeclaration") exported.set("default", statement.declaration);
    const named = statement.type === "ExportNamedDeclaration";
    if (named) {
      for (const spec of statement.specifiers) {
        exported.set(spec.exported.name ?? spec.exported.value, statement.source ? null : spec.local);
        if (spec.local) references.add(spec.local.start);
      }
    }
    const declaration = named ? statement.declaration : statement;
    if (declaration?.type !== "VariableDeclaration") continue;
    for (const { id, init } of declaration.declarations) {
      if (id.type !== "Identifier") continue;
      if (declaration.kind === "const") bindings.set(id.name, init);
      if (named) exported.set(id.name, id);
      references.add(id.start);
    }
  }

  function report(node, message) {
    const { line, column } = node.loc.start;
    issues.push("ui.js:" + line + ":" + (column + 1) + ": " + message);
  }
  function value(node) {
    return node?.type === "Identifier" ? bindings.get(node.name) : node;
  }
  function checkFunction(node, name) {
    const expr = value(node);
    if (expr && (/Literal$/.test(expr.type) || ["ObjectExpression", "ArrayExpression"].includes(expr.type))) {
      report(expr, name + " must be a function");
    }
  }
  if (required.includes("default")) checkFunction(exported.get("default"), "default export");
  if (required.includes("activate")) checkFunction(exported.get("activate"), "activate");

  // Only a closed, unmodified literal proves a key is missing. Mutations via
  // aliases, spreads, computed names and factories all need a runtime check.
  const local = exported.get("commands");
  const literal = value(local);
  if (literal?.type === "ObjectExpression"
      && !tokens.some((token) => token.value === local.name && !references.has(token.start))
      && literal.properties.every((prop) => prop.key && !prop.computed)) {
    const fields = new Map(literal.properties.map((p) => [p.key.name ?? p.key.value, p]));
    for (const name of commands) {
      const field = fields.get(name);
      if (!field) {
        const found = [...fields.keys()].join(", ").slice(0, 150) || "(none)";
        report(literal, "commands is missing " + name + " from gamma.json. Found " + found);
      } else {
        checkFunction(field.value, "commands." + name);
      }
    }
  }
}
