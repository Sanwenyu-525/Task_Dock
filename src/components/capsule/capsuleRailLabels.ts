//! 胶囊轨道分类文案与折叠态短名（从 CapsuleRail 拆出，避免轨道组件越过 500 行规模线）。

import type { CapsuleCategory, RailStatus } from "../../lib/capsuleModel";
import type { MessageKey } from "../../i18n";
import { t } from "../../i18n";

/** 分类可读名：轨道各分类 + Agent 端头球（面板 aria 也用它）。 */
// getter 保持既有「点访问」调用不变，读取时取当前语言。
export const CATEGORY_LABELS: Record<CapsuleCategory, string> = {
  get tasks() {
    return t("capsule.category.tasks");
  },
  get inbox() {
    return t("capsule.category.inbox");
  },
  get agents() {
    return t("capsule.category.agents");
  },
  get clipboard() {
    return t("capsule.category.clipboard");
  },
  get apps() {
    return t("capsule.category.apps");
  },
  get roadmap() {
    return t("capsule.category.roadmap");
  },
  get files() {
    return t("capsule.category.files");
  },
  get mobile() {
    return t("capsule.category.mobile");
  },
  get workspace() {
    return t("capsule.category.workspace");
  },
  get desktop() {
    return t("capsule.category.desktop");
  },
};

/**
 * 折叠态分类短名（≤4 字）：翼片只有 56px 厚，气泡横跨方向就是文案宽度，
 * 5 字（文件工作区 / 手机互传以外的长名）必被 `SetWindowRgn` 裁掉两侧；
 * 展开态仍显示完整名。优先用注册中心声明的 `capsuleShortLabelKey`。
 */
export function foldedCategoryTip(c: CapsuleCategory, shortKey?: MessageKey): string {
  if (shortKey) return t(shortKey);
  if (c === "roadmap") return t("capsule.category.roadmapShort");
  if (c === "files") return t("capsule.category.filesShort");
  return CATEGORY_LABELS[c];
}

export const TONE_TEXT: Record<RailStatus["agentTone"], string> = {
  get idle() {
    return t("capsule.tone.idle");
  },
  get running() {
    return t("capsule.tone.running");
  },
  get waiting() {
    return t("capsule.tone.waiting");
  },
  get failed() {
    return t("capsule.tone.failed");
  },
  get disconnected() {
    return t("capsule.tone.disconnected");
  },
};