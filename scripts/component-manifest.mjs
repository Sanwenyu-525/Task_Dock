#!/usr/bin/env node
// 组件库内置 Manifest 生成器（构建期 / 手动执行，只读源码）。
//
// 事实源：
// - `scripts/component-library.config.mjs` 的扫描根目录与排除规则；
// - 根目录下真实声明（TypeScript Program + TypeChecker）；
// - `src/styles-tokens.css` / `src/styles-themes.css` 的静态 Token；
// - `scripts/style-assets.mjs` 登记的公共样式资产。
//
// 生成物：`src/lib/componentLibrary/` 下的轻目录、详情分片与完整清单兼容入口。
//
// 设计约束：
// - 不再只读取 `src/components/ui/index.ts` 的 25 个公共导出；
// - 只用 TypeChecker 解析组件/Props/跨文件类型，不用正则猜 Props；
// - 分类来自受控规则与人工配置，不凭组件名伪造业务语义；
// - 不读取运行时代码、不执行任何用户脚本；
// - `--check` 使用确定性内容比较，`generatedAt` 日期不参与误报。
//
// 用法：
//   node scripts/component-manifest.mjs            # 重新生成
//   node scripts/component-manifest.mjs --check    # 漂移检查（退出码 1 表示需重生成）

import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

import { COMPONENT_LIBRARY_CONFIG } from "./component-library.config.mjs";
import { discoverComponentAssets } from "./component-discovery.mjs";
import { buildStyleAssets } from "./style-assets.mjs";
import { attachCuratedCss, discoverCssAssets } from "./component-style-discovery.mjs";
import { renderManifestOutputs } from "./component-manifest-output.mjs";
import { writeManifestOutputs } from "./component-manifest-files.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const UI_DIR = join(ROOT, "src/components/ui");
const INDEX_PATH = join(UI_DIR, "index.ts");
const TOKENS_PATH = join(ROOT, "src/styles-tokens.css");
const THEMES_PATH = join(ROOT, "src/styles-themes.css");
const OUT_PATH = join(ROOT, "src/lib/componentLibrary/builtinManifest.generated.ts");

/**
 * 人工分类（唯一来源，不由扫描器推断）。
 * basic | composite | layout | navigation | feedback | business | unknown
 */
const CURATED_CATEGORY = {
  Select: "basic",
  Combobox: "basic",
  NumberInput: "basic",
  SearchField: "basic",
  Checkbox: "basic",
  Switch: "basic",
  AgentIcon: "basic",
  PointerClickIcon: "basic",
  SplitButton: "composite",
  DatePicker: "composite",
  DateTimePicker: "composite",
  DateTimeDualPicker: "composite",
  DateTimePlannerPicker: "composite",
  DateTimeCapsulePicker: "composite",
  Popover: "composite",
  DropdownMenu: "composite",
  Dialog: "composite",
  ConfirmDialog: "composite",
  CollapsibleSection: "composite",
  Tooltip: "feedback",
  StatusBadge: "feedback",
  EmptyState: "feedback",
  WorkspaceState: "feedback",
  BootSplash: "feedback",
  SectionTabs: "navigation",
  SectionNavigation: "navigation",
  PageHeader: "layout",
  WorkspacePanel: "layout",
  DataCard: "layout",
};

/** 允许出现在 Props Playground 的基础类型（其余只读展示）。 */
const CONTROL_BY_TYPE = [
  { test: (t) => t === "boolean", control: "switch" },
  { test: (t) => t === "number", control: "number" },
  { test: (t) => /^"[^"]*"(\s*\|\s*"[^"]*")+$/.test(t), control: "select" },
  { test: (t) => t === "string", control: "text" },
];

function readSource(path) {
  // 工作树可能是 CRLF（core.autocrlf），AST 与行级解析统一按 LF 处理。
  return readFileSync(path, "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
}

function createSourceFile(path, text) {
  return ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

function jsDocText(node) {
  const docs = ts.getJSDocCommentsAndTags(node).filter((d) => ts.isJSDoc(d));
  if (!docs.length) return "";
  const comment = docs[docs.length - 1].comment;
  if (typeof comment === "string") return comment.trim();
  if (Array.isArray(comment)) {
    return comment.map((part) => (typeof part.text === "string" ? part.text : "")).join("").trim();
  }
  return "";
}

/** 文件头 `//!` 注释的第一句，作为组件缺省说明。 */
function headerSummary(text) {
  const lines = text.split("\n").slice(0, 30);
  const buffer = [];
  for (const line of lines) {
    const match = line.match(/^\s*\/\/!\s?(.*)$/);
    if (match) {
      buffer.push(match[1].trim());
      continue;
    }
    if (buffer.length && !line.trim().startsWith("//!")) break;
  }
  const joined = buffer
    .join(" ")
    .replace(/\s+/g, " ")
    .replace(/^可复用交互控件。?/, "")
    .trim();
  if (!joined) return "";
  const firstSentence = joined.split(/(?<=[。；;])/)[0] ?? joined;
  return firstSentence.slice(0, 90);
}

function unwrapTypeText(node) {
  return node.getText().replace(/\s+/g, " ").trim();
}

/** 联合字面量 → 可选值；`"sm" | "md"` / `1 | 2`. */
function unionValues(typeText) {
  const parts = typeText.split("|").map((part) => part.trim());
  if (parts.length < 2) return null;
  const values = [];
  for (const part of parts) {
    if (/^"[^"]*"$/.test(part)) values.push(part.slice(1, -1));
    else if (/^-?\d+(\.\d+)?$/.test(part)) values.push(part);
    else return null;
  }
  return values;
}

function controlFor(typeText, values) {
  if (values && values.length && values.length <= 8) return "select";
  for (const rule of CONTROL_BY_TYPE) {
    if (rule.test(typeText)) return rule.control;
  }
  return "readonly";
}

function collectDefaults(node) {
  const defaults = new Map();
  const collectFromFunction = (fn) => {
    if (!fn) return;
    const param = fn.parameters?.[0];
    if (!param || !ts.isObjectBindingPattern(param.name)) return;
    for (const element of param.name.elements) {
      if (!element.initializer) continue;
      const key = element.propertyName ?? element.name;
      if (ts.isIdentifier(key)) defaults.set(key.text, element.initializer.getText());
    }
  };
  if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)) {
    collectFromFunction(node);
  } else if (ts.isVariableDeclaration(node) && node.initializer) {
    const initializer = node.initializer;
    if (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer)) {
      collectFromFunction(initializer);
    } else if (ts.isCallExpression(initializer)) {
      for (const arg of initializer.arguments) {
        if (ts.isArrowFunction(arg) || ts.isFunctionExpression(arg)) {
          collectFromFunction(arg);
          break;
        }
      }
    }
  }
  return defaults;
}

function findPropsDeclaration(file, typeName) {
  let found = null;
  const visit = (node) => {
    if (found) return;
    if (
      (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) &&
      node.name?.text === typeName &&
      (node.modifiers ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    ) {
      found = node;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

function parseProps(decl) {
  if (!decl) return { props: [], parseStatus: "unsupported", extendsText: null };
  const extendsTexts = [];
  let members = [];
  if (ts.isInterfaceDeclaration(decl)) {
    for (const clause of decl.heritageClauses ?? []) {
      for (const type of clause.types) extendsTexts.push(unwrapTypeText(type));
    }
    members = decl.members.filter((m) => ts.isPropertySignature(m));
  } else if (decl.type && ts.isTypeLiteralNode(decl.type)) {
    members = decl.type.members.filter((m) => ts.isPropertySignature(m));
  } else {
    // `type Props = OtherProps & { ... }`：只解析交叉类型里的字面量分支。
    const parts = decl.type && ts.isIntersectionTypeNode(decl.type) ? decl.type.types : [];
    const literal = parts.find((part) => ts.isTypeLiteralNode(part));
    if (literal) members = literal.members.filter((m) => ts.isPropertySignature(m));
    for (const part of parts) {
      if (!ts.isTypeLiteralNode(part)) extendsTexts.push(unwrapTypeText(part));
    }
  }

  const props = members.map((member) => {
    const typeNode = member.type;
    const typeText = typeNode ? unwrapTypeText(typeNode) : "unknown";
    const values = unionValues(typeText);
    return {
      name: member.name.getText(),
      type: typeText,
      required: !member.questionToken,
      description: jsDocText(member).split("\n")[0] ?? "",
      values,
      control: controlFor(typeText, values),
    };
  });
  const known = props.every((prop) => prop.type !== "unknown" && prop.type !== "");
  return {
    props,
    parseStatus: known ? "complete" : "partial",
    extendsText: extendsTexts.length ? extendsTexts.join(" & ") : null,
  };
}

/** 从 index.ts 读公开导出：组件 / Hook / 纯函数 / 类型。 */
function readIndexExports() {
  const text = readSource(INDEX_PATH);
  const file = createSourceFile(INDEX_PATH, text);
  const components = [];
  const hooks = [];
  const functions = [];
  const types = [];

  for (const statement of file.statements) {
    if (!ts.isExportDeclaration(statement) || !statement.exportClause) continue;
    if (!ts.isNamedExports(statement.exportClause)) continue;
    const moduleSpecifier = statement.moduleSpecifier;
    const modulePath =
      moduleSpecifier && ts.isStringLiteral(moduleSpecifier) ? moduleSpecifier.text : null;
    for (const element of statement.exportClause.elements) {
      const exportedName = element.name.text;
      const isType = statement.isTypeOnly || element.isTypeOnly;
      if (isType) {
        types.push(exportedName);
        continue;
      }
      const localName = element.propertyName ? element.propertyName.text : element.name.text;
      const record = {
        exportName: exportedName,
        localName,
        isDefault: localName === "default",
        modulePath,
      };
      if (/^use[A-Z]/.test(exportedName)) hooks.push(record);
      else if (/^[A-Z]/.test(exportedName)) components.push(record);
      else functions.push(record);
    }
  }
  return { components, hooks, functions, types };
}

function resolveModuleFile(modulePath) {
  const base = join(UI_DIR, modulePath.replace(/^\.\//, ""));
  for (const candidate of [`${base}.tsx`, `${base}.ts`, base]) {
    try {
      readFileSync(candidate);
      return candidate;
    } catch {
      /* try next */
    }
  }
  return null;
}

function buildComponents() {
  const { components } = readIndexExports();
  const result = [];

  for (const entry of components) {
    const filePath = entry.modulePath ? resolveModuleFile(entry.modulePath) : null;
    if (!filePath) {
      result.push({
        id: entry.exportName,
        name: entry.exportName,
        exportName: entry.exportName,
        exportKind: entry.isDefault ? "default" : "named",
        modulePath: entry.modulePath ?? "",
        category: CURATED_CATEGORY[entry.exportName] ?? "unknown",
        description: "",
        propsTypeName: null,
        props: [],
        propsExtends: null,
        parseStatus: "unsupported",
        hasJSDoc: false,
      });
      continue;
    }
    const text = readSource(filePath);
    const file = createSourceFile(filePath, text);
    const exportNode = findExportedDeclaration(file, entry);
    const defaults = collectDefaults(exportNode);

    // Props 类型：优先同名 `XProps`；`ConfirmDialog` → `ConfirmDialogProps` 等。
    const propsTypeName = `${entry.exportName}Props`;
    const propsDecl = findPropsDeclaration(file, propsTypeName);
    const { props, parseStatus, extendsText } = parseProps(propsDecl);

    const withDefaults = props.map((prop) => ({
      ...prop,
      defaultValue: defaults.get(prop.name) ?? null,
    }));

    const jsdoc = jsDocText(exportNode ?? propsDecl ?? file).trim();
    const description = jsdoc ? jsdoc.split("\n")[0].trim() : headerSummary(text);

    result.push({
      id: entry.exportName,
      name: entry.exportName,
      exportName: entry.exportName,
      exportKind: entry.isDefault ? "default" : "named",
      modulePath: filePath.replace(ROOT, "").replace(/\\/g, "/").replace(/^\//, ""),
      category: CURATED_CATEGORY[entry.exportName] ?? "unknown",
      description,
      propsTypeName: propsDecl ? propsTypeName : null,
      props: withDefaults,
      propsExtends: extendsText,
      parseStatus: propsDecl ? parseStatus : "unsupported",
      hasJSDoc: Boolean(description),
    });
  }

  result.sort((a, b) => a.name.localeCompare(b.name));
  return result;
}

function findExportedDeclaration(file, entry) {
  for (const statement of file.statements) {
    const modifiers = statement.modifiers ?? [];
    const isExported = modifiers.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    const isDefault = modifiers.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
    if (ts.isFunctionDeclaration(statement) && statement.name) {
      if (entry.isDefault ? isDefault || statement.name.text === entry.exportName : statement.name.text === entry.exportName) {
        return statement;
      }
    }
    if (ts.isVariableStatement(statement)) {
      for (const decl of statement.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.name.text === entry.exportName && isExported) {
          return decl;
        }
      }
    }
  }
  return null;
}

// ── Token 解析 ────────────────────────────────────────────────────────────

function stripCssComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, " "));
}

function categorizeToken(name, value) {
  if (/radius|corner/.test(name)) return "radius";
  if (/shadow|elevation/.test(name)) return "shadow";
  if (/(^|--)(font|type|text-size|text-weight|leading|line-height|tracking)/.test(name)) return "typography";
  if (/duration|ease|delay|transition/.test(name)) return "motion";
  if (/(space|gap|pad|inset|margin|indent)/.test(name)) return "spacing";
  if (/(color|surface|bg|background|text|border|accent|fill|stroke|danger|success|warning|info)/.test(name)) {
    return "color";
  }
  if (/^(#|rgb|hsl|color-mix)/.test(value)) return "color";
  return "other";
}

/** 解析 `--token: value;`，记录所在选择器；同一选择器内后写覆盖前写。 */
function parseTokenFile(path, { themeOnly = false } = {}) {
  const raw = readSource(path);
  const lines = stripCssComments(raw).split("\n");
  const entries = new Map();
  const stack = [];
  let pendingSelector = "";

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const declaration = line.match(/^\s*(--[A-Za-z0-9-_]+)\s*:\s*(.+?);\s*$/);
    if (declaration) {
      const selector = stack.length ? stack[stack.length - 1] : ":root";
      if (themeOnly && !/data-(theme|preset|material)/.test(selector)) continue;
      const name = declaration[1];
      const value = declaration[2].trim();
      entries.set(`${selector}|${name}`, {
        name,
        value,
        selector,
        file: path.replace(ROOT, "").replace(/\\/g, "/").replace(/^\//, ""),
        line: index + 1,
      });
      continue;
    }
    const openMatch = line.match(/([^{}]+)\{/);
    if (openMatch) {
      pendingSelector = openMatch[1].trim().replace(/\s+/g, " ");
      stack.push(pendingSelector);
    }
    if (/\}/.test(line)) {
      const closes = (line.match(/\}/g) ?? []).length;
      for (let i = 0; i < closes; i += 1) stack.pop();
    }
  }
  return [...entries.values()];
}

function buildTokens() {
  const base = parseTokenFile(TOKENS_PATH);
  const overrides = parseTokenFile(THEMES_PATH, { themeOnly: true });

  const byName = new Map();
  for (const token of base) {
    const category = categorizeToken(token.name, token.value);
    byName.set(token.name, {
      name: token.name,
      value: token.value,
      category,
      source: token.file,
      line: token.line,
      themes: [],
    });
  }
  for (const token of overrides) {
    const target = byName.get(token.name);
    if (!target) continue;
    if (target.themes.length >= 4) continue;
    const label = token.selector
      .replace(/^:root/, "")
      .replace(/\[|\]/g, " ")
      .trim() || "root";
    if (!target.themes.includes(label)) target.themes.push(label);
  }

  const order = { color: 0, typography: 1, spacing: 2, radius: 3, shadow: 4, motion: 5, other: 6 };
  return [...byName.values()].sort(
    (a, b) => order[a.category] - order[b.category] || a.name.localeCompare(b.name),
  );
}

// ── 输出 ─────────────────────────────────────────────────────────────────

function buildManifest() {
  const discovery = discoverComponentAssets();
  const reviews = new Map();
  for (const file of ["modules-a-f.json", "workbench.json", "desktop.json"]) {
    const modules = JSON.parse(readSource(join(ROOT, "scripts/component-purposes", file)));
    for (const [path, symbols] of Object.entries(modules)) {
      for (const [name, review] of Object.entries(symbols)) {
        const key = path + "#" + name;
        if (reviews.has(key)) throw new Error("重复的组件用途记录 " + key);
        reviews.set(key, review);
      }
    }
  }
  for (const asset of discovery.assets) {
    const review = reviews.get(asset.modulePath + "#" + asset.name);
    if (review) [asset.purpose, asset.purposeSummary] = review;
  }
  const css = discoverCssAssets();
  for (const rule of css.styleAssets) {
    const description = COMPONENT_LIBRARY_CONFIG.styleDescriptions[rule.source]?.[rule.selector];
    if (description) rule.description = description;
  }
  const styleAssets = [...attachCuratedCss(buildStyleAssets(), css.styleAssets), ...css.styleAssets];
  const tokens = css.tokens;

  const publicAssets = discovery.assets.filter(
    (asset) => asset.visibility === "public" && asset.isReactComponent,
  );
  // 兼容旧消费者：`components` 保持公开可预览组件子集；全量资产在 `assets`。
  const components = publicAssets.map((asset) => ({
    id: asset.id,
    sourceKey: asset.sourceKey,
    stableKey: asset.stableKey,
    name: asset.name,
    exportName: asset.exportName,
    exportKind: asset.exportKind,
    modulePath: asset.modulePath,
    moduleGroup: asset.moduleGroup,
    assetType: asset.assetType,
    isReactComponent: asset.isReactComponent,
    layer: asset.layer,
    visibility: asset.visibility,
    catalogScope: asset.catalogScope,
    reuseGroup: asset.reuseGroup,
    catalogOrigin: asset.catalogOrigin,
    previewCapability: asset.previewCapability,
    previewReason: asset.previewReason,
    category: asset.category,
    categoryOrigin: asset.categoryOrigin,
    description: asset.description,
    propsTypeName: asset.propsTypeName,
    props: asset.props,
    propsExtends: null,
    parseStatus: asset.parseStatus,
    hasJSDoc: asset.hasJSDoc,
    aliases: asset.aliases,
    usageLocations: asset.usageLocations,
    usageCount: asset.usageCount,
    dependencyModules: asset.dependencyModules,
    declarationHash: asset.declarationHash,
    lineStart: asset.lineStart,
  }));

  const coverage = {
    scannedFiles: discovery.scannedFiles,
    assets: discovery.assets.length,
    reactComponents: discovery.assets.filter((asset) => asset.isReactComponent).length,
    publicComponents: discovery.assets.filter((asset) => asset.visibility === "public").length,
    moduleComponents: discovery.assets.filter((asset) => asset.visibility === "module").length,
    privateComponents: discovery.assets.filter((asset) => asset.visibility === "private").length,
    hooks: discovery.hooks.length,
    styleAssets: styleAssets.length,
    byModule: countBy(discovery.assets, (asset) => asset.moduleGroup),
    byLayer: countBy(discovery.assets, (asset) => asset.layer),
    byCatalogScope: countBy(discovery.assets, (asset) => asset.catalogScope),
    byReuseGroup: countBy(discovery.assets, (asset) => asset.reuseGroup),
    byPreview: countBy(discovery.assets, (asset) => asset.previewCapability),
    byParseStatus: countBy(discovery.assets, (asset) => asset.parseStatus),
  };

  const hash = createHash("sha256");
  hash.update(discovery.inputHash);
  hash.update(JSON.stringify([...reviews]));
  hash.update(css.inputHash);
  hash.update(readSource(TOKENS_PATH));
  hash.update(readSource(THEMES_PATH));
  hash.update(JSON.stringify(COMPONENT_LIBRARY_CONFIG));
  hash.update(JSON.stringify(styleAssets));
  hash.update(COMPONENT_LIBRARY_CONFIG.scannerVersion);
  // 真实场景缩略缓存也必须随 Adapter/场景/宿主变化失效；生成的缓存映射不参与自身指纹。
  const hashPreviews = (dir) => {
    for (const item of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(dir, item.name);
      if (item.isDirectory()) hashPreviews(path);
      else if (/\.(ts|tsx|css)$/.test(item.name) && !/\.(test|generated)\./.test(item.name)) hash.update(readSource(path));
    }
  };
  hashPreviews(join(ROOT, "src/components/component-library/preview"));

  return {
    meta: {
      generatedAt: new Date().toISOString().slice(0, 10),
      sourceHash: hash.digest("hex").slice(0, 16),
      inputHash: discovery.inputHash.slice(0, 16),
      configHash: createHash("sha256")
        .update(JSON.stringify(COMPONENT_LIBRARY_CONFIG))
        .digest("hex")
        .slice(0, 16),
      scannerVersion: COMPONENT_LIBRARY_CONFIG.scannerVersion,
      thumbnailComponents: COMPONENT_LIBRARY_CONFIG.thumbnailComponents.map((key) => `taskdock:${key}`),
      counts: {
        components: components.length,
        assets: discovery.assets.length,
        reactComponents: coverage.reactComponents,
        publicComponents: coverage.publicComponents,
        hooks: discovery.hooks.length,
        tokens: tokens.length,
        styleAssets: styleAssets.length,
        scannedFiles: discovery.scannedFiles,
      },
      coverage,
      exportedComponents: publicAssets.map((asset) => asset.name).sort(),
    },
    components,
    assets: discovery.assets,
    hooks: discovery.hooks,
    styleAssets,
    tokens,
  };
}

function countBy(items, keyOf) {
  const map = {};
  for (const item of items) {
    const key = keyOf(item) ?? "unknown";
    map[key] = (map[key] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(map).sort(([a], [b]) => a.localeCompare(b)));
}

function renderTypeScript(manifest) {
  return renderManifestOutputs(manifest);
}

function main() {
  const check = process.argv.includes("--check");
  const manifest = buildManifest();
  const rendered = renderTypeScript(manifest);
  try { writeManifestOutputs(dirname(OUT_PATH), rendered, { check }); }
  catch (error) { console.error(error.message); process.exit(1); }

  if (check) {
    console.log(
      `组件 Manifest 已同步：${manifest.meta.counts.assets} 个资产 / ` +
        `${manifest.meta.counts.reactComponents} 个 React 组件 / ${manifest.meta.counts.tokens} 个 Token`,
    );
    return;
  }

  console.log(
    `已生成 ${OUT_PATH.replace(ROOT + "\\", "").replace(ROOT + "/", "")}：` +
      `${manifest.meta.counts.assets} 个资产 / ${manifest.meta.counts.reactComponents} 个 React 组件 / ` +
      `${manifest.meta.counts.styleAssets} 个样式资产 / ${manifest.meta.counts.tokens} 个 Token`,
  );
}

main();
