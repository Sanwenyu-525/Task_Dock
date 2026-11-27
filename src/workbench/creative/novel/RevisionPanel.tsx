//! 小说 Phase 4「正文版本」模块。
//!
//! - 版本 = 当前正文的不可变历史副本，不参与编辑；
//! - 对比 = 历史版本 vs 另一个历史版本或当前正文（行级 LCS，后端计算）；
//! - 恢复 = 先自动保留当前正文，再写回历史；哈希不符拒绝覆盖。
//!
//! 空正文、与最近快照同内容、归档项目都由后端拒绝，前端只做可读的入口提示。

import { useEffect, useMemo, useRef, useState } from "react";
import { Clock3, FileClock, GitCompare, Plus, RotateCcw } from "lucide-react";
import { ConfirmDialog, EmptyState, Select, type SelectOption } from "../../../components/ui";
import type { CreativeModuleProps } from "../types";
import type { NovelChapterSummary } from "./types";
import {
  novelChapterList,
  novelManuscriptRevisionCreate,
  novelManuscriptRevisionDiff,
  novelManuscriptRevisionGet,
  novelManuscriptRevisionList,
  novelManuscriptRevisionRestore,
} from "./ipc";
import type {
  NovelManuscriptRevision,
  NovelManuscriptRevisionDetail,
  NovelManuscriptRevisionList,
  NovelRevisionDiff,
  RevisionSource,
} from "./revisionsReview";
import {
  REVISION_SOURCES,
  REVISION_SOURCE_LABELS,
  diffStatsText,
  revisionLabel,
  revisionSourceLabel,
} from "./revisionsReview";
import { ArchivedBanner, Field, LoadError, errorText } from "./shared";

const SOURCE_OPTIONS: SelectOption<RevisionSource>[] = REVISION_SOURCES.map((source) => ({
  value: source,
  label: REVISION_SOURCE_LABELS[source],
}));

function stamp(iso: string): string {
  if (!iso) return "—";
  return iso.replace("T", " ").slice(0, 16);
}

function revisionMeta(revision: NovelManuscriptRevision): string {
  return `${revision.wordCount} 字 · ${stamp(revision.createdAt)}`;
}

function DiffLine({ line }: { line: NovelRevisionDiff["lines"][number] }) {
  const mark = line.kind === "added" ? "+" : line.kind === "removed" ? "-" : " ";
  return (
    <div className={`novel-diff-line is-${line.kind}`}>
      <span className="novel-diff-gutter">{line.oldLine ?? ""}</span>
      <span className="novel-diff-gutter">{line.newLine ?? ""}</span>
      <span className="novel-diff-mark" aria-hidden="true">
        {mark}
      </span>
      <span className="novel-diff-text">
        {line.kind === "changed" ? (
          <>
            <del>{line.oldText || " "}</del>
            <ins>{line.newText || " "}</ins>
          </>
        ) : (
          line.oldText || line.newText || " "
        )}
      </span>
    </div>
  );
}

export function RevisionPanel({ projectId, archived, onNotice }: CreativeModuleProps) {
  const [chapters, setChapters] = useState<NovelChapterSummary[]>([]);
  const [chapterId, setChapterId] = useState("");
  const [list, setList] = useState<NovelManuscriptRevisionList | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<NovelManuscriptRevisionDetail | null>(null);
  const [compareId, setCompareId] = useState<string | null>(null);
  const [diff, setDiff] = useState<NovelRevisionDiff | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [source, setSource] = useState<RevisionSource>("manual");
  const [note, setNote] = useState("");
  const [restoreTarget, setRestoreTarget] = useState<NovelManuscriptRevision | null>(null);
  const mountedRef = useRef(true);
  const seqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      seqRef.current += 1;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    novelChapterList(projectId)
      .then((result) => {
        if (cancelled || !mountedRef.current) return;
        setChapters(result.chapters);
        setChapterId((current) => {
          if (current && result.chapters.some((chapter) => chapter.id === current)) return current;
          return result.chapters[0]?.id ?? "";
        });
      })
      .catch((error) => {
        if (!cancelled && mountedRef.current) setLoadError(errorText(error));
      })
      .finally(() => {
        if (!cancelled && mountedRef.current) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  async function loadVersions(chapter: string, keepId: string | null = null) {
    if (!chapter) {
      setList(null);
      setSelectedId(null);
      setDetail(null);
      setDiff(null);
      return;
    }
    const seq = ++seqRef.current;
    setLoadError(null);
    try {
      const result = await novelManuscriptRevisionList(projectId, chapter);
      if (!mountedRef.current || seq !== seqRef.current) return;
      setList(result);
      const exists = keepId && result.revisions.some((revision) => revision.id === keepId);
      setSelectedId(exists ? keepId : (result.revisions[0]?.id ?? null));
    } catch (error) {
      if (!mountedRef.current || seq !== seqRef.current) return;
      setLoadError(errorText(error));
      setList(null);
    }
  }

  useEffect(() => {
    setCompareId(null);
    setDiff(null);
    setDetail(null);
    setSelectedId(null);
    void loadVersions(chapterId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chapterId]);

  useEffect(() => {
    if (!selectedId || !chapterId) {
      setDetail(null);
      setDiff(null);
      return;
    }
    let cancelled = false;
    const seq = ++seqRef.current;
    setBusy(true);
    Promise.all([
      novelManuscriptRevisionGet(projectId, selectedId),
      novelManuscriptRevisionDiff(projectId, chapterId, selectedId, compareId),
    ])
      .then(([revisionDetail, revisionDiff]) => {
        if (cancelled || !mountedRef.current || seq !== seqRef.current) return;
        setDetail(revisionDetail);
        setDiff(revisionDiff);
      })
      .catch((error) => {
        if (!cancelled && mountedRef.current && seq === seqRef.current) {
          setActionError(errorText(error));
          setDetail(null);
          setDiff(null);
        }
      })
      .finally(() => {
        if (!cancelled && mountedRef.current && seq === seqRef.current) setBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, chapterId, selectedId, compareId]);

  const chapterOptions = useMemo(
    () => chapters.map((chapter) => ({ value: chapter.id, label: chapter.title })),
    [chapters],
  );
  const revisionOptions = useMemo(
    () =>
      (list?.revisions ?? []).map((revision) => ({
        value: revision.id,
        label: revisionLabel(revision),
      })),
    [list],
  );
  const selected = list?.revisions.find((revision) => revision.id === selectedId) ?? null;
  const compareTarget = list?.revisions.find((revision) => revision.id === compareId) ?? null;
  const emptyChapter = Boolean(list && list.chapter.wordCount === 0);
  const sameAsLatest = Boolean(list?.revisions[0]?.matchesCurrent);
  const canSnapshot = Boolean(chapterId) && !emptyChapter && !sameAsLatest;

  async function createSnapshot() {
    if (!chapterId) return;
    setBusy(true);
    setActionError(null);
    try {
      const saved = await novelManuscriptRevisionCreate(projectId, chapterId, { source, note });
      await loadVersions(chapterId, saved.id);
      setNote("");
      onNotice("ok", `已创建第 ${saved.revisionNo} 版快照`);
    } catch (error) {
      const message = errorText(error);
      setActionError(message);
      onNotice("error", message);
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  async function restore() {
    if (!restoreTarget) return;
    setBusy(true);
    setActionError(null);
    try {
      const result = await novelManuscriptRevisionRestore(
        projectId,
        restoreTarget.id,
        list?.chapter.contentSha256 ?? "",
      );
      setRestoreTarget(null);
      await loadVersions(chapterId, restoreTarget.id);
      onNotice(
        "ok",
        `已恢复第 ${result.restoredFromRevisionNo} 版；恢复前正文已保存为自动快照`,
      );
    } catch (error) {
      const message = errorText(error);
      setActionError(message);
      onNotice("error", message);
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  if (loadError && !list) {
    return (
      <div className="novel-revisions-shell">
        <LoadError message={loadError} onRetry={() => void loadVersions(chapterId)} />
      </div>
    );
  }

  return (
    <div className="novel-revisions-shell">
      {archived && <ArchivedBanner />}
      <header className="novel-arc-list-head">
        <div>
          <h2>正文版本</h2>
          <p className="novel-meta">
            快照只保留历史，不随每次自动保存生成；恢复前会自动保留当前正文。
          </p>
        </div>
        <span className="novel-badge">
          <FileClock size={12} /> {list?.revisions.length ?? 0} 个快照
        </span>
      </header>

      <Field label="选择章节">
        <Select
          ariaLabel="版本所属章节"
          value={chapterId}
          options={chapterOptions}
          placeholder={loading ? "正在加载章节…" : "没有可版本化的章节"}
          disabled={loading || chapters.length === 0 || busy}
          onChange={(id) => setChapterId(id)}
        />
      </Field>

      {!chapterId ? (
        <EmptyState
          title="还没有可版本化的章节"
          hint="先在「正文」创建章节并写入正文，再回来建立第一个快照。"
        />
      ) : (
        <div className="novel-revision-grid">
          <section className="novel-revision-list" aria-label="正文历史快照">
            <div className="novel-arc-list-head">
              <div>
                <h3>{list?.chapter.title ?? "章节"}</h3>
                <p className="novel-meta">
                  当前 {list?.chapter.wordCount ?? 0} 字
                  {list ? ` · ${stamp(list.chapter.updatedAt)} 更新` : ""}
                </p>
              </div>
            </div>

            {(list?.revisions.length ?? 0) === 0 ? (
              <EmptyState
                title="还没有历史快照"
                hint="写到一个阶段后手动创建快照，后续就有可对比、可恢复的版本。"
              />
            ) : (
              <ul className="novel-revision-rows">
                {list?.revisions.map((revision) => (
                  <li key={revision.id}>
                    <button
                      type="button"
                      className={`novel-revision-row${
                        revision.id === selectedId ? " is-selected" : ""
                      }`}
                      aria-label={revisionLabel(revision)}
                      onClick={() => {
                        setSelectedId(revision.id);
                        setCompareId(null);
                      }}
                    >
                      <span className="novel-revision-no">#{revision.revisionNo}</span>
                      <span>
                        <strong>{revisionSourceLabel(revision.source)}</strong>
                        <span className="novel-meta">
                          {revisionMeta(revision)}
                          {revision.note ? ` · ${revision.note}` : ""}
                        </span>
                      </span>
                      {revision.matchesCurrent && <span className="novel-badge">当前</span>}
                    </button>
                  </li>
                ))}
              </ul>
            )}

            <div className="novel-revision-create">
              <Field label="快照类型">
                <Select
                  ariaLabel="快照类型"
                  value={source}
                  options={SOURCE_OPTIONS}
                  disabled={archived || busy}
                  onChange={(value) => setSource(value as RevisionSource)}
                />
              </Field>
              <Field label="快照备注" hint="可选，说明这一版定稿在哪">
                <input
                  className="novel-input"
                  value={note}
                  maxLength={1000}
                  disabled={archived || busy}
                  onChange={(event) => setNote(event.target.value)}
                  placeholder="例如：第三章冲突改完"
                />
              </Field>
              <button
                type="button"
                className="novel-btn novel-btn-primary"
                disabled={archived || busy || !canSnapshot}
                onClick={() => void createSnapshot()}
              >
                <Plus size={13} /> 为当前正文创建快照
              </button>
              {emptyChapter && (
                <p className="novel-meta">当前章节正文为空，不能创建快照；先写入正文。</p>
              )}
              {sameAsLatest && (
                <p className="novel-meta">当前正文与最近快照一致；继续写作后再创建新快照。</p>
              )}
              {actionError && <p className="novel-field-error">{actionError}</p>}
            </div>
          </section>

          <section className="novel-revision-detail" aria-label="版本详情与对比">
            {!selected ? (
              <EmptyState
                title="选择一个历史版本"
                hint="版本内容只读；可对比当前正文，或恢复为当前正文。"
              />
            ) : (
              <>
                <header className="novel-revision-detail-head">
                  <div>
                    <h3>{revisionLabel(selected)}</h3>
                    <p className="novel-meta">
                      <Clock3 size={12} /> {stamp(selected.createdAt)} · {selected.wordCount} 字
                      {selected.note ? ` · ${selected.note}` : ""}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="novel-btn"
                    disabled={archived || busy || selected.matchesCurrent}
                    onClick={() => setRestoreTarget(selected)}
                  >
                    <RotateCcw size={13} /> 恢复此版本
                  </button>
                </header>

                <div className="novel-revision-compare">
                  <Field label="对比目标">
                    <Select
                      ariaLabel="对比目标版本"
                      value={compareId ?? ""}
                      options={revisionOptions}
                      placeholder="当前正文"
                      disabled={busy}
                      onChange={(value) => setCompareId(value || null)}
                    />
                  </Field>
                  <p className="novel-meta">
                    {compareTarget
                      ? `对比：${revisionLabel(selected)} → ${revisionLabel(compareTarget)}`
                      : `对比：${revisionLabel(selected)} → 当前正文`}
                  </p>
                </div>

                {diff && (
                  <div className="novel-diff-panel" aria-label="版本逐行对比">
                    <div className="novel-diff-head">
                      <span>
                        <GitCompare size={13} /> {diffStatsText(diff.stats)}
                      </span>
                      <span className="novel-meta">
                        {diff.from.wordCount} 字 → {diff.to.wordCount} 字
                      </span>
                    </div>
                    <div className="novel-diff-lines">
                      {diff.lines.map((line, index) => (
                        <DiffLine key={`${line.kind}-${index}`} line={line} />
                      ))}
                    </div>
                  </div>
                )}

                <details className="novel-revision-preview" open>
                  <summary>历史正文预览（{detail?.charCount ?? selected.charCount} 字符）</summary>
                  <pre>{detail?.content ?? "正在读取版本内容…"}</pre>
                </details>

                {selected.matchesCurrent && (
                  <p className="novel-meta">该快照与当前正文一致；恢复入口已置灰。</p>
                )}
              </>
            )}
          </section>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(restoreTarget)}
        title="恢复到这个历史版本？"
        confirmLabel="恢复并保留当前正文"
        detail={
          restoreTarget
            ? `“${revisionLabel(restoreTarget)}”会写回当前章节；恢复前的正文会自动创建一条「恢复前自动快照」，旧版本不会被删除。`
            : undefined
        }
        onCancel={() => setRestoreTarget(null)}
        onConfirm={() => void restore()}
      />
    </div>
  );
}
