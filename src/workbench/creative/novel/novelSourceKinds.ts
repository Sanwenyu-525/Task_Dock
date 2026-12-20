//! 来源资料类型展示与默认勾选规则（纯函数，供列表、预览与测试共用）。

import type {
  NovelSourceFile,
  NovelSourceManualKind,
  NovelSourceMaterialKind,
  NovelSourceMaterialSource,
  NovelSourceSection,
} from "../../../lib/contracts/models/novel-sources";

export const MATERIAL_KIND_LABEL: Record<NovelSourceMaterialKind, string> = {
  chapter: "正文",
  setting: "设定",
  outline: "大纲",
  other: "其他",
  unknown: "未判断",
};

export const MANUAL_KIND_OPTIONS: ReadonlyArray<{ value: NovelSourceManualKind; label: string }> = [
  { value: "chapter", label: "正文" },
  { value: "setting", label: "设定" },
  { value: "outline", label: "大纲" },
  { value: "other", label: "其他" },
];

export function autoKindLabel(kind: NovelSourceMaterialKind): string {
  return kind === "unknown" ? "自动（未判断）" : `自动（疑似${MATERIAL_KIND_LABEL[kind]}）`;
}

/** 下拉选项：空字符串代表沿用自动候选，其余为人工改判。 */
export function kindSelectOptions(candidateKind: NovelSourceMaterialKind) {
  return [
    { value: "", label: autoKindLabel(candidateKind) },
    ...MANUAL_KIND_OPTIONS.map((option) => ({ value: option.value, label: option.label })),
  ];
}

export function kindBadgeLabel(kind: NovelSourceMaterialKind, source: NovelSourceMaterialSource): string {
  if (source === "manual") return MATERIAL_KIND_LABEL[kind];
  if (source === "auto" && kind !== "unknown") return `疑似${MATERIAL_KIND_LABEL[kind]}`;
  return "未判断";
}

/** 自动候选来自内容结构，手动改判优先；理由用于悬停说明。 */
export function kindReasonText(entry: Pick<NovelSourceFile | NovelSourceSection,
  "materialKind" | "materialSource" | "candidateKind" | "candidateReason" | "manualKind">): string {
  if (entry.manualKind) {
    const auto = entry.candidateKind === "unknown"
      ? "自动判断未识别"
      : `自动候选为疑似${MATERIAL_KIND_LABEL[entry.candidateKind]}`;
    return `手动改为${MATERIAL_KIND_LABEL[entry.manualKind]}（${auto}）`;
  }
  if (entry.materialSource === "auto") {
    return `自动候选：疑似${MATERIAL_KIND_LABEL[entry.candidateKind]} — ${entry.candidateReason}`;
  }
  return `未判断资料类型：${entry.candidateReason || "内容特征不足"}`;
}

/** 默认只勾选生效类型为正文的文件（手动改判正文也算）。 */
export function isChapterCandidate(
  file: Pick<NovelSourceFile, "materialKind"> | Pick<NovelSourceSection, "materialKind">,
): boolean {
  return file.materialKind === "chapter";
}

/**
 * 分节默认选择：
 * - 文件生效类型为正文：只勾选正文候选节（分节手动改判优先于文件/自动候选）；
 * - 文件被手动改判/手动勾选为非正文类型：视为用户明确要整文件导入，默认全选各节。
 */
export function defaultSectionSelection(
  fileKind: NovelSourceMaterialKind,
  sections: ReadonlyArray<Pick<NovelSourceSection, "key" | "materialKind">>,
): { allKeys: string[]; selectedKeys: string[] } {
  const allKeys = sections.map((section) => section.key);
  const selectedKeys = fileKind === "chapter"
    ? sections.filter(isChapterCandidate).map((section) => section.key)
    : allKeys;
  return { allKeys, selectedKeys };
}

/** 默认预选上限：按相对路径顺序取前 200 个正文候选。 */
export function chapterCandidateIds(files: ReadonlyArray<NovelSourceFile>, limit: number): string[] {
  return files.filter(isChapterCandidate).slice(0, Math.max(0, limit)).map((file) => file.id);
}