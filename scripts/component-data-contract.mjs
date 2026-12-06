//! 离线导出有界、自包含的数据形状；只消费 TypeChecker，不执行项目代码。
import ts from "typescript";

const LIMITS = { depth: 5, nodes: 260, fields: 36, definitions: 18, union: 24, characters: 14000 };
const BUILTINS = new Set(["Array", "ReadonlyArray", "Promise", "PromiseLike", "Map", "ReadonlyMap", "Set", "ReadonlySet", "Record", "Partial", "Required", "Readonly", "Pick", "Omit", "Exclude", "Extract", "NonNullable"]);
const NATIVE = new Set(["Date", "RegExp", "URL", "URLSearchParams", "File", "Blob", "AbortSignal", "ArrayBuffer", "Uint8Array"]);
const identifier = (value) => /^[A-Za-z_$][\w$]*$/.test(value) ? value : JSON.stringify(value);
const typeName = (value) => value.replace(/[^\w$]/g, "_").replace(/^(?=\d)/, "_") || "Data";

/** 返回的声明不含项目 import；未解析或受预算限制的部分必须与声明一起交付。 */
export function buildDataContract(checker, { name, node, propsType, signatures, kind = "component" }) {
  const unresolved = new Set();
  const definitions = new Map();
  const names = new Set();
  const boundParameters = new Set(kind === "component" ? signatures?.[0]?.typeParameters ?? [] : []);
  let nodes = 0;
  const withParameters = (parameters, build) => {
    const added = (parameters ?? []).filter((parameter) => !boundParameters.has(parameter));
    added.forEach((parameter) => boundParameters.add(parameter));
    try { return build(); } finally { added.forEach((parameter) => boundParameters.delete(parameter)); }
  };
  const recordUnresolved = (message) => unresolved.add(unresolved.size < 24 ? message : "其余复杂或超预算结构未完整展开，调用侧需逐项补齐实际契约。");
  const missing = (label, reason) => {
    recordUnresolved(`${label}：${reason}，调用侧需提供实际数据或适配。`);
    return "unknown";
  };
  const symbolOf = (type) => type.aliasSymbol ?? type.getSymbol();
  const external = (symbol) => symbol?.declarations?.some((decl) => decl.getSourceFile().isDeclarationFile);
  const locationOf = (symbol) => symbol.valueDeclaration ?? symbol.declarations?.[0] ?? node;
  const argsOf = (type) => type.aliasSymbol ? type.aliasTypeArguments ?? []
    : (type.flags & ts.TypeFlags.Object) && (type.objectFlags & ts.ObjectFlags.Reference) ? checker.getTypeArguments(type) : [];
  const generics = (parameters, depth) => !parameters?.length ? "" : "<" + parameters.map((parameter) => {
    const constraint = checker.getBaseConstraintOfType(parameter);
    const fallback = checker.getDefaultFromTypeParameter(parameter);
    return `${typeName(parameter.symbol?.getName() ?? "T")}${constraint ? ` extends ${render(constraint, depth, "泛型约束")}` : ""}${fallback ? ` = ${render(fallback, depth, "泛型默认值")}` : ""}`;
  }).join(", ") + ">";

  const signatureText = (signature, depth, label, arrow = true) => {
    const parameters = signature.getParameters();
    if (parameters.length > 16) return missing(label, "函数参数超过导出上限");
    return withParameters(signature.typeParameters, () => {
      const values = parameters.map((parameter, index) => {
        const decl = locationOf(parameter);
        const rest = ts.isParameter(decl) && decl.dotDotDotToken;
        const optional = !rest && ((parameter.flags & ts.SymbolFlags.Optional) || (ts.isParameter(decl) && (decl.questionToken || decl.initializer)));
        const parameterName = /^__\d+$/.test(parameter.getName()) ? `arg${index + 1}` : parameter.getName();
        return `${rest ? "..." : ""}${identifier(parameterName)}${optional ? "?" : ""}: ${render(checker.getTypeOfSymbolAtLocation(parameter, decl), depth, `${label}.${parameterName}`)}`;
      });
      return `${generics(signature.typeParameters, depth)}(${values.join(", ")})${arrow ? " => " : ": "}${render(signature.getReturnType(), depth, `${label} 返回值`)}`;
    });
  };

  const named = (type, symbol, depth, label) => {
    let entry = definitions.get(symbol);
    if (!entry) {
      if (definitions.size >= LIMITS.definitions) return missing(label, "关联类型超过导出上限");
      const base = typeName(symbol.getName());
      let unique = base;
      for (let suffix = 2; names.has(unique); suffix++) unique = `${base}${suffix}`;
      names.add(unique);
      entry = { name: unique, declaration: "" };
      definitions.set(symbol, entry);
      const declared = checker.getDeclaredTypeOfSymbol(symbol);
      const decl = symbol.declarations?.find((item) => ts.isInterfaceDeclaration(item) || ts.isTypeAliasDeclaration(item));
      const parameters = decl?.typeParameters?.map((parameter) => checker.getTypeAtLocation(parameter));
      // 独立命名声明只能引用自身泛型，不能泄露组件或外层函数的类型参数。
      const outer = [...boundParameters];
      boundParameters.clear();
      entry.declaration = withParameters(parameters, () => `type ${unique}${generics(parameters, depth)} = ${render(declared, depth, unique, true)};`);
      outer.forEach((parameter) => boundParameters.add(parameter));
    }
    const arguments_ = argsOf(type);
    return entry.name + (arguments_.length ? `<${arguments_.map((argument) => render(argument, depth, label)).join(", ")}>` : "");
  };

  function render(type, depth, label, inline = false) {
    if (!type) return missing(label, "静态类型缺失");
    if (++nodes > LIMITS.nodes || depth > LIMITS.depth) return missing(label, "嵌套结构达到导出预算");
    const flags = type.flags;
    if (flags & ts.TypeFlags.TypeParameter) return boundParameters.has(type) ? typeName(type.symbol?.getName() ?? "T")
      : missing(label, `泛型参数 ${typeName(type.symbol?.getName() ?? "T")} 来自外层上下文`);
    if (flags & ts.TypeFlags.StringLiteral) return JSON.stringify(type.value);
    if (flags & ts.TypeFlags.NumberLiteral) return String(type.value);
    if (flags & ts.TypeFlags.BooleanLiteral) return type.intrinsicName;
    for (const [flag, text] of [[ts.TypeFlags.String, "string"], [ts.TypeFlags.Number, "number"], [ts.TypeFlags.Boolean, "boolean"], [ts.TypeFlags.BigInt, "bigint"], [ts.TypeFlags.ESSymbol, "symbol"], [ts.TypeFlags.Void, "void"], [ts.TypeFlags.Undefined, "undefined"], [ts.TypeFlags.Null, "null"], [ts.TypeFlags.Never, "never"]]) {
      if (flags & flag) return text;
    }
    if (flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return missing(label, "源码为 any、unknown 或依赖未解析");
    const symbol = symbolOf(type);
    const symbolName = symbol?.getName() ?? "";
    const arguments_ = argsOf(type);
    const fromLibrary = external(symbol);
    const selectedFields = fromLibrary && (symbolName === "Pick" || symbolName === "Omit") && type.getProperties().length > 0;
    if (BUILTINS.has(symbolName) && fromLibrary && !selectedFields) {
      const argumentsText = arguments_.map((argument) => render(argument, depth, label));
      if ((symbolName === "Record" && argumentsText[0] === "unknown") ||
          ((symbolName === "Pick" || symbolName === "Omit") && argumentsText[1] === "unknown")) {
        return missing(label, "键的类型无法在独立声明中确定");
      }
      return `${symbolName}<${argumentsText.join(", ")}>`;
    }
    if (NATIVE.has(symbolName) && external(symbol)) return symbolName;
    if (/^(HTML\w*Element|SVG\w*Element|Element|Node|Event|Document|Window)$/.test(symbolName) && external(symbol)) {
      recordUnresolved(`${symbolName}：浏览器原生对象，调用侧需提供对应运行环境与真实对象。`);
      return symbolName;
    }
    // 外部的有限字面量联合可直接交付；ReactNode、事件等外部对象不向依赖内部递归。
    const literalsOnly = type.isUnion() && type.types.every((part) => part.flags & (ts.TypeFlags.Literal | ts.TypeFlags.Null | ts.TypeFlags.Undefined));
    if (fromLibrary && !literalsOnly && !selectedFields) {
      // TypeScript 用本机声明路径命名模块对象，提示词使用对应的属性名。
      return missing(symbol.flags & ts.SymbolFlags.Module ? label : symbolName || label, "外部依赖类型未展开");
    }
    if (!inline && !selectedFields && symbol && symbolName !== "__type" && symbolName !== "__object"
      && symbol.declarations?.some((decl) => ts.isInterfaceDeclaration(decl) || ts.isTypeAliasDeclaration(decl))) {
      return named(type, symbol, depth, label);
    }
    if (type.isUnion() || type.isIntersection()) {
      if (type.types.length > LIMITS.union) return missing(label, "联合或交叉分支超过导出上限");
      return "(" + type.types.map((part) => render(part, depth, label)).join(type.isUnion() ? " | " : " & ") + ")";
    }
    if (checker.isTupleType(type)) {
      const elements = checker.getTypeArguments(type);
      const flags_ = type.target.elementFlags;
      return (type.target.readonly ? "readonly [" : "[") + elements.map((element, index) => {
        const value = render(element, depth, `${label}[${index}]`);
        return flags_[index] & ts.ElementFlags.Rest ? `...${value}[]` : value + (flags_[index] & ts.ElementFlags.Optional ? "?" : "");
      }).join(", ") + "]";
    }
    if (checker.isArrayType(type)) return `Array<${render(checker.getTypeArguments(type)[0], depth, `${label} 元素`)}>`;
    if (!(flags & ts.TypeFlags.Object)) return missing(label, "复杂条件、索引或模板类型无法安全展开");
    if (type.objectFlags & ts.ObjectFlags.Mapped && !type.getProperties().length && !checker.getIndexInfosOfType(type).length) {
      return missing(label, "泛型映射结构无法安全展开");
    }
    const calls = type.getCallSignatures();
    const properties = type.getProperties().filter((property) => !property.getName().startsWith("__"));
    if (calls.length && !properties.length) {
      if (calls.length > 6) return missing(label, "函数重载超过导出上限");
      return calls.map((call) => `(${signatureText(call, depth + 1, label)})`).join(" & ");
    }
    const fields = properties.slice(0, LIMITS.fields).map((property) => {
      const declaration = locationOf(property);
      const value = render(checker.getTypeOfSymbolAtLocation(property, declaration), depth + 1, `${label}.${property.getName()}`);
      return `${identifier(property.getName())}${property.flags & ts.SymbolFlags.Optional ? "?" : ""}: ${value};`;
    });
    if (properties.length > LIMITS.fields) {
      missing(label, `还有 ${properties.length - LIMITS.fields} 个字段未导出`);
      fields.push("/* 其余字段待调用侧补齐，见 unresolved。 */");
    }
    for (const index of checker.getIndexInfosOfType(type)) {
      fields.push(`[key: ${render(index.keyType, depth, `${label} 索引`)}]: ${render(index.type, depth + 1, `${label} 索引值`)};`);
    }
    for (const call of calls.slice(0, 6)) fields.push(`${signatureText(call, depth + 1, label, false)};`);
    if (calls.length > 6) missing(label, "部分函数重载未导出");
    if (type.getConstructSignatures().length) missing(label, "构造器签名未导出");
    return fields.length ? `{ ${fields.join(" ")} }` : missing(label, "没有可静态导出的字段");
  }

  const rootName = typeName(name + (kind === "hook" ? "" : "Props"));
  names.add(rootName);
  let root;
  if (kind === "hook") {
    root = signatures?.length ? `type ${rootName} = ${signatures.slice(0, 6).map((signature) => `(${signatureText(signature, 0, name)})`).join(" & ")};`
      : `type ${rootName} = ${missing(name, "Hook 签名无法解析")};`;
    if (signatures?.length > 6) missing(name, "部分 Hook 重载未导出");
  } else {
    const value = propsType ? render(propsType, 0, name, true) : signatures?.[0]?.getParameters().length === 0
      ? "{}" : missing(name, "组件 Props 无法解析");
    root = `type ${rootName}${generics(signatures?.[0]?.typeParameters, 0)} = ${value};`;
  }
  const declaration = [root, ...[...definitions.values()].map((entry) => entry.declaration)].join("\n");
  if (declaration.length > LIMITS.characters) {
    return { declaration: `type ${rootName} = unknown;`, unresolved: [`${rootName}：完整数据结构超过导出长度预算，调用侧需提供数据契约。`] };
  }
  return { declaration, unresolved: [...unresolved] };
}
