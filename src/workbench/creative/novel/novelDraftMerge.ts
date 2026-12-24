//! 手机草稿与电脑当前稿的三栏段落合并（纯函数，确定性，可单测）。
//!
//! 三栏分别为：基线稿（手机编辑开始时上传的快照）、电脑当前稿、手机草稿。
//! 段落以非空行划分（空行仅作段落间距；单换行同样视为分段，与发布预览一致）。
//! 对齐以基线为脊柱，两侧分别做段落级 LCS，再按基线位置归并：
//! - 未改：两侧都与基线一致；
//! - 仅电脑改 / 仅手机改：只有一侧相对基线变化（含新增、删除、替换）；
//! - 双方都改：两侧都相对基线变化；内容不同且非空的竞争段需要显式决定，
//!   两侧改成相同内容时自动沿用（默认取电脑稿，内容一致）。
//!
//! 合并输出只保留段落正文，段间分隔沿用电脑原稿的换行习惯（默认空一行）。
//! 「保留双方」按电脑段在前、手机段在后拼接，不做语义融合。

export type MergeChoice = "computer" | "phone" | "both";

/** 段落分类：未改 / 仅电脑改 / 仅手机改 / 双方都改。 */
export type MergeSegmentKind = "same" | "desktop" | "phone" | "both";

export type MergeTitleChoice = "computer" | "phone" | "manual";

export interface MergeSegment {
  /** 稳定行 id（按对齐结果顺序生成，同输入同输出）。 */
  id: string;
  index: number;
  /** 基线段落；纯新增段为 null。 */
  base: string | null;
  /** 电脑当前段落；被删除时为 null。 */
  computer: string | null;
  /** 手机草稿段落；被删除时为 null。 */
  phone: string | null;
  kind: MergeSegmentKind;
  /** 该段是某一侧相对基线新增（基线无此段）。 */
  inserted: boolean;
  /** 该段在电脑侧被删除。 */
  desktopDeleted: boolean;
  /** 该段在手机侧被删除。 */
  phoneDeleted: boolean;
  /** 双方都改且内容不同（含一侧删除、另一侧改写），必须显式决定。 */
  competing: boolean;
  /** 未手动改选时的默认决定。竞争段为 undefined（必须由用户选择）。 */
  defaultChoice: MergeChoice | undefined;
}

export interface MergeSummary {
  /** 对齐后的段落总行数（含新增/删除占位行）。 */
  total: number;
  unchanged: number;
  desktopOnly: number;
  phoneOnly: number;
  /** 双方都相对基线改动的段落数（含改成相同内容的段）。 */
  bothChanged: number;
  /** 其中需要显式决定的竞争段数（双方改动且内容不同）。 */
  competing: number;
  /** 无需逐段决定、按默认值自动沿用的改动段数（单侧改动/新增/相同的双方改动）。 */
  autoAdopted: number;
  inserted: number;
  deleted: number;
}

export interface MergeTextStats {
  /** 相对电脑当前稿新增的非空白字符数。 */
  addedChars: number;
  /** 相对电脑当前稿删除的非空白字符数。 */
  removedChars: number;
  /** 净变化字符数（新增 - 删除）。 */
  netChars: number;
  /** 合并稿段落数。 */
  paragraphs: number;
}

export interface MergeProgress {
  /** 需要显式决定的竞争段数。 */
  required: number;
  /** 已显式决定的竞争段数。 */
  decided: number;
  /** 竞争段是否全部决定。 */
  ready: boolean;
  /** 未决定的竞争段数。 */
  missing: number;
}

export interface MergedDraft {
  title: string;
  content: string;
  segments: MergeSegment[];
  summary: MergeSummary;
  stats: MergeTextStats;
  progress: MergeProgress;
  titleConflict: boolean;
  /** 标题未通过校验时的原因（如手动标题为空）。 */
  titleError: string | null;
  /** 各决定项实际生效的段数（含默认沿用）。 */
  choiceCounts: Record<MergeChoice, number>;
}

export interface MergeInput {
  baseContent: string;
  computerContent: string;
  phoneContent: string;
  computerTitle: string;
  phoneTitle: string;
  baseTitle?: string;
  /** 段 id -> 决定；未提供的竞争段保持未决。 */
  decisions?: Record<string, MergeChoice>;
  titleChoice?: MergeTitleChoice;
  manualTitle?: string;
}

/** 字数口径：去掉所有空白字符后的长度（与收件箱既有 wordCount 一致）。 */
export function countWords(text: string | null | undefined): number {
  if (!text) return 0;
  return text.replace(/\s/g, "").length;
}

/** 按非空行拆段；空行只作间距，不产生空段落。 */
export function splitParagraphs(text: string | null | undefined): string[] {
  if (!text) return [];
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/** 推断段间连接符：原稿以空行分段则保留空行，否则用单换行。 */
export function detectParagraphSeparator(text: string | null | undefined): string {
  if (text && /\n[ \t]*\n/.test(text.replace(/\r\n?/g, "\n"))) return "\n\n";
  return "\n";
}

interface SideAlignment {
  /** 每个基线段落对应的侧文本（改写后的新段；删除为 null；未改即原文）。 */
  replacement: (string | null)[];
  /** 位于基线第 i 段之前的纯新增段落。 */
  insertsBefore: string[][];
  /** 最后一个基线段之后的纯新增段落。 */
  trailingInserts: string[];
}

interface LcsOp {
  type: "equal" | "delete" | "insert";
  baseIndex: number;
  sideIndex: number;
}

const MAX_PARAGRAPH_LCS_CELLS = 400_000;

/**
 * 把一侧段落序列对齐到基线。
 * 返回按基线位置归并的改写/删除与新增桶；LCS 过长时退化为公共前后缀。
 */
function alignSideToBase(base: string[], side: string[]): SideAlignment {
  const n = base.length;
  const m = side.length;
  const replacement: (string | null)[] = new Array(n).fill(null);
  const insertsBefore: string[][] = Array.from({ length: n }, () => []);
  const trailingInserts: string[] = [];

  const ops =
    n * m <= MAX_PARAGRAPH_LCS_CELLS
      ? lcsOps(base, side)
      : fallbackOps(base, side);

  let lastBase = -1;
  const gapDeletes: number[] = [];
  const gapInserts: number[] = [];

  const flushGap = (nextBase: number): void => {
    // 基线 [lastBase+1, nextBase) 与侧改动块之间的段落。
    const deletedBaseCount = nextBase - lastBase - 1;
    const pairCount = Math.min(deletedBaseCount, gapInserts.length);
    for (let k = 0; k < pairCount; k += 1) {
      const baseIndex = lastBase + 1 + k;
      replacement[baseIndex] = side[gapInserts[k]];
    }
    // 多出的基线删除保持 null（replacement 初始即为 null）。
    // 多出的侧新增：归到下一个基线锚点之前；没有下一锚点时放到文末。
    const leftoverInserts = gapInserts.slice(pairCount).map((si) => side[si]);
    if (nextBase < n) {
      insertsBefore[nextBase].push(...leftoverInserts);
    } else {
      trailingInserts.push(...leftoverInserts);
    }
    gapDeletes.length = 0;
    gapInserts.length = 0;
  };

  for (const op of ops) {
    if (op.type === "equal") {
      flushGap(op.baseIndex);
      replacement[op.baseIndex] = base[op.baseIndex];
      lastBase = op.baseIndex;
    } else if (op.type === "delete") {
      gapDeletes.push(op.baseIndex);
    } else {
      gapInserts.push(op.sideIndex);
    }
  }
  flushGap(n);

  return { replacement, insertsBefore, trailingInserts };
}

function lcsOps(base: string[], side: string[]): LcsOp[] {
  const n = base.length;
  const m = side.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i][j] =
        base[i] === side[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const ops: LcsOp[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (base[i] === side[j]) {
      ops.push({ type: "equal", baseIndex: i, sideIndex: j });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ type: "delete", baseIndex: i, sideIndex: -1 });
      i += 1;
    } else {
      ops.push({ type: "insert", baseIndex: -1, sideIndex: j });
      j += 1;
    }
  }
  while (i < n) {
    ops.push({ type: "delete", baseIndex: i, sideIndex: -1 });
    i += 1;
  }
  while (j < m) {
    ops.push({ type: "insert", baseIndex: -1, sideIndex: j });
    j += 1;
  }
  return ops;
}

/** 过长时退化为公共前缀 + 公共后缀，中间整块作为删除/新增。 */
function fallbackOps(base: string[], side: string[]): LcsOp[] {
  const n = base.length;
  const m = side.length;
  let prefix = 0;
  while (prefix < n && prefix < m && base[prefix] === side[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < n - prefix &&
    suffix < m - prefix &&
    base[n - 1 - suffix] === side[m - 1 - suffix]
  ) {
    suffix += 1;
  }
  const ops: LcsOp[] = [];
  for (let i = 0; i < prefix; i += 1) {
    ops.push({ type: "equal", baseIndex: i, sideIndex: i });
  }
  for (let i = prefix; i < n - suffix; i += 1) {
    ops.push({ type: "delete", baseIndex: i, sideIndex: -1 });
  }
  for (let j = prefix; j < m - suffix; j += 1) {
    ops.push({ type: "insert", baseIndex: -1, sideIndex: j });
  }
  for (let k = 0; k < suffix; k += 1) {
    ops.push({ type: "equal", baseIndex: n - suffix + k, sideIndex: m - suffix + k });
  }
  return ops;
}

function classifyBaseRow(
  base: string,
  computer: string | null,
  phone: string | null,
): Pick<
  MergeSegment,
  "kind" | "inserted" | "desktopDeleted" | "phoneDeleted" | "competing" | "defaultChoice"
> {
  const desktopChanged = computer !== base;
  const phoneChanged = phone !== base;
  const desktopDeleted = computer === null;
  const phoneDeleted = phone === null;

  let kind: MergeSegmentKind;
  if (!desktopChanged && !phoneChanged) {
    kind = "same";
  } else if (desktopChanged && !phoneChanged) {
    kind = "desktop";
  } else if (!desktopChanged && phoneChanged) {
    kind = "phone";
  } else {
    kind = "both";
  }

  // 双方都改但最终内容一致（含双方都删除）时无需逐段决定。
  const competing =
    kind === "both" && computer !== phone;

  let defaultChoice: MergeChoice | undefined;
  if (kind === "same" || kind === "desktop") {
    defaultChoice = "computer";
  } else if (kind === "phone") {
    defaultChoice = "phone";
  } else if (!competing) {
    // 双方改成相同内容，沿用电脑稿即可（内容与手机相同）。
    defaultChoice = "computer";
  }

  return {
    kind,
    inserted: false,
    desktopDeleted,
    phoneDeleted,
    competing,
    defaultChoice,
  };
}

/** 三栏段落对齐：基线为脊柱，返回带分类与默认决定的段落行。 */
export function alignMergeSegments(
  baseContent: string | null | undefined,
  computerContent: string | null | undefined,
  phoneContent: string | null | undefined,
): MergeSegment[] {
  const base = splitParagraphs(baseContent);
  const computer = splitParagraphs(computerContent);
  const phone = splitParagraphs(phoneContent);

  const dAlign = alignSideToBase(base, computer);
  const pAlign = alignSideToBase(base, phone);

  const rows: Array<Omit<MergeSegment, "id" | "index">> = [];

  const pushInsert = (text: string, side: "desktop" | "phone"): void => {
    rows.push({
      base: null,
      computer: side === "desktop" ? text : null,
      phone: side === "phone" ? text : null,
      kind: side,
      inserted: true,
      desktopDeleted: false,
      phoneDeleted: false,
      competing: false,
      defaultChoice: side === "desktop" ? "computer" : "phone",
    });
  };

  for (let i = 0; i < base.length; i += 1) {
    for (const text of dAlign.insertsBefore[i]) pushInsert(text, "desktop");
    for (const text of pAlign.insertsBefore[i]) pushInsert(text, "phone");

    const b = base[i];
    const d = dAlign.replacement[i];
    const p = pAlign.replacement[i];
    rows.push({
      base: b,
      computer: d,
      phone: p,
      ...classifyBaseRow(b, d, p),
    });
  }

  for (const text of dAlign.trailingInserts) pushInsert(text, "desktop");
  for (const text of pAlign.trailingInserts) pushInsert(text, "phone");

  return rows.map((row, index) => ({
    id: `seg-${index}`,
    index,
    ...row,
  }));
}

/** 段落展示标签：未改 / 仅电脑改 / 仅手机改 / 双方都改，新增、删除加后缀。 */
export function segmentKindLabel(segment: Pick<MergeSegment, "kind" | "inserted" | "desktopDeleted" | "phoneDeleted">): string {
  const baseLabel =
    segment.kind === "same"
      ? "未改"
      : segment.kind === "desktop"
        ? "仅电脑改"
        : segment.kind === "phone"
          ? "仅手机改"
          : "双方都改";
  const suffix: string[] = [];
  if (segment.inserted) suffix.push("新增");
  if (segment.desktopDeleted) suffix.push("电脑删除");
  if (segment.phoneDeleted) suffix.push("手机删除");
  return suffix.length > 0 ? `${baseLabel} · ${suffix.join(" / ")}` : baseLabel;
}

/** 实际生效的决定：手动选择优先，否则用默认；竞争段未决时兜底电脑（预览会被拦截）。 */
export function resolveChoice(
  segment: MergeSegment,
  decisions: Record<string, MergeChoice> | undefined,
): MergeChoice {
  const explicit = decisions?.[segment.id];
  if (explicit === "computer" || explicit === "phone" || explicit === "both") return explicit;
  return segment.defaultChoice ?? "computer";
}

/** 统计需要决定的竞争段与已决定数。 */
export function mergeProgress(
  segments: MergeSegment[],
  decisions: Record<string, MergeChoice> | undefined,
): MergeProgress {
  const requiredSegments = segments.filter((s) => s.competing);
  const decided = requiredSegments.filter((s) => {
    const choice = decisions?.[s.id];
    return choice === "computer" || choice === "phone" || choice === "both";
  }).length;
  const missing = requiredSegments.length - decided;
  return {
    required: requiredSegments.length,
    decided,
    ready: missing === 0,
    missing,
  };
}

/** 各决定项实际生效的段数（含自动沿用）。 */
export function choiceCounts(
  segments: MergeSegment[],
  decisions: Record<string, MergeChoice> | undefined,
): Record<MergeChoice, number> {
  const counts: Record<MergeChoice, number> = { computer: 0, phone: 0, both: 0 };
  for (const segment of segments) {
    counts[resolveChoice(segment, decisions)] += 1;
  }
  return counts;
}

function summarize(segments: MergeSegment[]): MergeSummary {
  const summary: MergeSummary = {
    total: segments.length,
    unchanged: 0,
    desktopOnly: 0,
    phoneOnly: 0,
    bothChanged: 0,
    competing: 0,
    autoAdopted: 0,
    inserted: 0,
    deleted: 0,
  };
  for (const segment of segments) {
    if (segment.inserted) summary.inserted += 1;
    if (segment.desktopDeleted || segment.phoneDeleted) summary.deleted += 1;
    if (segment.kind === "same") {
      summary.unchanged += 1;
      continue;
    }
    if (segment.kind === "desktop") summary.desktopOnly += 1;
    if (segment.kind === "phone") summary.phoneOnly += 1;
    if (segment.kind === "both") summary.bothChanged += 1;
    if (segment.competing) {
      summary.competing += 1;
    } else {
      summary.autoAdopted += 1;
    }
  }
  return summary;
}

/** 按决定生成合并正文：保留双方时电脑段在前、手机段在后。 */
export function buildMergedContent(
  segments: MergeSegment[],
  decisions: Record<string, MergeChoice> | undefined,
  separator: string,
): string {
  const paragraphs: string[] = [];
  for (const segment of segments) {
    const choice = resolveChoice(segment, decisions);
    if (choice === "computer") {
      if (segment.computer) paragraphs.push(segment.computer);
    } else if (choice === "phone") {
      if (segment.phone) paragraphs.push(segment.phone);
    } else {
      // both：电脑在前，手机在后；空单元格跳过。
      if (segment.computer) paragraphs.push(segment.computer);
      if (segment.phone) paragraphs.push(segment.phone);
    }
  }
  return paragraphs.join(separator);
}

/** 相对电脑当前稿的字符增删统计（按非空白字符做 LCS，避免换行归一化噪声）。 */
export function computeMergeStats(
  computerContent: string,
  mergedContent: string,
): MergeTextStats {
  const before = computerContent.replace(/\s/g, "");
  const after = mergedContent.replace(/\s/g, "");
  const addedChars = after.length - lcsLength(before, after);
  const removedChars = before.length - lcsLength(before, after);
  return {
    addedChars,
    removedChars,
    netChars: addedChars - removedChars,
    paragraphs: splitParagraphs(mergedContent).length,
  };
}

function lcsLength(a: string, b: string): number {
  if (a.length === 0 || b.length === 0) return 0;
  if (a.length * b.length > MAX_PARAGRAPH_LCS_CELLS) {
    // 超长文本退化为公共前后缀，给出近似增删量。
    let prefix = 0;
    while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1;
    let suffix = 0;
    while (
      suffix < a.length - prefix &&
      suffix < b.length - prefix &&
      a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
    ) {
      suffix += 1;
    }
    return prefix + suffix;
  }
  const dp: Uint32Array = new Uint32Array(b.length + 1);
  for (let i = 1; i <= a.length; i += 1) {
    let previous = 0;
    for (let j = 1; j <= b.length; j += 1) {
      const current = dp[j];
      if (a[i - 1] === b[j - 1]) {
        dp[j] = previous + 1;
      } else {
        dp[j] = Math.max(dp[j], dp[j - 1]);
      }
      previous = current;
    }
  }
  return dp[b.length];
}

/** 标题冲突判定：电脑标题与手机标题不一致（空标题不视为冲突）。 */
export function hasTitleConflict(computerTitle: string, phoneTitle: string): boolean {
  const c = (computerTitle ?? "").trim();
  const p = (phoneTitle ?? "").trim();
  return c.length > 0 && p.length > 0 && c !== p;
}

/**
 * 生成完整合并结果。
 * 竞争段未决定或手动标题为空时 titleError/ready 会给出阻塞原因；
 * 纯函数仍返回确定性的兜底正文（竞争段按电脑稿），由 UI 拦截预览。
 */
export function buildMergedDraft(input: MergeInput): MergedDraft {
  const segments = alignMergeSegments(
    input.baseContent,
    input.computerContent,
    input.phoneContent,
  );
  const summary = summarize(segments);
  const progress = mergeProgress(segments, input.decisions);
  const titleConflict = hasTitleConflict(input.computerTitle, input.phoneTitle);

  let title = input.computerTitle.trim();
  let titleError: string | null = null;
  if (titleConflict) {
    if (input.titleChoice === "phone") {
      title = input.phoneTitle.trim();
    } else if (input.titleChoice === "manual") {
      title = (input.manualTitle ?? "").trim();
      if (!title) titleError = "手动标题不能为空";
    } else {
      title = input.computerTitle.trim();
    }
  }

  const separator = detectParagraphSeparator(input.computerContent)
    ?? detectParagraphSeparator(input.phoneContent)
    ?? "\n";
  const content = buildMergedContent(segments, input.decisions, separator);
  const stats = computeMergeStats(input.computerContent, content);
  const counts = choiceCounts(segments, input.decisions);

  return {
    title,
    content,
    segments,
    summary,
    stats,
    progress,
    titleConflict,
    titleError,
    choiceCounts: counts,
  };
}

/** 合并是否可提交：竞争段全部决定且标题合法。 */
export function isMergeReady(draft: MergedDraft): boolean {
  return draft.progress.ready && draft.titleError === null;
}
