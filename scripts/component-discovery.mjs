//! 全项目组件资产发现（构建期）。
//!
//! 事实源：tsconfig + 配置根目录。使用 TypeScript Compiler API 和 TypeChecker，
//! 不执行任何项目代码；输出只包含元数据，不复制源码正文。
//!
//! 该模块被 `component-manifest.mjs` 调用，也可单独用于调试：
//!   node scripts/component-discovery.mjs --json

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

import { COMPONENT_LIBRARY_CONFIG } from "./component-library.config.mjs";
import { resolveComponentSymbol } from "./component-symbol-resolution.mjs";
import { buildDataContract } from "./component-data-contract.mjs";
import { capturePortableView } from "./component-portable-view.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const CURATED_COMPOSITE = new Set([
  "Dialog",
  "ConfirmDialog",
  "Popover",
  "DropdownMenu",
  "SplitButton",
  "DatePicker",
  "DateTimePicker",
  "SectionTabs",
  "SectionNavigation",
  "CollapsibleSection",
  "PageHeader",
  "WorkspacePanel",
  "DataCard",
  "ExpandableSideNavigation",
]);

const CURATED_PRIMITIVE = new Set([
  "Select",
  "Combobox",
  "NumberInput",
  "SearchField",
  "Checkbox",
  "Switch",
  "AgentIcon",
  "PointerClickIcon",
  "StatusBadge",
  "EmptyState",
]);

const PREVIEW_INTERACTIVE = new Set([
  "Select",
  "Combobox",
  "NumberInput",
  "SearchField",
  "DatePicker",
  "DateTimePicker",
  "Checkbox",
  "Switch",
  "MotionCheck",
  "MotionBackButton",
  "SplitButton",
  "Dialog",
  "ConfirmDialog",
  "Popover",
  "DropdownMenu",
  "Tooltip",
  "SectionTabs",
  "SectionNavigation",
  "EmptyState",
  "PageHeader",
  "CollapsibleSection",
  "ExpandableSideNavigation",
  "GroupBoardCard",
  "GroupBoardSunken",
  "InlineDisclosure",
  "TextNavigationButton",
]);

const PREVIEW_DISPLAY = new Set([
  "StatusBadge",
  "WorkspaceState",
  "WorkspacePanel",
  "DataCard",
  "Spinner",
  "LoadingState",
  "BootSplash",
  "WebsiteFavicon",
  "AgentIcon",
  "PointerClickIcon",
  "HomeChartIcon",
  "WorkbenchWindowIcon",
  "AppsBoxIcon",
  "ComponentHiveIcon",
  "WidgetCardsIcon",
  "WorkflowRouteIcon",
]);

function readText(path) {
  return readFileSync(path, "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
}

function hashText(text) {
  return createHash("sha256").update(text).digest("hex");
}

function toRel(path) {
  return relative(ROOT, path).replace(/\\/g, "/");
}

function isUnderRoot(rel) {
  return COMPONENT_LIBRARY_CONFIG.roots.some((root) => rel === root || rel.startsWith(`${root}/`));
}

function globToRegExp(pattern) {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "§§")
    .replace(/\*/g, "[^/]*")
    .replace(/§§/g, ".*")
    .replace(/\?/g, "[^/]");
  return new RegExp(`^${escaped}$`);
}

const EXCLUDE_PATTERNS = COMPONENT_LIBRARY_CONFIG.exclude.map(globToRegExp);

function isExcluded(rel) {
  if (
    rel.endsWith(".d.ts") ||
    /\/(test|tests|__tests__|__mocks__|fixtures|mocks|stories)\//.test(`/${rel}/`) ||
    /\.(test|spec|stories)\.(ts|tsx|js|jsx)$/.test(rel)
  ) {
    return true;
  }
  return EXCLUDE_PATTERNS.some((pattern) => pattern.test(rel));
}

function moduleGroupOf(rel) {
  const segments = rel.split("/");
  if (segments[0] !== "src") return "other";
  if (segments.length === 2) return "app";
  if (segments[1] === "components") {
    if (segments[2] === "ui") return "ui";
    if (segments[2] === "component-library") return "component-library";
    // src/components/TitleBar.tsx 这类根文件属于 components 模块，不能把文件名当模块名。
    if (segments.length <= 3) return "components";
    return segments[2] ?? "components";
  }
  if (segments[1] === "workbench") {
    if (segments[2] === "creative") return segments.length <= 4 ? "creative" : `creative/${segments[3]}`;
    return "workbench";
  }
  return segments[1] ?? "other";
}

function headerSummary(text) {
  const buffer = [];
  for (const line of text.split("\n").slice(0, 30)) {
    const match = line.match(/^\s*\/\/!\s?(.*)$/);
    if (match) {
      buffer.push(match[1].trim());
      continue;
    }
    if (buffer.length) break;
  }
  const joined = buffer.join(" ").replace(/\s+/g, " ").trim();
  if (!joined) return "";
  return (joined.split(/(?<=[。；;])/)[0] ?? joined).slice(0, 100);
}

function usageNotes(text) {
  const lines = [];
  for (const line of text.split("\n")) {
    if (line.startsWith("//!")) lines.push(line.replace(/^\/\/!\s?/, ""));
    else if (line.trim() && lines.length) break;
    else if (line.trim() && !line.startsWith("\uFEFF//!")) break;
  }
  return lines.join("\n").trim();
}

function jsDocText(node) {
  const docs = ts.getJSDocCommentsAndTags(node).filter((doc) => ts.isJSDoc(doc));
  if (!docs.length) return "";
  const comment = docs[docs.length - 1].comment;
  if (typeof comment === "string") return comment.trim();
  if (Array.isArray(comment)) {
    return comment.map((part) => (typeof part.text === "string" ? part.text : "")).join("").trim();
  }
  return "";
}

function portableTypePaths(text) {
  return text.replace(/import\((["'])([^"']+)\1\)/g, (original, quote, specifier) => {
    if (!isAbsolute(specifier)) return original;
    const normalized = specifier.replaceAll("\\", "/");
    const dependency = normalized.lastIndexOf("/node_modules/");
    const projectPath = toRel(specifier);
    const name = dependency >= 0 ? normalized.slice(dependency + "/node_modules/".length)
      : projectPath.startsWith("../") || isAbsolute(projectPath) ? basename(specifier) : projectPath;
    return "import(" + JSON.stringify(name) + ")";
  });
}

function displayType(type, checker) {
  try {
    return portableTypePaths(checker.typeToString(type, undefined, ts.TypeFormatFlags.NoTruncation)).replace(/\s+/g, " ").trim();
  } catch {
    return "unknown";
  }
}

function unionLiteralValues(type) {
  if (!(type.flags & ts.TypeFlags.Union)) return null;
  const values = [];
  for (const member of type.types) {
    // 可选属性会带 `undefined`；它不是可选值，不能因此丢掉整个字面量联合。
    if (member.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)) continue;
    if (member.flags & ts.TypeFlags.StringLiteral) values.push(member.value);
    else if (member.flags & ts.TypeFlags.NumberLiteral) values.push(String(member.value));
    else return null;
  }
  return values.length >= 2 ? values : null;
}

function controlFor(typeText, values) {
  if (values && values.length <= 12) return "select";
  const base = typeText.replace(/\s*\|\s*(undefined|null)$/, "").trim();
  if (base === "boolean") return "switch";
  if (base === "number") return "number";
  if (base === "string") return "text";
  return "readonly";
}

function collectDefaults(node) {
  const defaults = new Map();
  const collectFromFunction = (fn) => {
    if (!fn || !ts.isFunctionLike(fn)) return;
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
  } else if (ts.isVariableDeclaration(node)) {
    const initializer = node.initializer;
    if (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer)) {
      collectFromFunction(initializer);
    } else if (ts.isCallExpression(initializer)) {
      // memo(...) / forwardRef(...)：只认内部函数参数，不回退到整文件。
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

function importBindingsOf(file) {
  const bindings = new Map();
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const spec = statement.moduleSpecifier;
    if (!ts.isStringLiteral(spec)) continue;
    const clause = statement.importClause;
    if (!clause || clause.isTypeOnly) continue;
    if (clause.name) bindings.set(clause.name.text, { module: spec.text, name: "default" });
    if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      for (const element of clause.namedBindings.elements) {
        if (element.isTypeOnly) continue;
        bindings.set(element.name.text, { module: spec.text, name: element.propertyName?.text ?? element.name.text });
      }
    } else if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)) {
      bindings.set(clause.namedBindings.name.text, { module: spec.text, name: "*" });
    }
  }
  return bindings;
}

/**
 * 组件声明级依赖：只收集该声明体内实际引用的 import 绑定。
 * 整个文件的 import 不能冒充组件依赖；无法建立引用的绑定不会被计入。
 */
function dependencyAnalysisOf(node, bindings) {
  const modules = new Set();
  const usedBindings = new Set();
  const visit = (child) => {
    if (ts.isImportDeclaration(child)) return;
    if (ts.isIdentifier(child)) {
      const parent = child.parent;
      // 属性名 / 对象键 / 声明名不是对绑定的运行时引用。
      if (parent && ts.isPropertyAccessExpression(parent) && parent.name === child) return;
      if (parent && ts.isPropertyAssignment(parent) && parent.name === child) return;
      if (parent && ts.isJsxAttribute(parent) && parent.name === child) return;
      const binding = bindings.get(child.text);
      if (binding) {
        modules.add(binding.module);
        usedBindings.add(child.text);
      }
    }
    ts.forEachChild(child, visit);
  };
  visit(node);
  return {
    modules: [...modules].sort().slice(0, 20),
    usedBindings: [...usedBindings].sort(),
    scope: "declaration",
  };
}

function classifyLayer(rel, name, visibility, moduleGroup, category) {
  if (moduleGroup === "ui") {
    if (!visibility || visibility === "private") return "internal";
    if (CURATED_PRIMITIVE.has(name) || category === "basic") return "primitive";
    if (CURATED_COMPOSITE.has(name) || category === "composite") return "composite";
    return "composite";
  }
  if (/Page$|View$|WorkbenchShell|ComponentLibraryPanel/.test(name)) return "page";
  if (visibility === "private") return "internal";
  return "business";
}

function categoryOf(name, moduleGroup, configured) {
  if (configured) return { category: configured, origin: "configured" };
  if (["Tooltip", "StatusBadge", "EmptyState", "WorkspaceState"].includes(name)) return { category: "feedback", origin: "configured" };
  if (["SectionTabs", "SectionNavigation", "ExpandableSideNavigation"].includes(name)) return { category: "navigation", origin: "configured" };
  if (["PageHeader", "WorkspacePanel", "DataCard"].includes(name)) return { category: "layout", origin: "configured" };
  if (CURATED_PRIMITIVE.has(name)) return { category: "basic", origin: "configured" };
  if (CURATED_COMPOSITE.has(name)) return { category: "composite", origin: "configured" };
  // 不按名称或模块批量猜业务语义；无法确认保留 unknown。
  return { category: "unknown", origin: "detected" };
}

function catalogOf(stableKey, visibility, layer, moduleGroup) {
  const configuredGroup = COMPONENT_LIBRARY_CONFIG.reusableCatalog?.[stableKey];
  if (configuredGroup) {
    return {
      catalogScope: "reusable",
      reuseGroup: configuredGroup,
      catalogOrigin: "configured",
    };
  }
  if (visibility === "public" && layer !== "page") {
    if (layer === "business") {
      return { catalogScope: "reusable", reuseGroup: "business", catalogOrigin: "detected" };
    }
    return {
      catalogScope: "reusable",
      reuseGroup: layer === "composite" ? "composite" : moduleGroup === "workbench" ? "workspace-shared" : "public-ui",
      catalogOrigin: "detected",
    };
  }
  // module/private/page 未显式登记时不进入默认可复用目录。
  return { catalogScope: "engineering", reuseGroup: "none", catalogOrigin: "detected" };
}

function previewCapabilityFor(name, dependency, isPublic, stableKey) {
  // 自动发现只能给出能力标签；代码执行权只属于 publicIndexes 的静态白名单
  // 与显式登记的受控业务预览，不能仅凭名称或整文件文本命中。
  const controlled = COMPONENT_LIBRARY_CONFIG.controlledPreviews?.[stableKey];
  if (controlled) return { capability: controlled.capability, reason: controlled.reason ?? null };
  if (isPublic && PREVIEW_INTERACTIVE.has(name)) return { capability: "interactive", reason: null };
  if (isPublic && PREVIEW_DISPLAY.has(name)) return { capability: "display", reason: null };
  const hostBinding = dependency.usedBindings.some((binding) => /^use[A-Za-z]+Store$/.test(binding));
  const hostModule = dependency.modules.some(
    (module) =>
      module.startsWith("@tauri-apps/") ||
      /\/store\/(use|create)/.test(module) ||
      /\/lib\/bridge$/.test(module) ||
      /\/ipc$/.test(module),
  );
  if (hostBinding || hostModule) {
    return { capability: "host-required", reason: "组件声明依赖 Store/IPC/文件系统，需受控宿主适配器" };
  }
  return {
    capability: "metadata-only",
    reason: isPublic ? "未登记静态预览白名单" : "模块内部组件，未登记预览",
  };
}

function hasJsx(node) {
  let found = false;
  const visit = (child) => {
    if (found) return;
    if (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child) || ts.isJsxFragment(child)) {
      found = true;
      return;
    }
    ts.forEachChild(child, visit);
  };
  visit(node);
  return found;
}

function isComponentReturn(typeText) {
  return (
    /JSX\.Element|ReactElement|ReactNode|React\.ReactNode|Element$/.test(typeText) ||
    typeText === "any" ||
    typeText === "never"
  );
}

function isComponentName(name) {
  return Boolean(name) && /^[A-Z]/.test(name) && !/^use[A-Z]/.test(name);
}

function isReactClass(node) {
  if (!ts.isClassDeclaration(node) || !node.heritageClauses) return false;
  return node.heritageClauses.some((clause) =>
    clause.types.some((type) => /(^|\.)(PureComponent|Component)$/.test(type.expression.getText())),
  );
}

function isMemoOrForwardRefCall(node) {
  if (!ts.isCallExpression(node)) return false;
  const text = node.expression.getText();
  return /^(React\.)?(memo|forwardRef)$/.test(text) || /\.(memo|forwardRef)$/.test(text);
}

function isHocCall(node, checker) {
  if (!ts.isCallExpression(node)) return false;
  if (isMemoOrForwardRefCall(node)) return true;
  const callee = checker.getSymbolAtLocation(node.expression);
  if (!callee) return false;
  return callee.name === "memo" || callee.name === "forwardRef";
}

function isComponentExpression(node, checker) {
  if (!node) return false;
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return true;
  if (isMemoOrForwardRefCall(node)) return true;
  if (ts.isCallExpression(node) && isHocCall(node, checker)) return true;
  return false;
}

function createProgram(root) {
  const configPath = join(root, "tsconfig.json");
  const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
  if (configFile.error) throw new Error(ts.flattenDiagnosticMessageText(configFile.error.messageText, "\n"));
  const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, root);
  // 从生产文件与环境声明起步。编译器仍会解析它们实际导入的依赖。
  const rootNames = parsed.fileNames.filter((file) => file.endsWith(".d.ts") || !isExcluded(toRel(file)));
  return ts.createProgram({ rootNames, options: { ...parsed.options, noEmit: true } });
}

function symbolKey(symbol) {
  const declarations = symbol?.declarations ?? [];
  const decl = declarations[0];
  if (!decl) return "";
  return `${toRel(decl.getSourceFile().fileName)}::${symbol.getName()}`;
}

function resolveSymbol(checker, symbol) {
  return resolveComponentSymbol(checker, symbol);
}

function declarationName(node) {
  if (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) return node.name?.text ?? "default";
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) return node.name.text;
  return "default";
}

function declarationLine(node, file) {
  return file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
}

function findComponentDeclaration(checker, symbol) {
  const targets = symbol?.declarations ?? [];
  for (const decl of targets) {
    if (ts.isFunctionDeclaration(decl)) return decl;
    if (ts.isClassDeclaration(decl)) return decl;
    if (ts.isVariableDeclaration(decl)) return decl;
  }
  return null;
}

function componentTypeOf(checker, symbol, decl) {
  if (!symbol || !decl) return null;
  try {
    return checker.getTypeOfSymbolAtLocation(symbol, decl);
  } catch {
    return null;
  }
}

function signatureOf(checker, type) {
  if (!type) return null;
  const calls = type.getCallSignatures();
  return calls[0] ?? null;
}

function propsOfSignature(checker, signature, node) {
  if (!signature) return { props: [], propsTypeName: null, propsType: null };
  const param = signature.getParameters()[0];
  if (!param) return { props: [], propsTypeName: null, propsType: null };
  let propsType = null;
  try {
    propsType = paramsType(checker, param, node);
  } catch {
    propsType = null;
  }
  const paramDecl = param.valueDeclaration ?? param.declarations?.[0];
  const propsTypeName =
    paramDecl && ts.isParameter(paramDecl) && paramDecl.type
      ? paramDecl.type.getText().replace(/\s+/g, " ")
      : null;
  if (!propsType) return { props: [], propsTypeName, propsType: null };
  const symbols = propsType.getProperties();
  const props = symbols
    .map((prop) => {
      const propDecl = prop.valueDeclaration ?? prop.declarations?.[0] ?? node;
      let type = null;
      try {
        type = checker.getTypeOfSymbolAtLocation(prop, propDecl);
      } catch {
        type = null;
      }
      const typeText = type ? displayType(type, checker) : "unknown";
      const values = type ? unionLiteralValues(type) : null;
      return {
        name: prop.getName(),
        type: typeText,
        required: !(prop.flags & ts.SymbolFlags.Optional),
        description: propDecl ? jsDocText(propDecl).split("\n")[0] ?? "" : "",
        values,
        control: controlFor(typeText, values),
      };
    })
    .filter((prop) => !prop.name.startsWith("__"));
  return { props, propsTypeName, propsType };
}

function paramsType(checker, param, node) {
  const decl = param.valueDeclaration ?? param.declarations?.[0];
  if (decl && ts.isParameter(decl) && decl.type) {
    return checker.getTypeFromTypeNode(decl.type);
  }
  if (decl) {
    try {
      return checker.getTypeOfSymbolAtLocation(param, decl);
    } catch {
      /* fall through */
    }
  }
  return node ? checker.getTypeAtLocation(node) : null;
}

function detectComponent(checker, node, symbol) {
  if (ts.isFunctionDeclaration(node)) {
    if (!isComponentName(node.name?.text ?? "")) return false;
    const signature = checker.getSignatureFromDeclaration(node);
    if (!signature) return false;
    const returnType = displayType(signature.getReturnType(), checker);
    return isComponentReturn(returnType) || hasJsx(node.body);
  }
  if (ts.isClassDeclaration(node)) return isReactClass(node);
  if (ts.isVariableDeclaration(node)) {
    const name = node.name;
    if (!ts.isIdentifier(name) || !isComponentName(name.text) || !node.initializer) return false;
    if (isComponentExpression(node.initializer, checker)) {
      if (isMemoOrForwardRefCall(node.initializer) || isHocCall(node.initializer, checker)) return true;
      if (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer)) {
        return hasJsx(node.initializer.body) || (node.initializer.body && ts.isBlock(node.initializer.body) && hasJsx(node.initializer.body));
      }
    }
    const type = checker.getTypeAtLocation(node.name);
    const signature = signatureOf(checker, type);
    // 组件实例/图标选择结果（const Icon = map[k]）不是新的组件声明。
    // 显式模块别名保留身份；未知工厂只在语义签名可确认时登记，Context 不冒充组件。
    if (ts.isIdentifier(node.initializer)) return Boolean(signature) && isComponentReturn(displayType(signature.getReturnType(), checker));
    if (ts.isCallExpression(node.initializer) && signature && type.getSymbol()?.getName() !== "Context") {
      return isComponentReturn(displayType(signature.getReturnType(), checker));
    }
    return false;
  }
  return false;
}

function buildPublicSymbolSet(checker, program) {
  const set = new Set();
  for (const relativeIndex of COMPONENT_LIBRARY_CONFIG.publicIndexes) {
    const path = join(ROOT, relativeIndex);
    const source = program.getSourceFile(path);
    if (!source) continue;
    const moduleSymbol = checker.getSymbolAtLocation(source);
    if (!moduleSymbol) continue;
    for (const exported of checker.getExportsOfModule(moduleSymbol)) {
      const target = resolveSymbol(checker, exported);
      if (target) set.add(symbolKey(target));
    }
  }
  return set;
}

function buildAliasMap(checker, sourceFiles) {
  const aliases = new Map();
  const add = (target, name) => {
    const key = symbolKey(target);
    if (!key) return;
    const list = aliases.get(key) ?? [];
    if (!list.includes(name)) list.push(name);
    aliases.set(key, list);
  };
  for (const file of sourceFiles) {
    const moduleSymbol = checker.getSymbolAtLocation(file);
    if (!moduleSymbol) continue;
    for (const exported of checker.getExportsOfModule(moduleSymbol)) {
      const target = resolveSymbol(checker, exported);
      if (!target) continue;
      add(target, exported.getName());
    }
  }
  return aliases;
}

function buildUsageMap(checker, files) {
  const usage = new Map();
  const add = (target, file, line) => {
    const key = symbolKey(target);
    if (!key) return;
    const list = usage.get(key) ?? [];
    if (!list.some((item) => item.path === file && item.line === line)) list.push({ path: file, line });
    usage.set(key, list);
  };
  for (const file of files) {
    const source = file;
    const visit = (node) => {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        let symbol = null;
        if (ts.isIdentifier(node.tagName)) symbol = checker.getSymbolAtLocation(node.tagName);
        if (symbol) {
          const target = resolveSymbol(checker, symbol);
          if (target) add(target, toRel(source.fileName), declarationLine(node, source));
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return usage;
}

export function discoverComponentAssets({ includeUsage = true } = {}) {
  const program = createProgram(ROOT);
  const checker = program.getTypeChecker();
  const allSourceFiles = program
    .getSourceFiles()
    .filter((file) => {
      const rel = toRel(file.fileName);
      return rel.startsWith("src/") && /\.(tsx?|jsx?)$/.test(rel) && !isExcluded(rel);
    });
  const rootSourceFiles = allSourceFiles.filter((file) => isUnderRoot(toRel(file.fileName)));
  const publicSymbols = buildPublicSymbolSet(checker, program);
  const aliasMap = buildAliasMap(checker, allSourceFiles);
  const usageMap = includeUsage ? buildUsageMap(checker, allSourceFiles) : new Map();
  const records = new Map();
  const hookRecords = new Map();
  const unknownRecords = [];
  const declarationExports = (decl, key) => {
    const module = checker.getSymbolAtLocation(decl.getSourceFile());
    return module ? checker.getExportsOfModule(module)
      .filter((exported) => symbolKey(resolveSymbol(checker, exported)) === key)
      .map((exported) => exported.getName()) : [];
  };

  const addRecord = (symbol, node, file, displayName) => {
    const target = resolveSymbol(checker, symbol);
    const decl = findComponentDeclaration(checker, target);
    if (!target || !decl) return null;
    const declFile = decl.getSourceFile();
    const rel = toRel(declFile.fileName);
    if (!isUnderRoot(rel)) return null;
    const key = symbolKey(target);
    if (records.has(key)) {
      const existing = records.get(key);
      existing.aliases = [...new Set([...existing.aliases, displayName])];
      return existing;
    }
    if (!detectComponent(checker, decl, target)) return null;

    const assetType = "react-component";
    const moduleGroup = moduleGroupOf(rel);
    const publicAliases = aliasMap.get(key) ?? [];
    const visibility = publicSymbols.has(key) ? "public" : publicAliases.length ? "module" : "private";
    const type = componentTypeOf(checker, target, decl);
    const signature = signatureOf(checker, type);
    const { props, propsTypeName, propsType } = propsOfSignature(checker, signature, decl);
    const defaults = collectDefaults(decl);
    const withDefaults = props.map((prop) => ({ ...prop, defaultValue: defaults.get(prop.name) ?? null }));
    const text = readText(declFile.fileName);
    const description = jsDocText(decl).split("\n")[0]?.trim() || headerSummary(text);
    const declName = declarationName(decl);
    const name = declName === "default" ? displayName : declName;
    const stableKey = `${rel}#${declName}`;
    const categoryInfo = categoryOf(displayName, moduleGroup, COMPONENT_LIBRARY_CONFIG.categories?.[stableKey]);
    const layer = classifyLayer(rel, displayName, visibility, moduleGroup, categoryInfo.category);
    const dependency = dependencyAnalysisOf(decl, importBindingsOf(declFile));
    const preview = previewCapabilityFor(displayName, dependency, visibility === "public", stableKey);
    const catalog = catalogOf(stableKey, visibility, layer, moduleGroup);
    const usage = usageMap.get(key) ?? [];
    const aliases = [...new Set([displayName, ...publicAliases])].filter(Boolean);
    const localExports = declarationExports(decl, key);
    const record = {
      id: `taskdock:${stableKey}`,
      sourceKey: "builtin",
      stableKey,
      name,
      exportName: localExports.find((alias) => alias !== "default") ?? displayName,
      exportKind: localExports.includes("default") ? "default" : localExports.length ? "named" : "unknown",
      modulePath: rel,
      moduleGroup,
      assetType,
      isReactComponent: true,
      layer,
      visibility,
      catalogScope: catalog.catalogScope,
      reuseGroup: catalog.reuseGroup,
      catalogOrigin: catalog.catalogOrigin,
      previewCapability: preview.capability,
      previewReason: preview.reason,
      category: categoryInfo.category,
      categoryOrigin: categoryInfo.origin,
      description,
      usageNotes: usageNotes(text),
      propsTypeName,
      props: withDefaults,
      dataContract: buildDataContract(checker, { name, node: decl, propsType, signatures: type?.getCallSignatures() }),
      portableView: capturePortableView(decl, declFile),
      propsExtends: null,
      parseStatus: signature && (propsTypeName || withDefaults.length === 0) ? "complete" : "partial",
      hasJSDoc: Boolean(description),
      aliases,
      exportNames: localExports,
      usageLocations: usage.slice(0, 20),
      usageCount: usage.length,
      dependencyModules: dependency.modules,
      declarationHash: hashText(text),
      lineStart: declarationLine(decl, declFile),
      lineEnd: declFile.getLineAndCharacterOfPosition(decl.getEnd()).line + 1,
      unresolvedReason: null,
    };
    records.set(key, record);
    return record;
  };

  const addIfComponent = (symbol, node, file) => {
    if (!symbol) return false;
    const name = declarationName(node);
    if (!isComponentName(name)) return false;
    return Boolean(addRecord(symbol, node, file, name));
  };

  const addHook = (symbol, node) => {
    const name = declarationName(node);
    if (!/^use[A-Z]/.test(name) || !symbol) return;
    const target = resolveSymbol(checker, symbol);
    const decl = findComponentDeclaration(checker, target);
    if (!decl) return;
    const rel = toRel(decl.getSourceFile().fileName);
    const key = symbolKey(target);
    const hookType = componentTypeOf(checker, target, decl);
    const signature = signatureOf(checker, hookType);
    if (!signature || !isUnderRoot(rel) || hookRecords.has(key)) return;
    const aliases = aliasMap.get(key) ?? [];
    const localExports = declarationExports(decl, key);
    hookRecords.set(key, {
      id: `taskdock:${rel}#${name}`, name, modulePath: rel, assetType: "hook",
      moduleGroup: moduleGroupOf(rel), layer: "internal",
      visibility: publicSymbols.has(key) ? "public" : aliases.length ? "module" : "private",
      catalogScope: "engineering", reuseGroup: "none", catalogOrigin: "detected",
      previewCapability: "metadata-only", parseStatus: "partial",
      signature: portableTypePaths(checker.signatureToString(signature)), aliases,
      dataContract: buildDataContract(checker, { name, node: decl, signatures: hookType.getCallSignatures(), kind: "hook" }),
      exportName: localExports.find((alias) => alias !== "default") ?? name,
      exportNames: localExports,
      exportKind: localExports.includes("default") ? "default" : localExports.length ? "named" : "unknown",
      lineStart: declarationLine(decl, decl.getSourceFile()),
      lineEnd: decl.getSourceFile().getLineAndCharacterOfPosition(decl.getEnd()).line + 1,
      declarationHash: hashText(readText(decl.getSourceFile().fileName)),
      description: jsDocText(decl).split("\n")[0] ?? "",
      usageNotes: usageNotes(readText(decl.getSourceFile().fileName)),
    });
  };

  for (const file of rootSourceFiles) {
    const rel = toRel(file.fileName);
    const text = readText(file.fileName);
    const fileSymbol = checker.getSymbolAtLocation(file);
    const exportedSymbols = fileSymbol ? checker.getExportsOfModule(fileSymbol) : [];
    const exportedByTarget = new Map();
    for (const exported of exportedSymbols) {
      const target = resolveSymbol(checker, exported);
      if (!target) continue;
      const list = exportedByTarget.get(target) ?? [];
      list.push(exported.getName());
      exportedByTarget.set(target, list);
    }

    const visitDeclaration = (statement) => {
      if (ts.isFunctionDeclaration(statement) && statement.name) {
        const symbol = checker.getSymbolAtLocation(statement.name);
        if (symbol) addIfComponent(symbol, statement, file);
        addHook(symbol, statement);
      } else if (ts.isClassDeclaration(statement) && statement.name) {
        const symbol = checker.getSymbolAtLocation(statement.name);
        if (symbol) addIfComponent(symbol, statement, file);
      } else if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          if (!ts.isIdentifier(declaration.name)) continue;
          const symbol = checker.getSymbolAtLocation(declaration.name);
          if (symbol) addIfComponent(symbol, declaration, file);
          addHook(symbol, declaration);
        }
      } else if (ts.isExportAssignment(statement)) {
        const symbol = checker.getSymbolAtLocation(statement.expression);
        if (symbol) addIfComponent(symbol, statement.expression, file);
      }
      ts.forEachChild(statement, visitDeclaration);
    };
    file.statements.forEach(visitDeclaration);

    // 导出别名：只在目标声明位于扫描范围内时合并到已有记录，不重复造条目。
    for (const [target, names] of exportedByTarget) {
      const key = symbolKey(target);
      const record = records.get(key);
      if (record) {
        record.aliases = [...new Set([...record.aliases, ...names])].sort();
      }
    }

  }

  // 未导出但已识别的内部组件也进入 records；上面遍历已经覆盖同文件声明。
  const assets = [...records.values()];
  for (const asset of assets) {
    const owner = assets.find((candidate) => candidate.modulePath === asset.modulePath && candidate.visibility !== "private" && candidate.id !== asset.id);
    const configuredHost = COMPONENT_LIBRARY_CONFIG.hostPreviews?.[asset.stableKey];
    asset.hostComponentId = configuredHost?.componentId ?? (asset.visibility === "private" ? owner?.id ?? null : null);
    if (asset.hostComponentId) asset.hostPreviewKind = configuredHost?.kind ?? "owner";
    asset.hostRoute = asset.moduleGroup === "files" ? "files" : null;
  }
  assets.sort((a, b) => a.modulePath.localeCompare(b.modulePath) || a.name.localeCompare(b.name));

  return {
    program,
    checker,
    assets,
    hooks: [...hookRecords.values()].sort((a, b) => a.modulePath.localeCompare(b.modulePath) || a.name.localeCompare(b.name)),
    unknown: unknownRecords,
    scannedFiles: rootSourceFiles.length,
    sourceFiles: rootSourceFiles.map((file) => toRel(file.fileName)),
    inputHash: hashText(
      rootSourceFiles
        .map((file) => `${toRel(file.fileName)}:${hashText(readText(file.fileName))}`)
        .sort()
        .join("\n"),
    ),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = discoverComponentAssets();
  console.log(
    JSON.stringify(
      {
        scannedFiles: result.scannedFiles,
        components: result.assets.length,
        hooks: result.hooks.length,
        publicComponents: result.assets.filter((item) => item.visibility === "public").length,
        assets: result.assets,
      },
      null,
      2,
    ),
  );
}
