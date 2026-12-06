import type { CatalogAsset } from "./catalogModel";
import type { PreviewSession } from "./preview/usePreviewSession";
import { portableStylePrompt } from "./portableStylePrompt";

// Only copy plain fixture data. Omit callbacks, React elements and incomplete or oversized examples.
function exampleValue(value: unknown, depth = 0): unknown {
  if (value === null || typeof value === "boolean" || typeof value === "number") return value;
  if (typeof value === "string") return value.length <= 240 ? value : undefined;
  if (!value || typeof value !== "object" || depth >= 4 || "$$typeof" in value) return undefined;
  if (Array.isArray(value)) {
    if (value.length > 12) return undefined;
    const items = value.map(item => exampleValue(item, depth + 1));
    return items.some(item => item === undefined) ? undefined : items;
  }
  if (Object.getPrototypeOf(value) !== Object.prototype || Object.keys(value).length > 12) return undefined;
  const entries = Object.entries(value).map(([key, item]) => [key, exampleValue(item, depth + 1)]);
  return entries.some(([, item]) => item === undefined) ? undefined : Object.fromEntries(entries);
}

function scenarioBrief(session: PreviewSession): string[] {
  const examples: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(session.previewProps)) {
    const sample = exampleValue(value);
    if (sample !== undefined && JSON.stringify(sample).length <= 1200) examples[name] = sample;
  }
  const lines = [`场景「${session.scenario.title}」\n${session.scenario.description}`];
  if (Object.keys(examples).length) lines.push("示例输入\n" + JSON.stringify(examples));
  if (session.scenario.expectedInteractions.length) {
    lines.push("交互验收\n" + session.scenario.expectedInteractions.map(item =>
      `- ${item.label} → ${item.observable}`).join("\n"));
  }
  const otherStates = session.scenarios.filter(item => item.scenarioId !== session.scenarioId);
  if (otherStates.length) lines.push("其他已登记状态\n" + otherStates.map(item =>
    `- ${item.title}：${item.description}`).join("\n"));
  return lines;
}

function inputBrief(asset: CatalogAsset): string[] {
  const contract = asset.builtin?.dataContract;
  const lines: string[] = [];
  if (contract?.declaration) {
    lines.push("数据与回调约定（TypeScript 记法，可按目标语言转换）\n" + contract.declaration);
    if (contract.unresolved.length) lines.push("由接入方提供的类型或能力\n" + contract.unresolved.join("\n"));
  } else if (asset.signature) {
    lines.push("调用签名\n" + asset.signature.replace(/import\(["'][^"']+["']\)\./g, ""),
      "签名中的自定义业务类型由目标项目定义；按下述用途接入相应数据。");
  }
  const details: string[] = [];
  for (const prop of asset.props) {
    const literal = prop.defaultValue?.trim();
    const defaultText = literal && /^(?:true|false|null|undefined|-?\d+(?:\.\d+)?|\[\]|\{\}|["'][^"'\n]*["'])$/.test(literal) ? "默认 " + literal : "";
    const notes = [defaultText, prop.description].filter(Boolean).join("，");
    if (contract?.declaration) {
      if (notes) details.push(prop.name + "：" + notes);
    } else {
      const type = prop.type.replace(/import\(["'][^"']+["']\)\./g, "");
      details.push(`${prop.name}（${prop.required ? "必填" : "可选"}）：${type}${notes ? "；" + notes : ""}`);
    }
  }
  if (details.length) lines.push((contract?.declaration ? "字段说明" : "输入与回调") + "\n" + details.join("\n"));
  if (!contract && asset.props.length) lines.push("未展开的业务对象由调用方提供；实现时可用目标项目中等价的数据结构和回调。");
  if (!contract && !asset.props.length && !asset.signature) lines.push("这个条目未登记输入、输出或回调约定。实现前请向需求方确认需要传入的数据和期望结果。");
  return lines;
}

export function portableAssetPrompt(asset: CatalogAsset, root: Element | null | undefined,
  session: PreviewSession | undefined, appearance: string[]): string {
  const kind = { "react-component": "界面组件", hook: "React Hook", style: "样式规则", "design-token": "设计变量" }[asset.assetType];
  const lines = [`在目标项目中独立实现${kind} ${asset.name}。请依据以下规格，使用目标项目已有的技术栈和设计系统。`];
  if (asset.style || asset.token) {
    lines.push(...portableStylePrompt(asset, root));
  } else {
    if (asset.description) lines.push("用途\n" + asset.description);
    const view = asset.builtin?.portableView;
    if (view?.structure.length) lines.push("界面组成（包含按条件显示的元素）\n" + view.structure.join("、"));
    if (view?.actions.length) lines.push("控件与回调\n" + view.actions.map(action => "- " + action).join("\n"));
    lines.push(...inputBrief(asset));
    if (session) lines.push(...scenarioBrief(session));
    if (asset.assetType === "react-component" && !appearance.length) {
      lines.push("视觉细节按目标项目的字号、间距、颜色与圆角规范实现。");
    }
    if (asset.assetType === "hook") {
      lines.push("验收时从调用方传入示例参数，检查返回值及已说明的状态变化。未说明的业务规则和副作用由需求方补充。");
    } else if (!session?.scenario.expectedInteractions.length) {
      lines.push("验收时用目标项目的一组示例数据覆盖上述用途；有回调时记录触发动作和参数，检查页面反馈。");
    }
  }
  if (appearance.length) lines.push("当前预览样本的外观（用于对照，可适配目标容器）\n" + appearance.join("\n"));
  return lines.join("\n\n");
}
