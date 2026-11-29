//! 外部项目扫描编排：Rust 授权/取文件 → TypeScript AST 解析 → 单事务提交。
//!
//! 为什么解析在渲染进程：Rust 侧没有可用的 TS 解析器（未引入 swc/oxc），
//! 用正则冒充 Props 解析会伪造类型。TypeScript 编译器 API 是项目已有依赖，
//! 只在用户主动扫描时动态加载，页面本身不承担该体积。
//!
//! 安全：文件内容来自 Rust 的受限读取（根目录校验、符号链接跳过、大小/数量上限）；
//! 这里只做文本解析，不 eval、不 import 用户模块、不写用户目录。

import type { ComponentPropMeta, ScannedComponentMeta } from "./manifestTypes";
import {
  commitComponentScan,
  prepareComponentScan,
  type ScanCommitResult,
} from "./ipc";

export interface ScanProgress {
  phase: "prepare" | "parse" | "commit";
  done: number;
  total: number;
}

export interface ScanOutcome {
  result: ScanCommitResult;
  components: number;
  tokens: number;
  truncated: boolean;
  warnings: string[];
}

type TsModule = typeof import("typescript");

let cachedTs: TsModule | null = null;

async function loadTypeScript(): Promise<TsModule> {
  if (cachedTs) return cachedTs;
  const module = await import("typescript");
  cachedTs = (module as { default?: TsModule }).default ?? (module as unknown as TsModule);
  return cachedTs;
}

function yieldToUi(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => resolve());
    else setTimeout(resolve, 0);
  });
}

function jsDocText(ts: TsModule, node: import("typescript").Node): string {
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
  const parts = typeText.split("|").map((part) => part.trim());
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
  if (typeText === "boolean") return "switch";
  if (typeText === "number") return "number";
  if (typeText === "string") return "text";
  return "readonly";
}

function collectDefaults(ts: TsModule, file: import("typescript").SourceFile): Map<string, string> {
  const defaults = new Map<string, string>();
  const visit = (node: import("typescript").Node) => {
    if (
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node)
    ) {
      const param = node.parameters?.[0];
      if (param && ts.isObjectBindingPattern(param.name)) {
        for (const element of param.name.elements) {
          if (!element.initializer) continue;
          const key = element.propertyName ?? element.name;
          if (ts.isIdentifier(key)) defaults.set(key.text, element.initializer.getText());
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return defaults;
}

function parsePropsMembers(
  ts: TsModule,
  decl: import("typescript").InterfaceDeclaration | import("typescript").TypeAliasDeclaration | null,
  defaults: Map<string, string>,
): { props: ComponentPropMeta[]; propsTypeName: string | null } {
  if (!decl) return { props: [], propsTypeName: null };
  let members: import("typescript").PropertySignature[] = [];
  if (ts.isInterfaceDeclaration(decl)) {
    members = decl.members.filter((member): member is import("typescript").PropertySignature =>
      ts.isPropertySignature(member),
    );
  } else if (decl.type && ts.isTypeLiteralNode(decl.type)) {
    members = decl.type.members.filter((member): member is import("typescript").PropertySignature =>
      ts.isPropertySignature(member),
    );
  } else if (decl.type && ts.isIntersectionTypeNode(decl.type)) {
    const literal = decl.type.types.find((part) => ts.isTypeLiteralNode(part));
    if (literal && ts.isTypeLiteralNode(literal)) {
      members = literal.members.filter((member): member is import("typescript").PropertySignature =>
        ts.isPropertySignature(member),
      );
    }
  }

  const props = members.map((member) => {
    const typeText = member.type ? member.type.getText().replace(/\s+/g, " ").trim() : "unknown";
    const values = unionValues(typeText);
    const name = member.name && ts.isIdentifier(member.name) ? member.name.text : member.name.getText();
    return {
      name,
      type: typeText,
      required: !member.questionToken,
      defaultValue: defaults.get(name) ?? null,
      description: jsDocText(ts, member).split("\n")[0] ?? "",
      values,
      control: controlFor(typeText, values),
    };
  });
  return { props, propsTypeName: decl.name.text };
}

function findPropsDeclaration(
  ts: TsModule,
  file: import("typescript").SourceFile,
  typeName: string,
) {
  let found: import("typescript").InterfaceDeclaration | import("typescript").TypeAliasDeclaration | null = null;
  for (const statement of file.statements) {
    if (
      (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) &&
      statement.name.text === typeName
    ) {
      found = statement;
      break;
    }
  }
  return found;
}

function unwrapComponentFunction(
  ts: TsModule,
  node: import("typescript").Expression,
): import("typescript").ArrowFunction | import("typescript").FunctionExpression | null {
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return node;
  if (ts.isCallExpression(node)) {
    for (const argument of node.arguments) {
      const inner = unwrapComponentFunction(ts, argument);
      if (inner) return inner;
    }
  }
  return null;
}

function isExportModifier(ts: TsModule, node: import("typescript").Node): boolean {
  return (ts.getModifiers(node as import("typescript").HasModifiers) ?? []).some(
    (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
  );
}

function isDefaultModifier(ts: TsModule, node: import("typescript").Node): boolean {
  return (ts.getModifiers(node as import("typescript").HasModifiers) ?? []).some(
    (modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword,
  );
}

function propTypeNameOf(
  ts: TsModule,
  fn: import("typescript").ArrowFunction | import("typescript").FunctionExpression | import("typescript").FunctionDeclaration,
): string | null {
  const param = fn.parameters?.[0];
  if (!param || !param.type) return null;
  if (ts.isTypeReferenceNode(param.type)) return param.type.typeName.getText();
  return null;
}

function parseComponentFile(
  ts: TsModule,
  relativePath: string,
  content: string,
  contentHash: string,
): ScannedComponentMeta[] {
  if (/\.(test|spec|stories)\.(tsx?|jsx?)$/.test(relativePath)) return [];

  const file = ts.createSourceFile(relativePath, content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const defaults = collectDefaults(ts, file);
  const fallbackDescription = headerSummary(content);
  const seen = new Set<string>();
  const components: ScannedComponentMeta[] = [];

  const push = (
    name: string,
    exportKind: ScannedComponentMeta["exportKind"],
    node: import("typescript").Node,
    fn: import("typescript").ArrowFunction | import("typescript").FunctionExpression | import("typescript").FunctionDeclaration | null,
  ) => {
    if (!name || seen.has(name)) return;
    seen.add(name);
    const typeName = fn ? propTypeNameOf(ts, fn) : null;
    const decl = typeName ? findPropsDeclaration(ts, file, typeName) : null;
    const parsed = parsePropsMembers(ts, decl, defaults);
    const lineStart = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
    components.push({
      id: `${relativePath}#${name}`,
      sourceId: "",
      name,
      exportName: name,
      exportKind,
      relativeFilePath: relativePath,
      lineStart,
      category: "unknown",
      categoryOrigin: "detected",
      description: jsDocText(ts, node).split("\n")[0] || fallbackDescription,
      props: parsed.props,
      propsTypeName: parsed.propsTypeName,
      parseStatus: parsed.propsTypeName ? "complete" : "partial",
      contentHash,
      previewMode: "metadata_only",
    });
  };

  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name && isExportModifier(ts, statement)) {
      push(statement.name.text, isDefaultModifier(ts, statement) ? "default" : "named", statement, statement);
      continue;
    }
    if (ts.isVariableStatement(statement) && isExportModifier(ts, statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name) || !declaration.initializer) continue;
        const fn = unwrapComponentFunction(ts, declaration.initializer);
        if (!fn) continue;
        push(declaration.name.text, "named", statement, fn);
      }
      continue;
    }
    if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      for (const element of statement.exportClause.elements) {
        if (element.isTypeOnly) continue;
        const exported = element.name.text;
        if (!/^[A-Z]/.test(exported)) continue;
        push(exported, "reexport", statement, null);
      }
    }
  }

  return components;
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

export async function scanLocalProject(
  sourceId: string,
  onProgress?: (progress: ScanProgress) => void,
): Promise<ScanOutcome> {
  onProgress?.({ phase: "prepare", done: 0, total: 1 });
  const prepared = await prepareComponentScan(sourceId);
  const ts = await loadTypeScript();

  const components: ScannedComponentMeta[] = [];
  const tokens: ReturnType<typeof parseCssTokens> = [];
  const warnings = [...prepared.errors];
  let parsedFiles = 0;

  for (let index = 0; index < prepared.files.length; index += 1) {
    const file = prepared.files[index];
    if (/\.(tsx?|jsx?)$/.test(file.relativePath)) {
      try {
        components.push(...parseComponentFile(ts, file.relativePath, file.content, file.contentHash));
        parsedFiles += 1;
      } catch {
        warnings.push(`${file.relativePath}: 解析失败（已跳过该文件）`);
      }
    } else if (file.relativePath.endsWith(".css")) {
      tokens.push(...parseCssTokens(file.relativePath, file.content, file.contentHash));
      parsedFiles += 1;
    } else {
      continue;
    }
    if (index % 20 === 0) {
      onProgress?.({ phase: "parse", done: index + 1, total: prepared.files.length });
      await yieldToUi();
    }
  }

  const status: "succeeded" | "partial" = prepared.truncated || warnings.length ? "partial" : "succeeded";
  onProgress?.({ phase: "commit", done: prepared.files.length, total: prepared.files.length });
  const result = await commitComponentScan({
    sourceId,
    scanId: prepared.scanId,
    status,
    filesSeen: prepared.filesSeen,
    filesParsed: parsedFiles,
    truncated: prepared.truncated,
    errors: warnings.slice(0, 50),
    components: components.map((component) => ({ ...component, sourceId })),
    tokens: tokens.slice(0, 4000),
  });

  return {
    result,
    components: components.length,
    tokens: tokens.length,
    truncated: prepared.truncated,
    warnings,
  };
}

/** 供 UI 显示：把后端条目补上 `sourceId`（查询已带，防御式归一）。 */
export function normalizeScanned(rows: ScannedComponentMeta[], sourceId: string): ScannedComponentMeta[] {
  return rows.map((row) => ({ ...row, sourceId: row.sourceId || sourceId }));
}
