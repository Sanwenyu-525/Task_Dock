//! 从工作树定位一条桌面 IPC，或检查静态命令名。只打印位置，不输出源码与参数值。
import { readFileSync, readdirSync } from "node:fs";
import { posix } from "node:path";
import ts from "typescript";

const [query, ...rest] = process.argv.slice(2);
const check = query === "--check";
if (rest.length || (!check && !/^[a-zA-Z_]\w*$/.test(query ?? ""))) {
  console.error("用法：node scripts/architecture/ipc-context.mjs <命令名|--check>");
  process.exit(2);
}

function* files(dir, suffix) {
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    const file = posix.join(dir, item.name);
    if (item.isDirectory()) yield* files(file, suffix);
    else if (item.isFile() && suffix.test(item.name)) yield file;
  }
}

function location(file, source, offset) {
  return file + ":" + source.slice(0, offset).split("\n").length;
}

const registry = new Map();
const calls = new Map();
const dynamic = [];
function record(map, name, site) {
  if (!map.has(name)) map.set(name, []);
  map.get(name).push(site);
}

// 只接受项目现用的路径列表。宏结构改变时提示跟进，不能把解析失败算作零缺口。
function register(file, marker, forwarded) {
  const source = readFileSync(file, "utf8").replace(/\/\/[^\r\n]*/g, s => " ".repeat(s.length));
  const block = marker.exec(source);
  if (!block || (forwarded && !block[1].includes("$($other)*"))) {
    throw Error(file + " 的命令注册宏已变化，请更新检查器");
  }
  const body = block[1].replace("$($other)*", "");
  const start = block.index + block[0].indexOf("[") + 1;
  for (const part of body.matchAll(/[^,]+/g)) {
    const path = part[0].trim();
    if (!path) continue;
    if (!/^\w+(::\w+)+$/.test(path)) throw Error(file + " 有未识别的注册项：" + path);
    const site = location(file, source, start + part.index + part[0].indexOf(path));
    record(registry, path.split("::").at(-1), site + " " + path);
  }
}

register("src-tauri/src/lib.rs", /\.invoke_handler\(\s*production_workspace_commands::with_production_workspace_commands!\s*\[([\s\S]*?)\]/);
register("src-tauri/src/production_workspace_commands.rs", /tauri::generate_handler!\s*\[([\s\S]*?)\]/, true);

function collectCalls(file, source) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  const names = new Set();
  for (const stmt of tree.statements) {
    if (!ts.isImportDeclaration(stmt) || stmt.importClause?.isTypeOnly) continue;
    const imports = stmt.importClause?.namedBindings;
    if (!imports || !ts.isNamedImports(imports)) continue;
    const from = stmt.moduleSpecifier.text;
    for (const spec of imports.elements) {
      const name = (spec.propertyName ?? spec.name).text;
      if (!spec.isTypeOnly && (
        (name === "invoke" && from === "@tauri-apps/api/core") ||
        (name === "invokeCommand" && from.endsWith("/errors")) ||
        (name === "creativeInvoke" && from.endsWith("/ipc"))
      )) names.add(spec.name.text);
    }
  }
  if (!names.size) return;
  function visit(node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && names.has(node.expression.text)) {
      const arg = node.arguments[0];
      if (!arg || !ts.isStringLiteralLike(arg)) {
        dynamic.push(file + ":" + (tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1));
      }
      else if (!arg.text.startsWith("plugin:")) {
        const line = tree.getLineAndCharacterOfPosition(arg.getStart(tree)).line + 1;
        record(calls, arg.text, file + ":" + line);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
}

for (const file of files("src", /\.tsx?$/)) {
  if (/\/(__tests__|tests?)\/|\.(test|spec|generated|d)\.tsx?$/.test(file)) continue;
  const source = readFileSync(file, "utf8");
  if ((check || source.includes(query)) && /\b(invoke|invokeCommand|creativeInvoke)\b/.test(source)) {
    collectCalls(file, source);
  }
}

function problem(message) {
  console.log(message);
  process.exitCode = 1;
}

if (check) {
  console.log("注册 " + registry.size + "，静态命令 " + calls.size + "，动态调用 " + dynamic.length + " 处需另查");
  for (const site of dynamic) console.log("动态调用", site);
  if (!registry.size || !calls.size) problem("未找到注册或静态调用，请核对扫描范围");
  for (const [name, sites] of registry) {
    if (sites.length > 1) problem("重复注册 " + name + " " + sites.join(" / "));
  }
  for (const [name, sites] of calls) {
    if (!registry.has(name)) problem("未注册 " + name + " " + sites.join(" / "));
  }
} else {
  if (!registry.has(query)) problem("未注册 " + query);
  for (const site of registry.get(query) ?? []) console.log("注册", site);
  for (const site of calls.get(query) ?? []) console.log("调用", site);
  if (!calls.has(query)) console.log("未匹配静态调用，请核对动态分发和其他入口");
  const definition = new RegExp("^[ \\t]*(?:pub(?:\\(\\w+\\))?\\s+)?(?:async\\s+)?fn[ \\t]+" + query + "\\b", "m");
  for (const file of files("src-tauri/src", /\.rs$/)) {
    const source = readFileSync(file, "utf8");
    const found = definition.exec(source);
    if (found) console.log("同名函数", location(file, source, found.index));
  }
  const docs = [];
  for (const file of files("docs", /\.md$/)) {
    if (/^docs\/(acceptance|archive|adr)\//.test(file)) continue;
    const source = readFileSync(file, "utf8");
    const offset = source.indexOf("\x60" + query + "\x60");
    if (offset >= 0) docs.push(location(file, source, offset));
  }
  // 模块入口优先于其他模块的交叉引用。这里只给阅读线索，不把提及视为契约。
  const rank = path => path.replaceAll("-", "_").includes(query) ? 0 : path.includes("/README.md:") ? 1 : 2;
  for (const site of docs.sort((a, b) => rank(a) - rank(b)).slice(0, 5)) console.log("文档提及", site);
}
