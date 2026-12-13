import type { CatalogAsset } from "./catalogModel";
import type { PreviewSession } from "./preview/usePreviewSession";
import { portableStylePrompt } from "./portableStylePrompt";
import { acceptanceRules, promptHeader, promptQuality, registeredBehavior, targetInstructions, type AssetPromptOptions, type AssetPromptQuality } from "./promptRules";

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

function scenarioBrief(session: PreviewSession, quality: AssetPromptQuality): string[] {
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
  if (quality >= 2 && otherStates.length) lines.push("其他已登记状态\n" + otherStates.map(item =>
    `- ${item.title}：${item.description}`).join("\n"));
  return lines;
}

function inputBrief(asset: CatalogAsset, quality: AssetPromptQuality): string[] {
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
    if (quality === 1 && !contract?.declaration && !prop.required) continue;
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
  session: PreviewSession | undefined, appearance: string[], options?: AssetPromptOptions): string {
  const quality = promptQuality(options);
  const kind = { "react-component": "界面组件", hook: "React Hook", style: "样式规则", "design-token": "设计变量" }[asset.assetType];
  const lines = [promptHeader(quality), `在目标项目中独立实现${kind} ${asset.name}。采用需求方已确认的信息；未知项按后文标注处理。`, "来源与登记事实"];
  if (asset.style || asset.token) {
    lines.push(...portableStylePrompt(asset, root, quality));
  } else {
    if (asset.description) lines.push("用途\n" + asset.description);
    const view = asset.builtin?.portableView;
    if (view?.structure.length) lines.push("界面组成（包含按条件显示的元素）\n" + view.structure.join("、"));
    if (view?.actions.length) lines.push("控件与回调\n" + view.actions.map(action => "- " + action).join("\n"));
    lines.push(...inputBrief(asset, quality));
    if (session) lines.push("场景登记（预期，不代表已测试）", ...scenarioBrief(session, quality));
    if (asset.assetType === "react-component" && !appearance.length) {
      lines.push("当前预览未采样外观；以下目标适配要求不是实测结果。");
    }
  }
  lines.push(...registeredBehavior(asset, quality));
  if (appearance.length) lines.push("当前预览样本的外观（实测，仅此画布；可适配目标容器）\n" + appearance.join("\n"));
  lines.push(quality === 1 ? "未验证与未知：未提供的信息不得当作源事实。"
    : "未验证与未知：未登记的输入、业务行为和其他场景未核实；预期交互和局部实测都不等于全环境通过。");
  lines.push(...targetInstructions(asset, "portable", options), ...acceptanceRules(asset, quality));
  return lines.join("\n\n");
}
