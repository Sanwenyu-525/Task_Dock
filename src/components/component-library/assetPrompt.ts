import type { ComponentPropMeta } from "../../lib/componentLibrary/manifestTypes";
import type { CatalogAsset } from "./catalogModel";
import type { PreviewSession } from "./preview/usePreviewSession";
import { portableAssetPrompt } from "./portableAssetPrompt";
import { acceptanceRules, promptHeader, promptQuality, registeredBehavior, targetInstructions, type AssetPromptOptions } from "./promptRules";
export type { AssetPromptOptions, AssetPromptQuality } from "./promptRules";

type ExportContract = Pick<CatalogAsset, "modulePath" | "name" | "exportName" | "exportKind"> &
  Partial<Pick<CatalogAsset, "visibility" | "props" | "sourceId">> & { assetType?: string };

export function importExample(asset: ExportContract): string | null {
  if (asset.visibility === "private" || asset.exportKind === "unknown" ||
      (asset.assetType && !["react-component", "hook"].includes(asset.assetType))) return null;
  const path = "./" + asset.modulePath.replace(/\.(?:[jt]sx?)$/, "");
  const symbol = asset.exportName === "default" ? asset.name : asset.exportName;
  if (!/^[A-Za-z_$][\w$]*$/.test(symbol)) return null;
  return asset.exportKind === "default" ? `import ${symbol} from "${path}";` :
    asset.exportKind === "named" ? `import { ${symbol} } from "${path}";` : null;
}

export function buildUsageExampleFrom(asset: ExportContract): string {
  const statement = importExample(asset);
  if (!statement) return `声明位置 ${asset.modulePath}。通过所属模块或公开入口使用。`;
  const binding = asset.exportName === "default" ? asset.name : asset.exportName;
  const attributes = (asset.props ?? []).filter(prop => prop.required)
    .map(prop => ` ${prop.name}={${prop.name}}`).join("");
  return [statement, "// 生成骨架：导入路径以项目根为基准。按调用文件换算路径并提供必填参数。",
    asset.assetType === "hook" ? `// 在组件或自定义 Hook 内调用 ${binding}，参数见声明。` : `<${binding}${attributes} />`].join("\n");
}

export function buildUsageExample(asset: CatalogAsset): string {
  if (asset.token) return `var(${asset.token.name})`;
  if (asset.style) {
    const rule = `/* ${asset.style.source} */\n${asset.style.selector} { ${asset.style.declarations ?? "/* 声明见源码 */"} }`;
    return (asset.style.context ?? []).reduceRight((content, condition) => condition + " {\n" + content + "\n}", rule);
  }
  return buildUsageExampleFrom(asset);
}

function describeProp(prop: ComponentPropMeta): string {
  return `${prop.name} (${prop.type}，${prop.required ? "必填" : "可选"}${prop.defaultValue !== null ? "，默认 " + prop.defaultValue : ""})${prop.description ? "：" + prop.description : ""}`;
}

function previewAppearance(root?: Element | null): string[] {
  const target = root?.querySelector(".cl-file-toolbar-sample .fw-toolbar") ?? root?.querySelector(".cl-preview-fill > :first-child, .cl-preview-intrinsic > :first-child, .cl-style-stage > :first-child");
  if (!target || target.closest("[inert]") || target.matches(".cl-preview-loading, [role=alert]")) return [];
  const samples = [target, ...Array.from(target.querySelectorAll("button, input, select, [role=combobox], svg")).slice(0, 4)];
  return samples.filter(el => el.getClientRects().length > 0).map(el => {
    const css = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return `${el.tagName.toLowerCase()}：${Math.round(rect.width)}×${Math.round(rect.height)}px，布局 ${css.display}，间距 ${css.gap}，内边距 ${css.padding}，文字 ${css.fontSize}/${css.fontWeight} ${css.color}，背景 ${css.backgroundColor}，边框 ${css.border}，圆角 ${css.borderRadius}`;
  });
}

export function assetPrompt(asset: CatalogAsset, mode: "reuse" | "portable", root?: Element | null,
  session?: PreviewSession, options?: AssetPromptOptions): string {
  const quality = promptQuality(options);
  if (mode === "portable") {
    const appearance = quality > 1 && ((asset.assetType === "react-component" && session) || asset.style) ? previewAppearance(root) : [];
    return portableAssetPrompt(asset, quality > 1 ? root : null, session, appearance, options);
  }
  const reach = {global:"全局公共", shared:"跨模块共享", module:"模块专属", private:"文件私有", unknown:"待核实"}[asset.reach ?? "unknown"];
  const lines = [promptHeader(quality), `在当前项目中复用 ${asset.name}。`, "来源与登记事实",
    `类型 ${asset.assetType}；适用范围 ${reach}；用途 ${(asset.description || "未登记").replace(/[。.]$/, "")}。`];
  lines.push(`来源 ${asset.sourceLabel || asset.sourceId}；资产 ID ${asset.id}；声明 ${asset.modulePath}${asset.line ? ":" + asset.line : ""}。`,
    `解析 ${asset.parseStatus}${asset.scanState ? "；索引 " + asset.scanState : ""}。`);
  if (asset.projectId) lines.push("项目 " + asset.projectId);
  if (quality > 1 && asset.usageLocations.length) lines.push("源码引用 " + asset.usageLocations.slice(0, 5).map(x => x.path + ":" + x.line).join("、"));
  if (asset.assetType === "react-component" || asset.assetType === "hook") lines.push(buildUsageExample(asset));
  if (asset.dependencyModules.length) lines.push("已登记依赖 " + asset.dependencyModules.join("、"));
  const props = quality === 1 ? asset.props.filter(prop => prop.required) : asset.props;
  if (props.length) lines.push("输入契约\n" + props.map(describeProp).join("\n"));
  if (asset.signature) lines.push("调用签名 " + asset.signature);
  if (asset.style) {
    const style = asset.style;
    lines.push("选择器 " + style.selector, ...(style.context ?? []), style.usage, style.declarations ?? "",
      style.states.length ? "状态 " + style.states.join("、") : "",
      style.variants.length ? "变体 " + style.variants.map(x => x.label + (x.className ? " ." + x.className : "")).join("、") : "",
      style.sizes.length ? "尺寸 " + style.sizes.map(x => x.label).join("、") : "");
    const tabs = root?.querySelectorAll('.cl-file-toolbar-sample [role="tab"][aria-selected="true"]');
    if (tabs?.length) lines.push("当前工具栏状态 " + [...tabs].map(x => x.textContent?.trim()).join(" / "));
    const choices = root?.querySelectorAll<HTMLSelectElement>(".cl-style-controls select");
    if (choices?.length) lines.push("当前样式场景 " + [...choices].map(x => x.selectedOptions[0]?.text).join(" / "));
  }
  if (asset.token) {
    const token = asset.token;
    const selector = asset.reach === "unknown" ? "旧索引缺少选择器，重新扫描后确认" : token.selector || ":root";
    lines.push(`${token.name} = ${token.value}；选择器 ${selector}。`);
    for (const override of token.themeValues ?? []) lines.push(override.selector + " → " + override.value);
    if (asset.sourceId === "builtin" && asset.reach === "global" && root) {
      const live = getComputedStyle(root).getPropertyValue(token.name).trim();
      if (live) lines.push("当前页面生效值 " + live);
    }
  }
  lines.push(...registeredBehavior(asset, quality));
  if (session) {
    lines.push("场景登记（预期，不代表已测试）", `预览场景 ${session.scenario.title}。${session.scenario.description}；主题 ${session.theme}；画布 ${session.size}。`);
    for (const interaction of session.scenario.expectedInteractions) lines.push(`${interaction.label} → ${interaction.observable}`);
    const values = Object.entries(session.values).filter(([,v]) => ["string","number","boolean"].includes(typeof v));
    if (values.length) lines.push("当前场景参数 " + JSON.stringify(Object.fromEntries(values)));
  }
  if (quality > 1 && asset.builtin?.usageNotes) lines.push("源码使用说明\n" + asset.builtin.usageNotes);
  if (asset.builtin?.hostComponentId) {
    const host = asset.builtin.hostComponentId;
    lines.push((asset.builtin.hostPreviewKind === "partial" ? "可核验的局部宿主 " : "所属宿主 ") + host);
  }
  const hosted = root?.querySelector(".cl-preview-workbench");
  if (hosted) {
    const stage = hosted.querySelector<HTMLElement>(".cl-preview-stage");
    if (stage?.dataset.scenario) lines.push("当前宿主场景 " + stage.dataset.scenario);
  }
  if (asset.builtin?.hostRoute === "files") lines.push("完整宿主：文件工作区，可在该页面核对完整布局与状态。");
  if (asset.sourceId === "builtin" && asset.style?.moduleGroup === "files") lines.push("真实使用环境：打开文件工作区，在本条选择器及其上级作用域内核对布局。");
  const appearance = quality > 1 ? previewAppearance(root) : [];
  if (appearance.length) lines.push("当前场景实测的外观（仅此画布）\n" + appearance.join("\n"));
  lines.push(quality === 1 ? "未验证与未知：未提供的行为、环境与视觉细节不视为已核实。"
    : "未验证与未知：场景登记的预期、尚未执行的交互和其他环境不视为已核实；没有实测值时不声称像素还原。");
  lines.push(...targetInstructions(asset, mode, options), ...acceptanceRules(asset, quality));
  return lines.filter(Boolean).join("\n");
}
