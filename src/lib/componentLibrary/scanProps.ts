//! Props 保留源码类型和默认值；缺失依赖或未解析类型必须显式标为 partial。
import type { ComponentPropMeta } from "./manifestTypes";
import type { TsModule, TsNode } from "./scanProgram";
export type ComponentFunction = import("typescript").FunctionDeclaration | import("typescript").FunctionExpression | import("typescript").ArrowFunction;

export function jsDocText(ts: TsModule, node: TsNode): string {
  const docs = ts.getJSDocCommentsAndTags(node).filter((item) => ts.isJSDoc(item));
  const comment = docs[docs.length - 1]?.comment;
  return typeof comment === "string" ? comment.trim() : "";
}

export function unwrapComponentExpression(ts: TsModule, node: import("typescript").Expression): ComponentFunction | null {
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return node;
  if (ts.isParenthesizedExpression(node)) return unwrapComponentExpression(ts, node.expression);
  if (ts.isCallExpression(node)) {
    for (const argument of node.arguments) {
      const fn = unwrapComponentExpression(ts, argument);
      if (fn) return fn;
    }
  }
  return null;
}

function valuesOf(type: string): string[] | null {
  const parts = type.split("|").map((part) => part.trim()).filter((part) => part !== "undefined");
  if (parts.length < 2) return null;
  return parts.every((part) => /^"[^"]*"$|^-?\d+(\.\d+)?$/.test(part))
    ? parts.map((part) => part.replace(/^"|"$/g, "")) : null;
}

export function parseProps(ts: TsModule, checker: import("typescript").TypeChecker, fn: ComponentFunction | null, node: TsNode) {
  const diagnostics: string[] = [];
  const props: ComponentPropMeta[] = [];
  let propsTypeName: string | null = null;
  let type: import("typescript").Type | undefined;
  let location: TsNode = node;
  const defaults = new Map<string, string>();
  if (fn) {
    const param = fn.parameters[0];
    if (!param) return { props, propsTypeName, diagnostics };
    location = param;
    propsTypeName = param.type?.getText().replace(/\s+/g, " ") ?? null;
    type = checker.getTypeAtLocation(param);
    // React 的声明可能位于被排除的 node_modules；显式泛型仍是项目源码事实。
    if (!param.type && ts.isVariableDeclaration(node)) {
      const annotation = node.type && ts.isTypeReferenceNode(node.type) ? node.type.typeArguments?.[0] : undefined;
      const call = node.initializer && ts.isCallExpression(node.initializer) ? node.initializer : undefined;
      const generic = call?.typeArguments?.[/forwardRef$/.test(call.expression.getText()) ? 1 : 0];
      const explicit = annotation ?? generic;
      if (explicit) { type = checker.getTypeFromTypeNode(explicit); propsTypeName = explicit.getText(); }
    }
    if (ts.isObjectBindingPattern(param.name)) {
      for (const element of param.name.elements) {
        const name = element.propertyName ?? element.name;
        if (element.initializer && ts.isIdentifier(name)) defaults.set(name.text, element.initializer.getText());
      }
    }
  } else if (ts.isClassDeclaration(node)) {
    const argument = node.heritageClauses?.flatMap((clause) => [...clause.types]).find((entry) => entry.typeArguments?.length)?.typeArguments?.[0];
    if (argument) { propsTypeName = argument.getText(); type = checker.getTypeFromTypeNode(argument); location = argument; }
    else diagnostics.push("类组件未声明可解析的 Props 类型");
  } else diagnostics.push("包装组件的 Props 签名未解析");
  if (!type) return { props, propsTypeName, diagnostics };
  if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) diagnostics.push("Props 类型无法解析；请检查导入、项目别名或第三方类型声明");
  for (const symbol of type.getProperties().filter((item) => !item.getName().startsWith("__"))) {
    const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0] ?? location;
    const propType = checker.getTypeOfSymbolAtLocation(symbol, declaration);
    const typeText = checker.typeToString(propType, undefined, ts.TypeFormatFlags.NoTruncation).replace(/\s+/g, " ");
    if (propType.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) diagnostics.push(`${symbol.getName()}: 属性类型不完整`);
    const values = valuesOf(typeText);
    const base = typeText.replace(/\s*\|\s*(undefined|null)$/, "").trim();
    props.push({
      name: symbol.getName(), type: typeText, required: !(symbol.flags & ts.SymbolFlags.Optional),
      defaultValue: defaults.get(symbol.getName()) ?? null,
      description: jsDocText(ts, declaration).split("\n")[0] ?? "", values,
      control: values?.length && values.length <= 8 ? "select" : base === "boolean" ? "switch" : base === "number" ? "number" : base === "string" ? "text" : "readonly",
    });
  }
  return { props, propsTypeName, diagnostics };
}
