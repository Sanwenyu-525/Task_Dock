//! 组件库「卡片可见性」判定：哪些目录条目无法单独呈现 UI，不应作为组件卡片或
//! 全局搜索结果出现。
//!
//! 判定只依赖目录元数据（名称 / 可见性 / 稳定 ID），不读源码、不猜实现：
//! - `constant`：全大写常量别名（`FALLBACK_ICON`、`PRESET_ICON`），指向别人的图标，
//!   自身没有渲染，扫描按组件收录属于误判。
//! - `context`：`*Provider`，只向子树投送上下文，单独渲染是空白。
//! - `boundary`：`*Boundary`，只在子级抛错时渲染错误态。
//! - `icon-alias`：函数体内取到的图标变量（`Icon`、`GroupIcon`、`SectionIcon` 等），
//!   扫描按私有组件收录；真正的图标组件有独立名字（`AgentIcon`、`TargetIcon`）。
//! - `passthrough`：只把 children / portal 转投到宿主的容器。
//!
//! 这些条目仍保留在「工程索引」和资产详情里——它们确实存在于源码，只是不该被当作
//! 可挑选的组件。过滤口径由 `catalogVisual.test.ts` 对着真实内置目录守住。

export type NonVisualReason = "constant" | "context" | "boundary" | "icon-alias" | "passthrough";

export interface CardVisibilityCandidate {
  name: string;
  /** 目录可见性；外部扫描来源可能没有该字段。 */
  visibility?: string | null;
  /** 稳定组件 ID；仅内置目录有。 */
  id?: string | null;
}

/** 全大写常量名：至少一个下划线分段，避免把 `UI` 这类缩写当常量。 */
const CONSTANT_NAME = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;

/** 函数体内取到的图标变量名（扫描按私有组件收录，自身没有 UI）。 */
const LOCAL_ICON_NAMES = new Set([
  "Icon",
  "ChoiceIcon",
  "GroupIcon",
  "SectionIcon",
  "UngroupedIcon",
]);

/** 只转投 children / portal 的容器：单独渲染必然空白或只剩宿主外框。 */
const PASSTHROUGH_IDS = new Set([
  "taskdock:src/components/DeferredView.tsx#DeferredView",
  "taskdock:src/components/files/preview/FileTextPreview.tsx#PreviewToolbarPortal",
  "taskdock:src/workbench/creative/novel/ContinuityObjectNavigation.tsx#ContinuityObjectNavigation",
]);

/** 分类原因；可单独呈现 UI（或无法判定）时返回 null。 */
export function nonVisualReason(asset: CardVisibilityCandidate): NonVisualReason | null {
  const name = asset.name.trim();
  if (!name) return null;
  if (asset.id && PASSTHROUGH_IDS.has(asset.id)) return "passthrough";
  if (CONSTANT_NAME.test(name)) return "constant";
  if (/Provider$/.test(name)) return "context";
  if (/Boundary$/.test(name)) return "boundary";
  if (asset.visibility === "private" && LOCAL_ICON_NAMES.has(name)) return "icon-alias";
  return null;
}

/** 卡片 / 搜索结果是否展示该条目。 */
export function isCardVisible(asset: CardVisibilityCandidate): boolean {
  return nonVisualReason(asset) === null;
}

export interface HiddenCardSummary {
  total: number;
  byReason: Record<NonVisualReason, number>;
}

/** 过滤卡片条目并给出按原因聚合的数量，供覆盖情况面板如实说明隐藏了什么。 */
export function splitCardAssets<T extends CardVisibilityCandidate>(
  assets: readonly T[],
): { visible: T[]; hidden: T[]; summary: HiddenCardSummary } {
  const visible: T[] = [];
  const hidden: T[] = [];
  const byReason: Record<NonVisualReason, number> = {
    constant: 0,
    context: 0,
    boundary: 0,
    "icon-alias": 0,
    passthrough: 0,
  };
  for (const asset of assets) {
    const reason = nonVisualReason(asset);
    if (reason === null) visible.push(asset);
    else {
      hidden.push(asset);
      byReason[reason] += 1;
    }
  }
  return { visible, hidden, summary: { total: hidden.length, byReason } };
}