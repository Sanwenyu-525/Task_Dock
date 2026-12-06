//! 物理声明身份解析：TS 导出别名及 React.lazy 的静态默认导入指向同一声明。
import ts from "typescript";

export function resolveComponentSymbol(checker, symbol, seen = new Set()) {
  if (!symbol || seen.has(symbol)) return symbol;
  seen.add(symbol);
  if (symbol.flags & ts.SymbolFlags.Alias) {
    try { return resolveComponentSymbol(checker, checker.getAliasedSymbol(symbol), seen); }
    catch { return symbol; }
  }
  const decl = symbol.valueDeclaration ?? symbol.declarations?.[0];
  if (!decl || !ts.isVariableDeclaration(decl) || !decl.initializer || !ts.isCallExpression(decl.initializer)) return symbol;
  const call = decl.initializer;
  let callee = checker.getSymbolAtLocation(call.expression);
  if (callee?.flags & ts.SymbolFlags.Alias) callee = checker.getAliasedSymbol(callee);
  const fromReact = callee?.declarations?.some((node) => /node_modules\/(?:@types\/)?react\//.test(node.getSourceFile().fileName.replaceAll("\\", "/")));
  if (callee?.name !== "lazy" || !fromReact) return symbol;
  const loader = call.arguments[0];
  if (!loader || !(ts.isArrowFunction(loader) || ts.isFunctionExpression(loader))) return symbol;
  const body = ts.isBlock(loader.body) ? loader.body.statements.find(ts.isReturnStatement)?.expression : loader.body;
  if (!body || !ts.isCallExpression(body) || body.expression.kind !== ts.SyntaxKind.ImportKeyword) return symbol;
  const specifier = body.arguments[0];
  if (!specifier || !ts.isStringLiteral(specifier)) return symbol;
  const module = checker.getSymbolAtLocation(specifier);
  const target = module && checker.getExportsOfModule(module).find((item) => item.name === "default");
  return target ? resolveComponentSymbol(checker, target, seen) : symbol;
}
