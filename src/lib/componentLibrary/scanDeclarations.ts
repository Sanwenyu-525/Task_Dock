//! 声明、导出与使用位置分三遍处理，避免 barrel 顺序影响索引身份。
import type { ExternalAssetMeta } from "./externalTypes";
import type { ScanFilePayload } from "./ipc";
import { isSource, virtualPath, type TsModule, type TsNode } from "./scanProgram";
import { jsDocText, parseProps, unwrapComponentExpression, type ComponentFunction } from "./scanProps";

function reactBody(ts: TsModule, node: TsNode): boolean {
  let found = false;
  const visit = (child: TsNode) => {
    if (found) return;
    if (child !== node && (ts.isFunctionDeclaration(child) || ts.isArrowFunction(child) || ts.isFunctionExpression(child))) {
      const mappedChildren = ts.isCallExpression(child.parent) && /\.(map|flatMap)$/.test(child.parent.expression.getText());
      if (!mappedChildren) return;
    }
    if (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child) || ts.isJsxFragment(child)
      || (ts.isCallExpression(child) && /(^|\.)createElement$/.test(child.expression.getText()))) { found = true; return; }
    ts.forEachChild(child, visit);
  };
  visit(node);
  return found;
}

function modifiers(ts: TsModule, node: TsNode) {
  const target = ts.isVariableDeclaration(node) ? node.parent.parent : node;
  return ts.canHaveModifiers(target) ? ts.getModifiers(target) ?? [] : [];
}

function symbolAt(ts: TsModule, checker: import("typescript").TypeChecker, node: TsNode) {
  const named = node as TsNode & { name?: TsNode };
  let symbol = checker.getSymbolAtLocation(named.name ?? node);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  return symbol;
}

function declarationKey(ts: TsModule, node: TsNode, name: string): string {
  const scopes: string[] = [];
  for (let parent = node.parent; parent && !ts.isSourceFile(parent); parent = parent.parent) {
    if ((ts.isFunctionDeclaration(parent) || ts.isClassDeclaration(parent)) && parent.name) scopes.unshift(parent.name.text);
    else if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) scopes.unshift(parent.name.text);
  }
  return [...scopes, name].join(".");
}

export function collectDeclarations(ts: TsModule, program: import("typescript").Program, files: ScanFilePayload[], deadline: number, shouldCancel: () => boolean) {
  const checker = program.getTypeChecker();
  const records: ExternalAssetMeta[] = [];
  const bySymbol = new Map<import("typescript").Symbol, ExternalAssetMeta>();
  const diagnostics: string[] = [];
  let budgetExceeded = false;
  const check = () => {
    if (shouldCancel()) { const error = new Error("扫描已取消"); error.name = "AbortError"; throw error; }
    if (performance.now() > deadline) { budgetExceeded = true; return false; }
    return true;
  };
  const sources = files.filter((file) => isSource(file.relativePath));
  for (const file of sources) {
    if (!check()) break;
    const source = program.getSourceFile(virtualPath(file.relativePath));
    if (!source) continue;
    const imports = source.statements.filter(ts.isImportDeclaration).map((item) => (item.moduleSpecifier as import("typescript").StringLiteral).text);
    const add = (node: TsNode, fn: ComponentFunction | null, name: string, forceComponent = false) => {
      const hook = /^use[A-Z0-9]/.test(name);
      const isClass = ts.isClassDeclaration(node) && Boolean(node.heritageClauses?.some((clause) => clause.types.some((entry) => /(^|\.)(Component|PureComponent)$/.test(entry.expression.getText()))));
      const typedReact = /\b(ReactElement|ReactNode|Element|FC|FunctionComponent)\b/.test((fn?.type ?? (ts.isVariableDeclaration(node) ? node.type : undefined))?.getText() ?? "");
      if (!hook && (!/^[A-Z]/.test(name) || (!forceComponent && !isClass && !typedReact && (!fn || !reactBody(ts, fn))))) return false;
      const mods = modifiers(ts, node);
      const isDefault = ts.isExportAssignment(node) || mods.some((item) => item.kind === ts.SyntaxKind.DefaultKeyword);
      const exported = isDefault || mods.some((item) => item.kind === ts.SyntaxKind.ExportKeyword);
      const parsed = parseProps(ts, checker, fn, node);
      const id = `${file.relativePath}#${declarationKey(ts, node, name)}`;
      const record: ExternalAssetMeta = {
        id, sourceId: "", name, exportName: isDefault ? "default" : name,
        exportKind: isDefault ? "default" : exported ? "named" : "unknown",
        relativeFilePath: file.relativePath,
        lineStart: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
        lineEnd: source.getLineAndCharacterOfPosition(node.getEnd()).line + 1,
        category: "unknown", categoryOrigin: "detected",
        description: jsDocText(ts, node).split("\n")[0] || file.content.split("\n").slice(0, 24).filter((line) => /^\s*\/\/!/.test(line)).map((line) => line.replace(/^\s*\/\/!\s?/, "")).join(" ").slice(0, 160),
        props: parsed.props, propsTypeName: parsed.propsTypeName,
        parseStatus: parsed.diagnostics.length ? "partial" : "complete", diagnostics: parsed.diagnostics,
        contentHash: file.contentHash, previewMode: "metadata_only", assetType: hook ? "hook" : "react-component",
        moduleGroup: file.relativePath.replace(/^src\//, "").split("/").slice(0, -1).join("/") || "root",
        layer: !exported ? "internal" : /(^|\/)ui\//.test(file.relativePath) ? "primitive" : /(Page|Panel)$/.test(name) ? "page" : "composite",
        visibility: exported ? "module" : "private", catalogScope: exported && !hook ? "reusable" : "engineering",
        reuseGroup: exported && !hook ? "composite" : "none", catalogOrigin: "detected",
        aliases: [name], exportNames: exported ? [isDefault ? "default" : name] : [], style: null,
        dependencyModules: imports, usageLocations: [],
      };
      records.push(record);
      const module = checker.getSymbolAtLocation(source);
      const symbol = symbolAt(ts, checker, node) ?? (isDefault && module ? checker.getExportsOfModule(module).find((item) => item.getName() === "default") : undefined);
      if (symbol) bySymbol.set(symbol, record);
      return true;
    };
    const visitDeclaration = (statement: TsNode) => {
      if (ts.isFunctionDeclaration(statement)) {
        add(statement, statement, statement.name?.text ?? "DefaultComponent");
      } else if (ts.isClassDeclaration(statement)) add(statement, null, statement.name?.text ?? "DefaultComponent");
      else if (ts.isVariableStatement(statement)) {
        for (const node of statement.declarationList.declarations) {
          if (!ts.isIdentifier(node.name) || !node.initializer) continue;
          const fn = unwrapComponentExpression(ts, node.initializer);
          const wrapper = ts.isCallExpression(node.initializer) && /(^|\.)(memo|forwardRef)$/.test(node.initializer.expression.getText());
          const semanticComponent = ts.isCallExpression(node.initializer)
            && checker.getTypeAtLocation(node.initializer).getCallSignatures().length > 0
            && node.initializer.arguments.some((argument) => {
              const symbol = symbolAt(ts, checker, argument);
              return symbol?.declarations?.some((declaration) => {
                if (ts.isFunctionDeclaration(declaration)) return reactBody(ts, declaration);
                if (ts.isVariableDeclaration(declaration) && declaration.initializer) {
                  const inner = unwrapComponentExpression(ts, declaration.initializer);
                  return inner && reactBody(ts, inner);
                }
                return false;
              });
            });
          const added = add(node, fn, node.name.text, Boolean(wrapper || semanticComponent));
          if (!added && /^[A-Z]/.test(node.name.text) && /\b(styled|with[A-Z]\w*|connect|inject|observer|lazy)\b/.test(node.initializer.getText())) {
            diagnostics.push(`${file.relativePath}:${node.name.text}: 无法静态确认包装或 CSS-in-JS 组件，未计入已发现组件`);
          }
        }
      } else if (ts.isExportAssignment(statement) && !ts.isIdentifier(statement.expression)) {
        const fn = unwrapComponentExpression(ts, statement.expression);
        add(statement, fn, "DefaultComponent", Boolean(ts.isCallExpression(statement.expression) && /(^|\.)(memo|forwardRef)$/.test(statement.expression.expression.getText())));
      }
      ts.forEachChild(statement, visitDeclaration);
    };
    ts.forEachChild(source, visitDeclaration);
  }
  // 模块最终导出包含 export star 和重命名；声明图已完整建立，不依赖遍历顺序。
  for (const file of sources) {
    if (!check()) break;
    const source = program.getSourceFile(virtualPath(file.relativePath));
    const module = source && checker.getSymbolAtLocation(source);
    if (!module) continue;
    for (const exported of checker.getExportsOfModule(module)) {
      const target = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
      const record = bySymbol.get(target);
      if (!record) continue;
      const name = exported.getName();
      if (!record.exportNames.includes(name)) record.exportNames.push(name);
      if (!record.aliases.includes(name)) record.aliases.push(name);
      if (record.exportKind === "unknown") { record.exportKind = name === "default" ? "default" : "named"; record.exportName = name; }
      if (/(^|\/)index\.[jt]sx?$/.test(file.relativePath)) record.visibility = "public";
      else if (record.visibility !== "public") record.visibility = "module";
      if (record.layer === "internal") record.layer = /(^|\/)ui\//.test(record.relativeFilePath) ? "primitive" : "composite";
      if (record.assetType === "react-component") { record.catalogScope = "reusable"; record.reuseGroup = "composite"; }
    }
  }
  for (const file of sources) {
    if (!check()) break;
    const source = program.getSourceFile(virtualPath(file.relativePath));
    if (!source) continue;
    const visit = (node: TsNode) => {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const symbol = symbolAt(ts, checker, node.tagName);
        const record = symbol && bySymbol.get(symbol);
        if (record && record.usageLocations.length < 200) record.usageLocations.push({ path: file.relativePath, line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1 });
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return { records, declarations: records.length, budgetExceeded, diagnostics };
}
