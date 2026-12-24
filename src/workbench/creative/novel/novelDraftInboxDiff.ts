//! 手机草稿与电脑原稿的并排行级对照（纯函数）。
//!
//! 只做展示辅助：不改正文、不参与保存判定。行数过大时退化为「公共前后缀 +
//! 中间成对标记」，避免长章拖慢收件箱。

export type DraftDiffKind = "same" | "changed" | "added" | "removed";

export interface DraftDiffCell {
  kind: DraftDiffKind;
  text: string;
}

export interface DraftDiffRow {
  left: DraftDiffCell | null;
  right: DraftDiffCell | null;
}

export interface DraftDiffResult {
  rows: DraftDiffRow[];
  stats: { added: number; removed: number; changed: number };
}

const MAX_LCS_CELLS = 400_000;

function splitLines(text: string): string[] {
  const normalized = text.replace(/\r\n?/g, "\n");
  if (normalized === "") return [];
  return normalized.split("\n");
}

function pushBlock(rows: DraftDiffRow[], deletes: string[], inserts: string[]): void {
  const paired = Math.min(deletes.length, inserts.length);
  for (let index = 0; index < paired; index += 1) {
    rows.push({
      left: { kind: "changed", text: deletes[index] },
      right: { kind: "changed", text: inserts[index] },
    });
  }
  for (let index = paired; index < deletes.length; index += 1) {
    rows.push({ left: { kind: "removed", text: deletes[index] }, right: null });
  }
  for (let index = paired; index < inserts.length; index += 1) {
    rows.push({ left: null, right: { kind: "added", text: inserts[index] } });
  }
}

function fallbackDiff(a: string[], b: string[]): DraftDiffRow[] {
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
  const rows: DraftDiffRow[] = [];
  for (let index = 0; index < prefix; index += 1) {
    rows.push({
      left: { kind: "same", text: a[index] },
      right: { kind: "same", text: b[index] },
    });
  }
  const deletes = a.slice(prefix, a.length - suffix);
  const inserts = b.slice(prefix, b.length - suffix);
  if (deletes.length > 0 || inserts.length > 0) pushBlock(rows, deletes, inserts);
  for (let index = a.length - suffix; index < a.length; index += 1) {
    const rightIndex = index - a.length + b.length;
    rows.push({
      left: { kind: "same", text: a[index] },
      right: { kind: "same", text: b[rightIndex] },
    });
  }
  return rows;
}

export function diffDraftLines(originalText: string, proposedText: string): DraftDiffResult {
  const original = splitLines(originalText);
  const proposed = splitLines(proposedText);
  const n = original.length;
  const m = proposed.length;

  const rows: DraftDiffRow[] =
    n === 0 && m === 0
      ? []
      : n * m > MAX_LCS_CELLS
        ? fallbackDiff(original, proposed)
        : lcsDiff(original, proposed);

  let added = 0;
  let removed = 0;
  let changed = 0;
  for (const row of rows) {
    if (row.left?.kind === "changed" && row.right?.kind === "changed") changed += 1;
    else if (row.right?.kind === "added") added += 1;
    else if (row.left?.kind === "removed") removed += 1;
  }
  return { rows, stats: { added, removed, changed } };
}

function lcsDiff(a: string[], b: string[]): DraftDiffRow[] {
  const n = a.length;
  const m = b.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const rows: DraftDiffRow[] = [];
  let i = 0;
  let j = 0;
  let deletes: string[] = [];
  let inserts: string[] = [];
  const flush = (): void => {
    if (deletes.length === 0 && inserts.length === 0) return;
    pushBlock(rows, deletes, inserts);
    deletes = [];
    inserts = [];
  };
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      flush();
      rows.push({
        left: { kind: "same", text: a[i] },
        right: { kind: "same", text: b[j] },
      });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      deletes.push(a[i]);
      i += 1;
    } else {
      inserts.push(b[j]);
      j += 1;
    }
  }
  while (i < n) {
    deletes.push(a[i]);
    i += 1;
  }
  while (j < m) {
    inserts.push(b[j]);
    j += 1;
  }
  flush();
  return rows;
}