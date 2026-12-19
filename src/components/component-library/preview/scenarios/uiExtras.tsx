//! 公共控件的补充预览场景：Spinner / LoadingState / WebsiteFavicon /
//! InlineDisclosure / TextNavigationButton。
//!
//! 这五个组件在 `ui/index.ts` 里已是公共导出，但此前没有预览场景，导致
//! 「公共组件必须有预览」的门禁缺口；这里按各自真实 Props 补齐，不传空回调。

import { PREVIEW_COMPONENT_ID } from "../componentIds";
import type { PreviewContextRequirement, PreviewScenario } from "../types";

const themeOnly = {
  contextRequirements: ["theme"] as PreviewContextRequirement[],
  mode: "display" as const,
};
const interactive = {
  contextRequirements: ["theme", "locale"] as PreviewContextRequirement[],
  mode: "interactive" as const,
};

export const uiExtrasScenarios: Record<string, PreviewScenario[]> = {
  [PREVIEW_COMPONENT_ID.Spinner]: [
    {
      ...themeOnly,
      scenarioId: "md",
      title: "默认尺寸加载环",
      description: "16px 中号加载环，颜色跟随宿主文字色；只做指示，不含文案。",
      initialProps: { size: "md", label: "正在加载" },
      expectedInteractions: [],
    },
    {
      ...themeOnly,
      scenarioId: "brand",
      title: "品牌色大号加载环",
      description: "24px + 品牌色，用于区块占位；周期放慢到 1.1s 更稳。",
      initialProps: { size: "lg", tone: "brand", speed: 1.1, label: "正在读取数据" },
      expectedInteractions: [],
    },
  ],
  [PREVIEW_COMPONENT_ID.LoadingState]: [
    {
      ...themeOnly,
      scenarioId: "block",
      title: "区块读取占位",
      description: "卡片/面板内部的一次性读取：加载环 + 主文案 + 说明，role=status 自动播报。",
      initialProps: { density: "block", title: "正在读取分区…", hint: "读取完成后会自动显示内容" },
      expectedInteractions: [],
    },
    {
      ...themeOnly,
      scenarioId: "inline",
      title: "行内加载提示",
      description: "工具栏与列表行的一行提示，字号整体降一档，不撑高行高。",
      initialProps: { density: "inline", title: "正在加载" },
      expectedInteractions: [],
    },
    {
      ...themeOnly,
      scenarioId: "appearance-pill",
      title: "外观 B · 柔底胶囊条",
      description: "横向胶囊 + 柔底小环 + 左对齐双行文案，适合工具栏、列表顶部等窄条位置。",
      initialProps: { density: "block", appearance: "pill", title: "正在加载组件…", hint: "首次打开需要编译资源，通常几秒内完成" },
      expectedInteractions: [],
    },
    {
      ...themeOnly,
      scenarioId: "appearance-skeleton",
      title: "外观 C · 骨架屏",
      description: "三行 shimmer 骨架（头像块 + 56% / 78% 条形）并在下方保留主文案与说明。",
      initialProps: { density: "block", appearance: "skeleton", title: "正在加载组件…", hint: "首次打开需要编译资源，通常几秒内完成" },
      expectedInteractions: [],
    },
    {
      ...themeOnly,
      scenarioId: "appearance-dots",
      title: "外观 D · 脉冲光点",
      description: "三颗错峰跳动的强调色圆点 + 双行文案，无环无骨架。",
      initialProps: { density: "block", appearance: "dots", title: "正在加载组件…", hint: "首次打开需要编译资源，通常几秒内完成" },
      expectedInteractions: [],
    },
  ],
  [PREVIEW_COMPONENT_ID.WebsiteFavicon]: [
    {
      ...themeOnly,
      scenarioId: "default",
      title: "网站图标（抓取失败时回落首字母）",
      description: "真实组件走 nav_website_favicon 缓存链路；预览环境不联网，展示回落的字母头像。",
      initialProps: { url: "https://github.com", name: "GitHub" },
      expectedInteractions: [],
    },
    {
      ...themeOnly,
      scenarioId: "large",
      title: "40px 大图标",
      description: "同一组件按 size 缩放，用于详情头部；圆角与底色跟主题走。",
      initialProps: { url: "https://chat.deepseek.com", name: "deepseek", size: 40 },
      expectedInteractions: [],
    },
  ],
  [PREVIEW_COMPONENT_ID.InlineDisclosure]: [
    {
      ...interactive,
      scenarioId: "collapsed",
      title: "收起态",
      description: "一行记录内的补充信息默认收起，点标题展开；内容收起时仍保留在 DOM。",
      initialProps: { title: "补充信息", children: "这里是可以折叠的说明文字。", defaultExpanded: false },
      expectedInteractions: [
        { id: "expand", label: "点击「补充信息」", kind: "click", observable: "内容展开，触发按钮 aria-expanded 变为 true" },
      ],
    },
    {
      ...interactive,
      scenarioId: "expanded",
      title: "展开态",
      description: "默认展开，用于必须一眼看见的说明。",
      initialProps: { title: "规则说明", children: "分区只影响网址如何分组展示。", defaultExpanded: true },
      expectedInteractions: [
        { id: "collapse", label: "再次点击标题", kind: "click", observable: "内容收起，aria-expanded 变为 false" },
      ],
    },
  ],
  [PREVIEW_COMPONENT_ID.TextNavigationButton]: [
    {
      ...interactive,
      scenarioId: "default",
      title: "文字导航按钮",
      description: "用于没有 href 的应用内跳转：文字 + 右箭头，点击由调用方接管。",
      initialProps: { children: "打开设置" },
      expectedInteractions: [
        { id: "focus", label: "Tab 聚焦按钮", kind: "focus", observable: "按钮出现键盘焦点环" },
      ],
    },
    {
      ...interactive,
      scenarioId: "disabled",
      title: "禁用态",
      description: "无可用目标时降透明度并禁止点击。",
      initialProps: { children: "查看全部", disabled: true },
      expectedInteractions: [],
    },
  ],
};