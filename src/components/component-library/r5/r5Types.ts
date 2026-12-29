//! 组件库 R5 探索版（原 `prototypes/component-library-r5`）的项目内类型定义。
//! 所有展示内容由 `r5Data.ts` 中的静态策展数据驱动，页面行为由 React 组件实现。

export type AssetKind =
  | "button"
  | "select"
  | "switch"
  | "search"
  | "dialog"
  | "confirm"
  | "tabs"
  | "check"
  | "menu"
  | "collapse"
  | "empty"
  | "table"
  | "code"
  | "color";

export type AssetType = "样式" | "React 组件" | "工程组件" | "Hook" | "设计 Token";

export interface R5Asset {
  id: number;
  name: string;
  code: string;
  cn: string;
  group: string;
  type: string;
  desc: string;
  kind: string;
  path: string;
  visual: boolean;
  reach: string;
}

export type GovernanceStatus = "draft" | "preview" | "stable" | "deprecated";

export interface R5Governance {
  s: GovernanceStatus;
  v: string;
  o: string;
  u: string;
  since: string;
}

export type ChangelogEntry = readonly [version: string, date: string, tag: string, text: string];

export interface R5Token {
  name: string;
  label: string;
  light: string;
  dark: string;
  cssVar: string;
  usage: string;
}

export type PatternId = "search" | "form" | "detail" | "feedback";

export type PgFieldType = "seg" | "text" | "select" | "switch";

export interface PgField {
  id: string;
  label: string;
  prop: string;
  type: PgFieldType;
  def: string | boolean;
  options?: ReadonlyArray<readonly [string, string]>;
}

export type PgValue = string | boolean;
export type PgValues = Record<string, PgValue>;

export type ApiRow = readonly [prop: string, type: string, defaultValue: string, desc: string];

export interface R5Policy {
  title: string;
  intro: string;
  rules: ReadonlyArray<readonly [string, string]>;
}

export interface R5RuleCategory {
  id: string;
  label: string;
  icon: string;
}

export interface PatternDefinition {
  id: PatternId;
  label: string;
  icon: string;
  desc: string;
}

export interface R5PatternRow {
  id: number;
  name: string;
  type: string;
  status: string;
}

export type DetailTab = "examples" | "playground" | "spec" | "api" | "docs" | "prompt" | "changelog";

export type MainSection =
  | "catalog"
  | "patterns"
  | "tokens"
  | "styles"
  | "lab"
  | "favorites"
  | "recent";

export type PromptMode = "portable" | "reuse";
export type PromptQuality = 1 | 2 | 3;

export interface DetailRoute {
  assetId: number;
  tab: DetailTab;
}