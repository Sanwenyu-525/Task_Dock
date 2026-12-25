import { Fragment, useRef, useState } from "react";
import { AlertTriangle, Search } from "lucide-react";
import type { DwsChangedFile } from "./types";
import { D1Empty, D1Note } from "./ui";

interface FileBucket {
  key: string;
  label: string;
  files: DwsChangedFile[];
}

/** porcelain 两位状态码：X = 暂存区，Y = 工作区，`??` = 未跟踪。 */
function splitStatus(status: string): { x: string; y: string; untracked: boolean; conflict: boolean } {
  const raw = status.padEnd(2, " ").slice(0, 2);
  const untracked = raw === "??";
  const conflict = /^(UU|AA|DD|AU|UA|DU|UD)$/.test(raw);
  return { x: raw[0] ?? " ", y: raw[1] ?? " ", untracked, conflict };
}

export function bucketFiles(files: DwsChangedFile[]): FileBucket[] {
  const buckets: Record<string, DwsChangedFile[]> = {
    conflict: [],
    staged: [],
    unstaged: [],
    untracked: [],
  };
  for (const file of files) {
    const { x, y, untracked, conflict } = splitStatus(file.status);
    if (conflict) buckets.conflict.push(file);
    else if (untracked) buckets.untracked.push(file);
    else if (x !== " ") buckets.staged.push(file);
    else if (y !== " ") buckets.unstaged.push(file);
    else buckets.unstaged.push(file);
  }
  const out: FileBucket[] = [
    { key: "conflict", label: "未解决冲突", files: buckets.conflict },
    { key: "staged", label: "已暂存", files: buckets.staged },
    { key: "unstaged", label: "未暂存", files: buckets.unstaged },
    { key: "untracked", label: "未跟踪", files: buckets.untracked },
  ];
  return out.filter((bucket) => bucket.files.length > 0);
}

export function statusLetter(status: string): string {
  const { x, y, untracked } = splitStatus(status);
  if (untracked) return "??";
  const pick = y !== " " ? y : x;
  const map: Record<string, string> = { M: "M", A: "A", D: "D", R: "R", C: "C", U: "U", T: "T" };
  return map[pick] ?? pick.trim() ?? "·";
}

/** porcelain 字母 → 中文状态（图标列保留字母，便于对照 git 输出）。 */
function statusWord(letter: string): string {
  const map: Record<string, string> = {
    M: "修改",
    A: "新增",
    D: "删除",
    R: "重命名",
    C: "复制",
    U: "冲突",
    T: "类型变更",
    "??": "未跟踪",
  };
  return map[letter] ?? (letter === "·" ? "未识别" : letter);
}

export function statusToneClass(letter: string): "success" | "warning" | "danger" | "info" | "neutral" {
  if (letter === "A") return "success";
  if (letter === "??") return "info";
  if (letter === "D") return "danger";
  if (letter === "U") return "danger";
  if (letter === "M") return "warning";
  return "neutral";
}

function bucketToneClass(key: string): "success" | "warning" | "danger" | "neutral" {
  if (key === "staged") return "success";
  if (key === "unstaged") return "warning";
  if (key === "conflict") return "danger";
  return "neutral";
}

export function GitChangedFiles({
  buckets,
  fileCount,
  truncated,
  selectedPath,
  onSelect,
}: {
  buckets: FileBucket[];
  fileCount: number;
  truncated: boolean;
  selectedPath: string | null;
  onSelect: (path: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const listRef = useRef<HTMLDivElement>(null);
  const activeFilter = buckets.some((bucket) => bucket.key === filter) ? filter : "all";
  const normalizedQuery = query.trim().replaceAll("\\", "/").toLowerCase();
  const visibleBuckets = (activeFilter === "all" ? buckets : buckets.filter((bucket) => bucket.key === activeFilter))
    .map((bucket) => ({
      ...bucket,
      files: normalizedQuery
        ? bucket.files.filter((file) => file.path.toLowerCase().includes(normalizedQuery))
        : bucket.files,
    }))
    .filter((bucket) => bucket.files.length > 0);
  const resultCount = visibleBuckets.reduce((count, bucket) => count + bucket.files.length, 0);
  const conflictCount = buckets.find((bucket) => bucket.key === "conflict")?.files.length ?? 0;

  function resetScroll() {
    if (listRef.current) listRef.current.scrollTop = 0;
  }

  return (
    <>
      <div className="d1-filterbar d1-git-filterbar">
        <div className="d1-toolbar d1-git-group-filter" role="group" aria-label="变更文件状态">
          {[{ key: "all", label: "全部", files: null }, ...buckets].map((bucket) => (
            <button
              key={bucket.key}
              type="button"
              className="d1-btn d1-git-chip-btn"
              data-size="sm"
              data-variant={activeFilter === bucket.key ? "soft" : "ghost"}
              aria-pressed={activeFilter === bucket.key}
              onClick={() => {
                resetScroll();
                setFilter(bucket.key);
              }}
            >
              {bucket.label} {bucket.files?.length ?? fileCount}
            </button>
          ))}
        </div>
        <label className="d1-search d1-git-search">
          <Search size={14} aria-hidden="true" />
          <input
            type="search"
            className="input-embedded"
            aria-label="搜索变更文件"
            placeholder="搜索文件路径…"
            value={query}
            onChange={(event) => {
              resetScroll();
              setQuery(event.target.value);
            }}
          />
        </label>
      </div>
      {truncated ? (
        <div className="d1-card-sub">
          改动条目超过探测上限，当前清单和搜索覆盖前 {fileCount} 项。完整结果可在仓库内用 <code>git status</code> 查看。
        </div>
      ) : null}
      {conflictCount > 0 ? (
        <D1Note tone="danger" icon={AlertTriangle}>
          有 {conflictCount} 个文件存在未解决冲突，必须先人工解决并确认文件所有权后再提交。
        </D1Note>
      ) : null}
      {normalizedQuery ? (
        <div className="d1-card-sub" role="status">匹配 {resultCount} 个文件</div>
      ) : null}
      {resultCount === 0 ? (
        <D1Empty>当前筛选条件下没有匹配的文件。</D1Empty>
      ) : (
        <div ref={listRef} className="d1-git-scroll d1-git-file-list" role="region" aria-label="变更文件列表" tabIndex={0}>
          {visibleBuckets.map((bucket) => (
            <Fragment key={bucket.key}>
              {bucket.files.map((file) => {
                const letter = statusLetter(file.status);
                return (
                  <button
                    type="button"
                    className="d1-file-row"
                    key={`${file.status}:${file.path}`}
                    aria-pressed={selectedPath === file.path}
                    onClick={() => onSelect(file.path)}
                  >
                    <span className="d1-file-status" data-tone={statusToneClass(letter)}>{letter}</span>
                    <span className="d1-file-path" title={file.path}>{file.path}</span>
                    <span
                      className="d1-git-row-chip"
                      data-tone={bucketToneClass(bucket.key)}
                      title={`${bucket.label} · ${file.group || "—"}`}
                    >{statusWord(letter)}</span>
                  </button>
                );
              })}
            </Fragment>
          ))}
        </div>
      )}
    </>
  );
}
