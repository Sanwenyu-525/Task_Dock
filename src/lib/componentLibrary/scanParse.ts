//! 外部项目扫描解析内核（Worker 专用）。
//!
//! 本模块只在可终止的 Worker 中运行：Rust 授权/取文件后把内容交给 Worker，
//! 在这里创建 TypeScript Program/TypeChecker 并生成组件与 Token 索引。
//! 主线程不直接引用本模块的解析实现，避免同步长任务阻塞 UI。
//!
//! 安全：文件内容来自 Rust 的受限读取（根目录校验、符号链接跳过、大小/数量上限）；
//! 这里只做文本解析，不 eval、不 import 用户模块、不写用户目录。
//! 缓存随 Worker 生命周期存在；Worker 取消/异常终止时整体丢弃，不跨扫描污染。

import type { ComponentPropMeta, ScannedComponentMeta } from "./manifestTypes";
import type { ScanFilePayload } from "./ipc";

type TsModule = typeof import("typescript");
type TsNode = import("typescript").Node;
type ComponentFunction =
  | import("typescript").FunctionDeclaration
  | import("typescript").FunctionExpression
  | import("typescript").ArrowFunction;

let cachedTs: TsModule | null = null;

async function loadTypeScript(): Promise<TsModule> {
  if (cachedTs) return cachedTs;
  const module = await import("typescript");
  cachedTs = (module as { default?: TsModule }).default ?? (module as unknown as TsModule);
  return cachedTs;
}

function yieldToLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function abortError(): Error {
  const error = new Error("扫描已取消");
  error.name = "AbortError";
  return error;
}

function jsDocText(ts: TsModule, node: TsNode): string {
  const docs = ts.getJSDocCommentsAndTags(node).filter((doc) => ts.isJSDoc(doc));
  if (!docs.length) return "";
  const comment = docs[docs.length - 1].comment;
  if (typeof comment === "string") return comment.trim();
  return "";
}

function headerSummary(text: string): string {
  const buffer: string[] = [];
  for (const line of text.split("\n").slice(0, 24)) {
    const match = line.match(/^\s*\/\/!\s?(.*)$/);
    if (match) {
      buffer.push(match[1].trim());
      continue;
    }
    if (buffer.length) break;
  }
  const joined = buffer.join(" ").replace(/\s+/g, " ").trim();
  if (!joined) return "";
  return (joined.split(/(?<=[。；;])/)[0] ?? joined).slice(0, 90);
}

function unionValues(typeText: string): string[] | null {
  const parts = typeText.split("|").map((part) => part.trim()).filter((part) => part !== "undefined");
  if (parts.length < 2) return null;
  const values: string[] = [];
  for (const part of parts) {
    if (/^"[^"]*"$/.test(part)) values.push(part.slice(1, -1));
    else if (/^-?\d+(\.\d+)?$/.test(part)) values.push(part);
    else return null;
  }
  return values;
}

function controlFor(typeText: string, values: string[] | null): ComponentPropMeta["control"] {
  if (values && values.length && values.length <= 8) return "select";
  const base = typeText.replace(/\s*\|\s*(undefined|null)$/, "").trim();
  if (base === "boolean") return "switch";
  if (base === "number") return "number";
  if (base === "string") return "text";
  return "readonly";
}

function collectDefaults(ts: TsModule, node: TsNode): Map<string, string> {
  const defaults = new Map<string, string>();
  let fn: TsNode | null = null;
  if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)) {
    fn = node;
  } else if (ts.isVariableDeclaration(node) && node.initializer) {
    fn = unwrapComponentExpression(ts, node.initializer);
    if (!fn) {
      // export default memo(...) / forwardRef(...)：只解包内部函数。
      if (ts.isCallExpression(node.initializer)) {
        for (const argument of node.initializer.arguments) {
          const inner = unwrapComponentExpression(ts, argument);
          if (inner) {
            fn = inner;
            break;
          }
        }
      }
    }
  }
  if (!fn) return defaults;
  const param = (fn as ComponentFunction).parameters?.[0];
  if (param && ts.isObjectBindingPattern(param.name)) {
    for (const element of param.name.elements) {
      if (!element.initializer) continue;
      const key = element.propertyName ?? element.name;
      if (ts.isIdentifier(key)) defaults.set(key.text, element.initializer.getText());
    }
  }
  return defaults;
}

function isExcludedPath(path: string): boolean {
  return (
    /\.(test|spec|stories)\.(tsx?|jsx?)$/.test(path) ||
    /(__tests__|__mocks__|mocks?|fixtures?|previewFixtures|previewHarness|previewRegistry)/.test(path) ||
    /component-library\/preview\//.test(path)
  );
}

function isTypeScriptSource(path: string): boolean {
  return /\.(tsx?|jsx?)$/.test(path) && !path.endsWith(".d.ts") && !isExcludedPath(path);
}

function hasJsx(ts: TsModule, node: TsNode): boolean {
  let found = false;
  const visit = (child: TsNode) => {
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

function unwrapComponentExpression(
  ts: TsModule,
  node: import("typescript").Expression,
): ComponentFunction | null {
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return node;
  if (ts.isParenthesizedExpression(node)) return unwrapComponentExpression(ts, node.expression);
  if (ts.isCallExpression(node)) {
    for (const argument of node.arguments) {
      const inner = unwrapComponentExpression(ts, argument);
      if (inner) return inner;
    }
  }
  return null;
}

function isClassComponent(_ts: TsModule, node: import("typescript").ClassDeclaration): boolean {
  if (!node.heritageClauses) return false;
  return node.heritageClauses.some((clause) =>
    clause.types.some((type) => {
      const name = type.expression.getText();
      return /(^|\.)Component$|PureComponent|memo|forwardRef/.test(name);
    }),
  );
}

function signatureOf(
  _ts: TsModule,
  checker: import("typescript").TypeChecker,
  fn: ComponentFunction,
): import("typescript").Signature | null {
  try {
    return checker.getSignatureFromDeclaration(fn) ?? null;
  } catch {
    return null;
  }
}

function propsOfSignature(
  ts: TsModule,
  checker: import("typescript").TypeChecker,
  signature: import("typescript").Signature | null,
  componentNode: TsNode,
): { props: ComponentPropMeta[]; propsTypeName: string | null } {
  if (!signature) return { props: [], propsTypeName: null };
  const defaults = collectDefaults(ts, componentNode);
  const param = signature.getParameters()[0];
  if (!param) return { props: [], propsTypeName: null };
  const decl = param.valueDeclaration ?? param.declarations?.[0];
  let propsType: import("typescript").Type | null = null;
  let propsTypeName: string | null = null;
  try {
    propsType = decl ? checker.getTypeOfSymbolAtLocation(param, decl) : null;
    if (decl && "type" in decl && (decl as import("typescript").ParameterDeclaration).type) {
      propsTypeName = (decl as import("typescript").ParameterDeclaration).type!.getText().replace(/\s+/g, " ");
    }
  } catch {
    propsType = null;
  }
  if (!propsType) return { props: [], propsTypeName };
  const props = propsType
    .getProperties()
    .filter((symbol) => !symbol.getName().startsWith("__"))
    .map((symbol) => {
      const propDecl = symbol.valueDeclaration ?? symbol.declarations?.[0] ?? decl;
      let typeText = "unknown";
      let values: string[] | null = null;
      try {
        const type = checker.getTypeOfSymbolAtLocation(symbol, propDecl ?? (decl as TsNode));
        typeText = checker.typeToString(type, undefined, 1).replace(/\s+/g, " ").trim();
        values = unionValues(typeText);
      } catch {
        // 解析失败保持 unknown，不补假类型。
      }
      const name = symbol.getName();
      return {
        name,
        type: typeText,
        required: !(symbol.flags & 1 << 24), // SymbolFlags.Optional
        defaultValue: defaults.get(name) ?? null,
        description: propDecl ? jsDocText(ts, propDecl).split("\n")[0] ?? "" : "",
        values,
        control: controlFor(typeText, values),
      };
    });
  return { props, propsTypeName };
}

function componentNameOf(ts: TsModule, node: TsNode): string | null {
  if (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) return node.name?.text ?? null;
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) return node.name.text;
  return null;
}

function isExported(ts: TsModule, node: TsNode): boolean {
  return (ts.getModifiers(node as import("typescript").HasModifiers) ?? []).some(
    (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
  );
}

function isDefaultExport(ts: TsModule, node: TsNode): boolean {
  return (ts.getModifiers(node as import("typescript").HasModifiers) ?? []).some(
    (modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword,
  );
}

function symbolKey(ts: TsModule, checker: import("typescript").TypeChecker, node: TsNode): string | null {
  const nameNode =
    ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)
      ? node.name
      : ts.isVariableDeclaration(node)
        ? node.name
        : null;
  if (!nameNode) return null;
  const symbol = checker.getSymbolAtLocation(nameNode as TsNode);
  return symbol ? `${symbol.declarations?.[0]?.getSourceFile().fileName ?? ""}:${symbol.getName()}` : null;
}

export interface ScanComponentRecord extends ScannedComponentMeta {
  declarationPath: string;
  aliases: string[];
  exportNames: string[];
  declarationSymbol: string;
}

function buildVirtualProgram(
  ts: TsModule,
  files: ScanFilePayload[],
  sourceFileCache: Map<string, import("typescript").SourceFile>,
): {
  program: import("typescript").Program;
  checker: import("typescript").TypeChecker;
  sourceFiles: Map<string, import("typescript").SourceFile>;
  reused: number;
} {
  const contents = new Map<string, ScanFilePayload>();
  for (const file of files) {
    contents.set(file.relativePath.replace(/\\/g, "/"), file);
  }
  const options: import("typescript").CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler ?? ts.ModuleResolutionKind.NodeJs,
    jsx: ts.JsxEmit.ReactJSX,
    allowJs: true,
    noEmit: true,
    skipLibCheck: true,
    noLib: true,
    strict: false,
    isolatedModules: false,
  };
  const sourceFiles = new Map<string, import("typescript").SourceFile>();
  let reused = 0;
  const normalize = (fileName: string) => fileName.replace(/\\/g, "/");
  const host: import("typescript").CompilerHost = {
    fileExists: (fileName) => contents.has(normalize(fileName)),
    readFile: (fileName) => contents.get(normalize(fileName))?.content,
    getSourceFile: (fileName) => {
      const key = normalize(fileName);
      const entry = contents.get(key);
      if (!entry) return undefined;
      const cacheKey = `${key}@${entry.contentHash}`;
      const cached = sourceFileCache.get(cacheKey);
      if (cached) {
        reused += 1;
        sourceFiles.set(key, cached);
        return cached;
      }
      const parsed = ts.createSourceFile(
        key,
        entry.content,
        ts.ScriptTarget.Latest,
        true,
        key.endsWith(".jsx") || key.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      );
      sourceFileCache.set(cacheKey, parsed);
      sourceFiles.set(key, parsed);
      return parsed;
    },
    writeFile: () => undefined,
    getDefaultLibFileName: () => "lib.d.ts",
    getCurrentDirectory: () => "",
    getCanonicalFileName: (fileName) => normalize(fileName),
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
  };
  const roots = [...contents.keys()].filter(isTypeScriptSource);
  const program = ts.createProgram({ rootNames: roots, options, host });
  return { program, checker: program.getTypeChecker(), sourceFiles, reused };
}

function collectComponentRecords(
  ts: TsModule,
  program: import("typescript").Program,
  checker: import("typescript").TypeChecker,
  files: ScanFilePayload[],
  budgetDeadline: number,
  shouldCancel?: () => boolean,
): { records: ScanComponentRecord[]; declarations: number; budgetExceeded: boolean } {
  const records = new Map<string, ScanComponentRecord>();
  const bySymbol = new Map<string, ScanComponentRecord>();
  const contents = new Map(files.map((file) => [file.relativePath.replace(/\\/g, "/"), file]));
  let declarations = 0;
  let budgetExceeded = false;

  for (const file of files) {
    if (shouldCancel?.()) throw abortError();
    if (!isTypeScriptSource(file.relativePath)) continue;
    if (performance.now() > budgetDeadline) {
      budgetExceeded = true;
      break;
    }
    const source = program.getSourceFile(file.relativePath.replace(/\\/g, "/"));
    if (!source) continue;
    const fallbackDescription = headerSummary(file.content);

    const consider = (
      node: TsNode,
      componentNode: TsNode,
      fn: ComponentFunction | import("typescript").ClassDeclaration | null,
      options: { name?: string; defaultExport?: boolean; allowNoFunction?: boolean } = {},
    ) => {
      const name = options.name ?? componentNameOf(ts, node);
      if (!name || !/^[A-Z]/.test(name)) return;
      const isClass = ts.isClassDeclaration(componentNode);
      if (!isClass && !fn && !options.allowNoFunction) return;
      const isFunction = Boolean(fn && !isClass);
      if (isFunction && !hasJsx(ts, componentNode)) return;
      declarations += 1;
      const signature = fn && !isClass ? signatureOf(ts, checker, fn as ComponentFunction) : null;
      const parsed = propsOfSignature(ts, checker, signature, componentNode);
      const lineStart = source.getLineAndCharacterOfPosition(componentNode.getStart(source)).line + 1;
      const symbol = symbolKey(ts, checker, node);
      const id = `${file.relativePath}#${name}`;
      const exportKind: ScanComponentRecord["exportKind"] = options.defaultExport
        ? "default"
        : isExported(ts, node)
          ? isDefaultExport(ts, node) ? "default" : "named"
          : "unknown";
      const record: ScanComponentRecord = {
        id,
        sourceId: "",
        name,
        exportName: options.defaultExport ? "default" : name,
        exportKind,
        relativeFilePath: file.relativePath,
        lineStart,
        category: "unknown",
        categoryOrigin: "detected",
        description: jsDocText(ts, node).split("\n")[0] || fallbackDescription,
        props: parsed.props,
        propsTypeName: parsed.propsTypeName,
        parseStatus: parsed.propsTypeName ? "complete" : "partial",
        contentHash: file.contentHash,
        previewMode: "metadata_only",
        declarationPath: file.relativePath,
        aliases: [name],
        exportNames: [],
        declarationSymbol: symbol ?? id,
      };
      records.set(id, record);
      if (symbol) bySymbol.set(symbol, record);
    };

    for (const statement of source.statements) {
      if (ts.isFunctionDeclaration(statement)) {
        consider(statement, statement, statement);
      } else if (ts.isClassDeclaration(statement)) {
        if (isClassComponent(ts, statement)) consider(statement, statement, statement);
      } else if (ts.isExportAssignment(statement)) {
        const fn = unwrapComponentExpression(ts, statement.expression);
        const base = file.relativePath.split("/").pop()?.replace(/\.\w+$/, "") ?? "Anonymous";
        const name = base.replace(/(^|-|_|\.)(\w)/g, (_all, _sep, letter: string) => letter.toUpperCase());
        if (fn) consider(statement, fn, fn, { name: name || "Anonymous", defaultExport: true });
        else if (ts.isCallExpression(statement.expression)) {
          const callee = statement.expression.expression.getText();
          if (/\b(with[A-Z]|connect|inject|observer|memo|forwardRef)/.test(callee)) {
            consider(statement, statement.expression, null, {
              name: name || "Anonymous",
              defaultExport: true,
              allowNoFunction: true,
            });
          }
        } else if (ts.isIdentifier(statement.expression)) {
          const symbol = checker.getSymbolAtLocation(statement.expression);
          if (symbol) {
            const key = symbolKey(ts, checker, symbol.declarations?.[0] ?? statement.expression);
            const record = key ? bySymbol.get(key) : undefined;
            if (record) {
              record.exportKind = "default";
              record.exportName = "default";
              if (!record.exportNames.includes("default")) record.exportNames.push("default");
            }
          }
        }
      } else if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          if (!ts.isIdentifier(declaration.name) || !declaration.initializer) continue;
          if (!/^[A-Z]/.test(declaration.name.text)) continue;
          const fn = unwrapComponentExpression(ts, declaration.initializer);
          if (fn) consider(declaration, fn, fn);
          else if (ts.isCallExpression(declaration.initializer)) {
            let found = false;
            for (const arg of declaration.initializer.arguments) {
              const inner = unwrapComponentExpression(ts, arg);
              if (inner) {
                consider(declaration, inner, inner);
                found = true;
                break;
              }
            }
            const callee = declaration.initializer.expression.getText();
            if (!found && /\b(with[A-Z]|connect|inject|observer)/.test(callee)) {
              consider(declaration, declaration.initializer, null, { allowNoFunction: true });
            }
          }
        }
      }
    }

    // export { X as Y }, export { default as Z } from "./x", export * as NS from "./x"
    for (const statement of source.statements) {
      if (!ts.isExportDeclaration(statement)) continue;
      const moduleSymbol = statement.moduleSpecifier
        ? checker.getSymbolAtLocation(statement.moduleSpecifier)
        : checker.getSymbolAtLocation(source);
      const exports = moduleSymbol ? checker.getExportsOfModule(moduleSymbol) : [];
      for (const exported of exports) {
        let target = exported;
        if (target.flags & ts.SymbolFlags.Alias) {
          try {
            target = checker.getAliasedSymbol(target);
          } catch {
            continue;
          }
        }
        const targetRecord = bySymbol.get(
          `${target.declarations?.[0]?.getSourceFile().fileName ?? ""}:${target.getName()}`,
        );
        if (!targetRecord) continue;
        const exportName = exported.getName();
        if (!targetRecord.exportNames.includes(exportName)) targetRecord.exportNames.push(exportName);
        if (exportName !== targetRecord.name && !targetRecord.aliases.includes(exportName)) {
          targetRecord.aliases.push(exportName);
        }
        if (exportName === "default") targetRecord.exportKind = "default";
        else if (targetRecord.exportKind === "unknown") targetRecord.exportKind = "named";
      }
    }
    void contents.get(file.relativePath);
  }

  return { records: [...records.values()], declarations, budgetExceeded };
}

function categorizeToken(name: string, value: string): string {
  if (/radius|corner/.test(name)) return "radius";
  if (/shadow|elevation/.test(name)) return "shadow";
  if (/(^|--)(font|type|text-size|text-weight|leading|line-height|tracking)/.test(name)) return "typography";
  if (/duration|ease|delay|transition/.test(name)) return "motion";
  if (/(space|gap|pad|inset|margin|indent)/.test(name)) return "spacing";
  if (/(color|surface|bg|background|text|border|accent|fill|stroke|danger|success|warning|info)/.test(name)) return "color";
  if (/^(#|rgb|hsl|color-mix)/.test(value)) return "color";
  return "other";
}

function parseCssTokens(
  relativePath: string,
  content: string,
  contentHash: string,
): Array<{
  tokenName: string;
  category: string;
  rawValue: string;
  themeName: string | null;
  relativeFilePath: string;
  line: number | null;
  contentHash: string;
}> {
  const tokens = [];
  const stack: string[] = [];
  const lines = content.replace(/\/\*[\s\S]*?\*\//g, "").split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const declaration = line.match(/^\s*(--[A-Za-z0-9-_]+)\s*:\s*(.+?);\s*$/);
    if (declaration) {
      const selector = stack.length ? stack[stack.length - 1] : ":root";
      const themeName = /data-(theme|preset|material)/.test(selector) ? selector : null;
      tokens.push({
        tokenName: declaration[1],
        category: categorizeToken(declaration[1], declaration[2].trim()),
        rawValue: declaration[2].trim(),
        themeName,
        relativeFilePath: relativePath,
        line: index + 1,
        contentHash,
      });
      continue;
    }
    const open = line.match(/([^{}]+)\{/);
    if (open) stack.push(open[1].trim().replace(/\s+/g, " "));
    if (/\}/.test(line)) {
      const closes = (line.match(/\}/g) ?? []).length;
      for (let i = 0; i < closes; i += 1) stack.pop();
    }
  }
  return tokens;
}

export interface ParsedToken {
  tokenName: string;
  category: string;
  rawValue: string;
  themeName: string | null;
  relativeFilePath: string;
  line: number | null;
  contentHash: string;
}

export interface ScanParseCache {
  sourceFiles: Map<string, import("typescript").SourceFile>;
}

export interface ParseScanOptions {
  /** 解析预算；耗尽时保留 partial 语义。 */
  budgetMs?: number;
  signal?: AbortSignal;
  /** Worker 取消消息驱动的协作取消。 */
  shouldCancel?: () => boolean;
  /** SourceFile 缓存；Worker 生命周期内复用，取消时随 Worker 丢弃。 */
  cache?: ScanParseCache;
  onProgress?: (done: number, total: number) => void;
}

export interface ParseScanResult {
  components: ScanComponentRecord[];
  tokens: ParsedToken[];
  declarations: number;
  filesParsed: number;
  filesSkipped: number;
  reusedFiles: number;
  budgetExceeded: boolean;
  skippedReasons: Record<string, number>;
  importsResolved: number;
  importsUnresolved: number;
  errors: string[];
}

export function createScanParseCache(): ScanParseCache {
  return { sourceFiles: new Map() };
}

/**
 * 在 Worker 内执行完整解析：Program/TypeChecker → 组件记录 → Token → 导入解析。
 * 检查点之间让出事件循环，保证取消消息与预算能在文件边界生效；
 * 真正的硬中断由主线程终止 Worker 完成。
 */
export async function parseScanFiles(
  files: ScanFilePayload[],
  options: ParseScanOptions = {},
): Promise<ParseScanResult> {
  const startedAt = performance.now();
  const budgetDeadline = startedAt + (options.budgetMs ?? 30_000);
  const shouldCancel = () =>
    Boolean(options.signal?.aborted || options.shouldCancel?.());
  const cache = options.cache ?? createScanParseCache();
  const ts = await loadTypeScript();
  if (shouldCancel()) throw abortError();

  const errors: string[] = [];
  const skippedReasons: Record<string, number> = {};
  let filesSkipped = 0;
  let filesParsed = 0;
  let budgetExceeded = false;

  // 第一遍：建立全项目语义图；跨文件 Props 必须靠 Program/TypeChecker，单文件 AST 不够。
  const { program, checker, reused } = buildVirtualProgram(ts, files, cache.sourceFiles);
  const componentPass = collectComponentRecords(
    ts,
    program,
    checker,
    files,
    budgetDeadline,
    shouldCancel,
  );
  const components = componentPass.records;
  budgetExceeded = componentPass.budgetExceeded;

  const tokens: ParsedToken[] = [];
  for (let index = 0; index < files.length; index += 1) {
    if (shouldCancel()) throw abortError();
    if (performance.now() > budgetDeadline) {
      budgetExceeded = true;
      break;
    }
    const file = files[index];
    if (!isTypeScriptSource(file.relativePath) && !file.relativePath.endsWith(".css")) {
      filesSkipped += 1;
      const reason = isExcludedPath(file.relativePath) ? "excluded" : "unsupported";
      skippedReasons[reason] = (skippedReasons[reason] ?? 0) + 1;
      continue;
    }
    try {
      if (file.relativePath.endsWith(".css")) {
        tokens.push(...parseCssTokens(file.relativePath, file.content, file.contentHash));
      }
      filesParsed += 1;
    } catch {
      errors.push(`${file.relativePath}: 解析失败（已跳过该文件）`);
    }
    if (index % 20 === 0) {
      options.onProgress?.(index + 1, files.length);
      await yieldToLoop();
    }
  }

  // 导出别名：把同一声明上的多个导出合并，避免 barrel export 重复计数。
  const unique = new Map<string, ScanComponentRecord>();
  for (const component of components) {
    const existing = unique.get(component.id);
    if (existing) {
      existing.aliases = [...new Set([...existing.aliases, ...component.aliases])];
      existing.exportNames = [...new Set([...existing.exportNames, ...component.exportNames])];
    } else {
      unique.set(component.id, component);
    }
  }
  const finalComponents = [...unique.values()];
  for (const component of finalComponents) {
    if (component.exportNames.length && component.exportKind === "unknown") {
      component.exportKind = "named";
    }
  }

  // 只解析相对导入；未解析的三方依赖只记录，不伪造类型。
  let importsResolved = 0;
  const unresolved = new Set<string>();
  for (const file of files) {
    if (shouldCancel()) throw abortError();
    if (!isTypeScriptSource(file.relativePath)) continue;
    const source = program.getSourceFile(file.relativePath.replace(/\\/g, "/"));
    if (!source) continue;
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement) || !statement.moduleSpecifier) continue;
      const specifier = statement.moduleSpecifier.getText().replace(/["']/g, "");
      if (specifier.startsWith(".")) {
        const resolved = ts.resolveModuleName(
          specifier,
          source.fileName,
          program.getCompilerOptions(),
          {
            fileExists: (name) => Boolean(program.getSourceFile(name.replace(/\\/g, "/"))),
            readFile: () => undefined,
          },
        ).resolvedModule;
        if (resolved) importsResolved += 1;
        else unresolved.add(`${file.relativePath}:${specifier}`);
      }
    }
  }

  return {
    components: finalComponents,
    tokens,
    declarations: componentPass.declarations,
    filesParsed,
    filesSkipped,
    reusedFiles: reused,
    budgetExceeded,
    skippedReasons,
    importsResolved,
    importsUnresolved: unresolved.size,
    errors,
  };
}
