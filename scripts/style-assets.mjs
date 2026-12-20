//! 样式型组件资产：真实公共选择器 + 真实 DOM 演示定义。
//!
//! 不是把所有 CSS selector 都当组件。这里的每条资产都必须：
//! - 有明确跨页面复用语义；
//! - 选择器真实存在于全局/公共样式；
//! - 预览可以用真实 HTML 元素 + 现有 CSS 复现，不复制声明。

import { readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const STYLE_ASSET_DEFINITIONS = [
  {
    id: "taskdock:style:button",
    name: "Button",
    description: "公共按钮表面：secondary / primary / danger / ghost，支持 sm 与 disabled。",
    selector: ".btn",
    source: "src/styles-components.css",
    states: ["default", "hover", "active", "focus", "disabled"],
    variants: [
      { id: "secondary", label: "Secondary", className: "" },
      { id: "primary", label: "Primary", className: "primary" },
      { id: "danger", label: "Danger", className: "danger" },
      { id: "danger-ghost", label: "Danger Ghost", className: "danger-ghost" },
    ],
    sizes: [
      { id: "md", label: "默认", className: "" },
      { id: "sm", label: "小", className: "sm" },
    ],
    demo: { element: "button", text: "按钮" },
    usage: "跨页面主/次/危险操作。使用 .btn + 变体类，不新建按钮组件。",
  },
  {
    id: "taskdock:style:icon-button",
    name: "IconButton",
    description: "28/24px 图标按钮，依赖真实图标与 aria-label。",
    selector: ".icon-btn",
    source: "src/styles-components.css",
    states: ["default", "hover", "active", "focus", "disabled"],
    variants: [
      { id: "default", label: "Default", className: "" },
      { id: "active", label: "Active", className: "active" },
    ],
    sizes: [
      { id: "md", label: "28", className: "" },
      { id: "sm", label: "24", className: "sm" },
    ],
    demo: { element: "button", text: "×" },
    usage: "工具栏、弹层关闭、行内图标操作；必须提供 aria-label。",
  },
  {
    id: "taskdock:style:badge",
    name: "Badge",
    description: "状态/计数徽标，默认中性，状态色只用于真实状态。",
    selector: ".badge",
    source: "src/styles-components.css",
    states: ["default"],
    variants: [
      { id: "neutral", label: "Neutral", className: "" },
      { id: "subtle", label: "Subtle", className: "subtle" },
      { id: "accent", label: "Accent", className: "accent" },
      { id: "success", label: "Success", className: "success" },
      { id: "warning", label: "Warning", className: "warning" },
      { id: "danger", label: "Danger", className: "danger" },
      { id: "info", label: "Info", className: "info" },
    ],
    sizes: [{ id: "md", label: "默认", className: "" }],
    demo: { element: "span", text: "12" },
    usage: "计数、状态、筛选结果；不要用徽标表达交互按钮。",
  },
  {
    id: "taskdock:style:chip",
    name: "Chip",
    description: "轻量标签/筛选值，使用 pill 圆角与公共 chip Token。",
    selector: ".chip",
    source: "src/styles-components.css",
    states: ["default", "selected"],
    variants: [{ id: "default", label: "Default", className: "" }],
    sizes: [{ id: "md", label: "默认", className: "" }],
    demo: { element: "span", text: "标签" },
    usage: "只读标签与筛选摘要；可点击筛选请使用真实按钮或 Toggle。",
  },
  {
    id: "taskdock:style:text-input",
    name: "TextInput",
    description: "全局文本输入表面：32px 高、真实 hover/focus/disabled 状态。",
    selector: "input:not(.input-embedded)",
    source: "src/styles-components.css",
    states: ["default", "hover", "focus", "disabled"],
    variants: [{ id: "text", label: "Text", className: "" }],
    sizes: [{ id: "md", label: "默认", className: "" }],
    demo: { element: "input", text: "输入内容" },
    usage: "独立表单输入；嵌入式输入必须使用 .input-embedded 并交给容器画边框。",
  },
  {
    id: "taskdock:style:list-row",
    name: "ListRow",
    description: "列表行原语：hover / active / selected 左侧品牌条 / disabled。",
    selector: ".ui-list-row",
    source: "src/styles-components.css",
    states: ["default", "hover", "active", "selected", "focus", "disabled"],
    variants: [
      { id: "default", label: "Default", className: "" },
      { id: "selected", label: "Selected", className: "is-selected" },
      { id: "disabled", label: "Disabled", className: "is-disabled" },
    ],
    sizes: [{ id: "md", label: "默认", className: "" }],
    demo: { element: "button", text: "列表项" },
    usage: "导航项、侧栏项、筛选列表项；不要为每页重复 hover/selected 样式。",
  },
  {
    id: "taskdock:style:panel-block",
    name: "PanelBlock",
    description: "工作台面板区块的公共表面与标题结构。",
    selector: ".panel-block",
    source: "src/styles/panels/agent-discover.css",
    states: ["default"],
    variants: [{ id: "default", label: "Default", className: "" }],
    sizes: [{ id: "md", label: "默认", className: "" }],
    demo: { element: "section", text: "面板区块" },
    usage: "工作台侧栏/面板分区；复杂面板优先复用 WorkspacePanel。",
  },
  {
    id: "taskdock:style:toast",
    name: "Toast",
    description: "轻提示表面：success / error / warning / info 四种真实状态色。",
    selector: ".toast",
    source: "src/styles/panels/toast.css",
    states: ["default", "enter"],
    variants: [
      { id: "success", label: "Success", className: "kind-success" },
      { id: "error", label: "Error", className: "kind-error" },
      { id: "warning", label: "Warning", className: "kind-warning" },
      { id: "info", label: "Info", className: "kind-info" },
    ],
    sizes: [{ id: "md", label: "默认", className: "" }],
    demo: { element: "div", text: "已保存" },
    usage: "非阻塞操作结果；需要自动消失/操作按钮时使用 Toast 组件而非静态样式。",
  },
  {
    id: "taskdock:style:field",
    name: "Field",
    description: "表单字段标签的公共排版。",
    selector: ".field",
    source: "src/styles-components.css",
    states: ["default", "disabled"],
    variants: [{ id: "default", label: "Label", className: "" }],
    sizes: [{ id: "md", label: "默认", className: "" }],
    demo: { element: "label", text: "字段标签" },
    usage: "表单标签文字；输入控件本身使用 TextInput 或公共组件。",
  },
];

function readSource(rel) {
  return readFileSync(join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");
}

/** 校验选择器真实存在，避免文档写了一个生产里没有的样式资产。 */
export function buildStyleAssets() {
  return STYLE_ASSET_DEFINITIONS.map((asset) => {
    const text = readSource(asset.source);
    const needle = asset.selector.split(":")[0].trim();
    if (!text.includes(needle)) {
      throw new Error(`样式资产 ${asset.name} 的选择器不存在：${asset.selector} (${asset.source})`);
    }
    const lineStart = text.slice(0, text.indexOf(needle)).split("\n").length;
    return { ...asset, scope: "global", moduleGroup: "ui", category: "mixed",
      selectors: [asset.selector], lineStart, previewCapability: "display" };
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(buildStyleAssets(), null, 2));
}
