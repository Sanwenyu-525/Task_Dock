//! 风格库注册表：组件库内可预览的视觉风格（style family）。
//!
//! 与内置样式资产（`builtinStyles.generated.ts`，由 manifest 扫描生成）区分：
//! 这里只登记「页面内同一份示例上可对比切换的风格语言」，不读源码、不执行组件。
//! 前三套风格只复用现有语义 Token，不引入新配色；第四套「纸墨索引」自带
//! 限定在预览容器内的配色变量（`--sl-paper-*`，见 style-library.css 的
//! palette 标记块），不改全局 Token。明暗主题与预设由根节点属性继承。
//!
//! 规则标签与文案键见 `cl.styleLibrary.*` 本地化目录；CSS 作用域见
//! `src/components/component-library/styles/style-library.css`。

import type { MessageKey } from "../../i18n/messages";

export type StyleFamilyId = "editorial" | "aurora" | "terminal" | "paper-index";

/** 色板槽位：决定示例预览中色块的展示位置，颜色值由 CSS 的 `data-swatch` 规则提供。 */
export type StylePaletteSlot = "paper" | "surface" | "ink" | "primary" | "rail" | "accent";

/** 色板中的一个槽位与它引用的命名变量。 */
export interface StylePaletteSwatch {
  slot: StylePaletteSlot;
  /** 命名变量；只在所属风格的预览作用域内定义，不写入全局 Token。 */
  token: string;
}

/** 一套风格语言的展示规则与 Token 依据。 */
export interface StyleFamily {
  id: StyleFamilyId;
  /** 风格名文案键（`cl.styleLibrary.<id>.name`）。 */
  nameKey: MessageKey;
  /** 一句话定位文案键（`cl.styleLibrary.<id>.summary`）。 */
  summaryKey: MessageKey;
  /** 关键规则标签文案键，按展示顺序排列。 */
  ruleKeys: readonly MessageKey[];
  /** 该风格 CSS 实际引用的现有语义 / 结构 Token（供文档与审计核对）。 */
  tokens: readonly string[];
  /** 自带限定作用域配色的风格登记其色板槽位；未登记表示沿用现有语义 Token 配色。 */
  palette?: readonly StylePaletteSwatch[];
}

/** 四套风格的稳定顺序，卡片与预览均按此排列。 */
export const STYLE_FAMILY_IDS: readonly StyleFamilyId[] = [
  "editorial",
  "aurora",
  "terminal",
  "paper-index",
];

/** 纸墨索引风格的六色色板槽位：纸底 / 纸面 / 墨字 / 墨蓝 / 索引轨 / 柠檬绿高亮。 */
const PAPER_INDEX_PALETTE: readonly StylePaletteSwatch[] = [
  { slot: "paper", token: "--sl-paper-bg" },
  { slot: "surface", token: "--sl-paper-surface" },
  { slot: "ink", token: "--sl-paper-ink" },
  { slot: "primary", token: "--sl-paper-primary" },
  { slot: "rail", token: "--sl-paper-rail" },
  { slot: "accent", token: "--sl-paper-lime" },
];

/** 三套风格共用的语义 Token：背景 / 文字 / 边框 / 品牌族。 */
const SHARED_TOKENS: readonly string[] = [
  "--color-bg-surface",
  "--color-bg-surface-secondary",
  "--color-bg-hover",
  "--color-text-primary",
  "--color-text-secondary",
  "--color-text-muted",
  "--color-border-subtle",
  "--color-border-default",
  "--color-border-strong",
  "--color-brand",
  "--color-brand-subtle",
  "--color-brand-text",
  "--color-text-inverse",
];

/** 共用结构 Token：字族、字号、字重、圆角、间距与层级。 */
const SHARED_STRUCTURE_TOKENS: readonly string[] = [
  "--font-sans",
  "--font-mono",
  "--font-size-section-title",
  "--font-size-card-title",
  "--font-size-secondary",
  "--font-size-caption",
  "--font-weight-bold",
  "--font-weight-semibold",
  "--line-height-body",
  "--space-1",
  "--space-2",
  "--space-3",
  "--space-4",
];

export const STYLE_LIBRARY: readonly StyleFamily[] = [
  {
    id: "editorial",
    nameKey: "cl.styleLibrary.editorial.name",
    summaryKey: "cl.styleLibrary.editorial.summary",
    ruleKeys: [
      "cl.styleLibrary.rule.squareRadius",
      "cl.styleLibrary.rule.editorialRules",
      "cl.styleLibrary.rule.flatShadow",
      "cl.styleLibrary.rule.relaxedType",
      "cl.styleLibrary.rule.monoNumeric",
    ],
    tokens: [
      ...SHARED_TOKENS,
      ...SHARED_STRUCTURE_TOKENS,
      "--radius-4",
    ],
  },
  {
    id: "aurora",
    nameKey: "cl.styleLibrary.aurora.name",
    summaryKey: "cl.styleLibrary.aurora.summary",
    ruleKeys: [
      "cl.styleLibrary.rule.largeRadius",
      "cl.styleLibrary.rule.glass",
      "cl.styleLibrary.rule.softElevation",
      "cl.styleLibrary.rule.brandGradient",
      "cl.styleLibrary.rule.hoverLift",
    ],
    tokens: [
      ...SHARED_TOKENS,
      ...SHARED_STRUCTURE_TOKENS,
      "--radius-xl",
      "--radius-2xl",
      "--elev-3",
      "--elev-4",
    ],
  },
  {
    id: "terminal",
    nameKey: "cl.styleLibrary.terminal.name",
    summaryKey: "cl.styleLibrary.terminal.summary",
    ruleKeys: [
      "cl.styleLibrary.rule.monoType",
      "cl.styleLibrary.rule.flatNoShadow",
      "cl.styleLibrary.rule.hardBorder",
      "cl.styleLibrary.rule.compactDensity",
      "cl.styleLibrary.rule.cliDecor",
    ],
    tokens: [
      ...SHARED_TOKENS,
      ...SHARED_STRUCTURE_TOKENS,
      "--radius-4",
    ],
  },
  {
    id: "paper-index",
    nameKey: "cl.styleLibrary.paperIndex.name",
    summaryKey: "cl.styleLibrary.paperIndex.summary",
    ruleKeys: [
      "cl.styleLibrary.rule.indexRail",
      "cl.styleLibrary.rule.paperPalette",
      "cl.styleLibrary.rule.squareOutline",
      "cl.styleLibrary.rule.bentoGrid",
      "cl.styleLibrary.rule.monoKicker",
    ],
    tokens: [
      ...SHARED_TOKENS,
      ...SHARED_STRUCTURE_TOKENS,
      "--radius-lg",
      ...PAPER_INDEX_PALETTE.map((swatch) => swatch.token),
    ],
    palette: PAPER_INDEX_PALETTE,
  },
];

/** 按 id 取风格；未知 id 返回 `undefined`，由调用方回退默认风格。 */
export function getStyleFamily(id: string): StyleFamily | undefined {
  return STYLE_LIBRARY.find((family) => family.id === id);
}
