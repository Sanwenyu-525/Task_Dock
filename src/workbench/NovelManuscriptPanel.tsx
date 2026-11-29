//! 小说「正文」模块（B1，v58）：卷 → 章两级树 + 纯文本编辑器。
//!
//! 设计边界（与项目规范一致）：
//! - 复用 Project Workspace 项目上下文，不新建第二套项目/任务/窗口系统；
//! - 正文按章存 SQLite（`novel_chapters.content`），不写外部文件；
//! - 纯文本 textarea，无 Markdown/富文本/生成入口；自动保存为防抖写库，
//!   失焦、切换章节与组件卸载时立即落盘；
//! - 所有异步结果都校验「仍是当前项目」，切换项目后不把旧项目结果写进新项目。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Info,
  Loader2,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";

import { ConfirmDialog, EmptyState } from "../components/ui";
import WorkspaceSplit from "./WorkspaceSplit";
import { ManuscriptDeleteDialog } from "./ManuscriptDeleteDialog";
import "./creative/novel/manuscript.css";
import "./manuscriptEditor.css";
import {
  novelChapterDelete,
  novelChapterDeleteImpact,
  novelChapterGet,
  novelChapterList,
  novelChapterSave,
  novelChapterSaveContent,
  novelVolumeDelete,
  novelVolumeDeleteImpact,
  novelVolumeList,
  novelVolumeSave,
  type NovelChapter,
  type NovelChapterSummary,
  type NovelDeleteImpact,
  type NovelVolume,
} from "../lib/bridge";
import { ChapterContextPanel } from "./creative/novel/ChapterContextPanel";
import { refChapterLabel } from "./creative/novel/chapterLabels";
import {
  EMPTY_CHAPTER_REF_COUNTS,
  type ChapterRefCounts,
} from "./creative/novel/types";
import { errorMessage } from "../lib/errors";
import { logEvent } from "../lib/diagnostics";
import { traceWorkbenchClose } from "../lib/closeTrace";

const AUTOSAVE_MS = 900;

// 自动保存 / 纯文本说明：不占正文视觉流，收进底部状态条右侧图标的 data-tip。
const EDITOR_HINT =
  `停止输入约 ${AUTOSAVE_MS / 1000} 秒后自动写入本地数据库；失焦、切换章节、切换模块与切换项目时立即保存。` +
  "纯文本保存，不解析 Markdown；单章上限 8 MiB。";

/**
 * 诊断用的脱敏章节标识：只保留前 8 位，足以串联同一章的保存链路，
 * 但不含正文、项目名或文件路径。
 */
function traceChapterId(id: string | null): string | null {
  if (!id) return null;
  return id.length <= 8 ? id : id.slice(0, 8);
}

function elapsedMs(startedAt: number): number {
  try {
    return Math.max(0, Math.round(performance.now() - startedAt));
  } catch {
    return 0;
  }
}

/**
 * 正文保存链路诊断：诊断中心（结构化可检索）+ 终端（与 Rust 关闭日志同一时间线）。
 *
 * 隐私边界：只记录章节短 ID、脏稿/在途/归档等状态与耗时，**绝不记录正文**。
 * 这条链路只用于回答「关闭时到底卡在哪个 await」。
 */
function manuscriptTrace(
  event: string,
  fields: {
    chapterId?: string | null;
    dirty?: boolean;
    inflight?: boolean;
    archived?: boolean;
    durationMs?: number;
    result?: string;
  },
): void {
  const metadata: Record<string, string | number | boolean> = {
    chapter: traceChapterId(fields.chapterId ?? null) ?? "none",
    dirty: fields.dirty ?? false,
    inflight: fields.inflight ?? false,
    archived: fields.archived ?? false,
  };
  if (fields.result) metadata.result = fields.result;
  logEvent({
    level: event.endsWith("_FAILED") ? "WARN" : "INFO",
    module: "workbench",
    action: "manuscript-save",
    event: event.toLowerCase().replace(/_/g, "-"),
    duration_ms: fields.durationMs,
    metadata,
  });
  traceWorkbenchClose(event, {
    module: "manuscript",
    detail: `chapter=${traceChapterId(fields.chapterId ?? null) ?? "none"}`,
    durationMs: fields.durationMs,
    result: fields.result ?? null,
  });
}

type NoticeKind = "ok" | "error" | "info";
type SaveState = "idle" | "pending" | "saving" | "saved" | "error" | "conflict";
type DeleteTarget =
  | { kind: "chapter"; chapter: NovelChapterSummary }
  | { kind: "volume"; volume: NovelVolume };

export interface NovelManuscriptPanelProps {
  projectId: string;
  archived: boolean;
  onNotice: (kind: NoticeKind, text: string) => void;
  /**
   * 向父级注册「离开前落盘」回调：父级切换模块/项目时必须 await 它，
   * 返回 false 表示保存失败、应取消离开。卸载时注册 null。
   */
  registerFlush?: (flush: (() => Promise<boolean>) | null) => void;
  /**
   * 概览「继续写这一章」带来的目标章节（第四轮）。
   * 只在首次加载章节树时消费一次：章节仍存在且属于当前项目才选中，
   * 否则回退到第一章；普通进入正文不传，保持原有选择逻辑。
   */
  initialChapterId?: string | null;
  /** 已消费 initialChapterId；父级据此清掉暂存的章节 ID，避免下次进入反复跳转。 */
  onInitialChapterApplied?: () => void;
}

function byOrder<T extends { sortOrder: number; createdAt: string; id: string }>(a: T, b: T) {
  if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
  if (a.createdAt !== b.createdAt) return a.createdAt.localeCompare(b.createdAt);
  return a.id.localeCompare(b.id);
}

/** 与 Rust 侧字数口径一致：非空白字符数。 */
function countWords(text: string): number {
  let count = 0;
  for (const ch of text) {
    if (!/\s/.test(ch)) count += 1;
  }
  return count;
}

function trimTitle(title: string): string {
  return title.trim();
}

/**
 * 章节最近落库时间（HH:mm）；仅用于底部状态条展示，不参与保存决策。
 * 非法时间串返回 null，不展示残缺时间。
 */
function formatSavedAt(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export default function NovelManuscriptPanel({
  projectId,
  archived,
  onNotice,
  registerFlush,
  initialChapterId,
  onInitialChapterApplied,
}: NovelManuscriptPanelProps) {
  const [volumes, setVolumes] = useState<NovelVolume[]>([]);
  const [chapters, setChapters] = useState<NovelChapterSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [chapter, setChapter] = useState<NovelChapter | null>(null);
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(true);
  const [chapterLoading, setChapterLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [newVolumeTitle, setNewVolumeTitle] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  /** 删除前影响快照：「永久删除 / 保留但引用失效」两组计数；0 也作为可读行展示。 */
  const [deleteImpact, setDeleteImpact] = useState<NovelDeleteImpact | null>(null);
  const [deleteImpactState, setDeleteImpactState] = useState<
    "idle" | "loading" | "ready" | "error"
  >("idle");
  const [busy, setBusy] = useState(false);
  /** 冲突提示是否展开：「稍后处理」只收起提示，`conflictRef` 仍保持禁用自动保存。 */
  const [conflictOpen, setConflictOpen] = useState(false);
  /** 冲突处理请求在途：避免「保存我的版本」被重复点击。 */
  const [conflictBusy, setConflictBusy] = useState(false);
  /** 「载入最新正文」会丢弃本地未保存修改，先弹确认框。 */
  const [confirmReloadOpen, setConfirmReloadOpen] = useState(false);

  /**
   * 右侧「本章资料」检查器：默认展开，窄容器由 CSS 转为下方抽屉。
   * 不改变正文保存状态机——面板只读章节 ID，不参与 flush 决策。
   */
  const [inspectorOpen, setInspectorOpen] = useState(true);
  /**
   * 窄容器（≤560px 容器宽度，约 800px 窗口）下检查器改为覆盖式抽屉并默认收起，
   * 避免 800px 窗口里资料栏把正文压到约 107px。用户手动开关后不再自动改回。
   */
  const [narrowLayout, setNarrowLayout] = useState(false);
  /**
   * 正文列阅读宽度档位：comfort = 舒适（约 46 汉字/行），wide = 宽屏（约 58 汉字/行）。
   * 只影响正文列最大宽度，不改变编辑器结构与保存状态机；上限由 CSS 变量控制，
   * 宽屏也不会随窗口无限扩张。
   */
  const [readingWidth, setReadingWidth] = useState<"comfort" | "wide">("comfort");
  /**
   * 空白章节引导：选中章节但正文为空时，先显示「开始写这一章」的大空态；
   * 用户点击后才渲染 textarea 并聚焦。只影响首次落笔，不参与保存状态机。
   */
  const [editorEngaged, setEditorEngaged] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const workbenchFrameRef = useRef<HTMLDivElement | null>(null);
  const inspectorUserToggledRef = useRef(false);
  const [chapterCounts, setChapterCounts] = useState<ChapterRefCounts>(
    EMPTY_CHAPTER_REF_COUNTS,
  );

  const mountedRef = useRef(true);
  const projectRef = useRef(projectId);
  const projectChangeTokenRef = useRef(0);
  const archivedRef = useRef(archived);
  const selectedRef = useRef<string | null>(null);
  const draftRef = useRef("");
  const savedRef = useRef("");
  /** 读取/保存成功后记录的正文哈希基线；保存时作为 expectedSha256 传给后端。 */
  const shaRef = useRef<string | null>(null);
  /** 冲突态：停止自动保存，直到用户明确选择载入最新或强制保存本地版本。 */
  const conflictRef = useRef(false);
  /** 当前在途的唯一正文保存请求；同一章节绝不并发写。 */
  const savePromiseRef = useRef<Promise<boolean> | null>(null);
  const timerRef = useRef<number | null>(null);
  const loadTokenRef = useRef(0);
  const chapterTokenRef = useRef(0);
  const skipRenameBlurRef = useRef(false);
  const deleteBusyRef = useRef(false);
  /** 影响请求代次：项目/目标变化、重新查询、关闭对话框时递增，作废旧响应。 */
  const deleteImpactTokenRef = useRef(0);
  const deleteTargetRef = useRef<DeleteTarget | null>(null);
  const flushRef = useRef<() => Promise<boolean>>(async () => true);
  // 通知回调只用于提示，不参与正文读取的 effect 依赖；父级重渲染不应触发重新读库。
  const onNoticeRef = useRef(onNotice);
  onNoticeRef.current = onNotice;
  /** 概览带来的目标章节与消费回调：只在首次读树时使用，避免 effect 依赖抖动。 */
  const initialChapterIdRef = useRef(initialChapterId ?? null);
  initialChapterIdRef.current = initialChapterId ?? null;
  const onInitialChapterAppliedRef = useRef(onInitialChapterApplied);
  onInitialChapterAppliedRef.current = onInitialChapterApplied;
  /** 一次性消费标记：同一面板实例内只按概览目标跳一次，后续刷新保持当前选择。 */
  const initialAppliedRef = useRef(false);

  selectedRef.current = selectedId;
  draftRef.current = draft;
  archivedRef.current = archived;
  deleteTargetRef.current = deleteTarget;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  /**
   * 删除前读取后端影响快照：章节与整卷分别请求对应命令。
   * 影响请求与正文保存互不阻塞，不串成一条 Promise 链把保存按钮拖死。
   * 代次 ref 作废旧响应：项目/目标变化、重新查询、关闭或卸载后晚到的响应不得回写；
   * 失败时清空上一次成功快照，不得把旧快照当成可删状态继续展示。
   */
  const loadDeleteImpact = useCallback(async () => {
    const target = deleteTargetRef.current;
    if (!target) return;
    const targetProject = projectRef.current;
    const token = ++deleteImpactTokenRef.current;
    setDeleteImpact(null);
    setDeleteImpactState("loading");
    const request =
      target.kind === "chapter"
        ? novelChapterDeleteImpact(targetProject, target.chapter.id)
        : novelVolumeDeleteImpact(targetProject, target.volume.id);
    try {
      const impact = await request;
      if (!mountedRef.current || token !== deleteImpactTokenRef.current) return;
      if (projectRef.current !== targetProject) return;
      setDeleteImpact(impact);
      setDeleteImpactState("ready");
    } catch {
      if (!mountedRef.current || token !== deleteImpactTokenRef.current) return;
      if (projectRef.current !== targetProject) return;
      setDeleteImpact(null);
      setDeleteImpactState("error");
    }
  }, []);

  useEffect(() => {
    if (!deleteTarget) {
      deleteImpactTokenRef.current += 1;
      setDeleteImpact(null);
      setDeleteImpactState("idle");
      return;
    }
    void loadDeleteImpact();
    return () => {
      deleteImpactTokenRef.current += 1;
    };
  }, [deleteTarget, projectId, loadDeleteImpact]);

  /**
   * 容器宽度监听：宽度 ≤720px 时资料检查器变成抽屉，并且**首次进入**默认收起。
   * jsdom 没有 ResizeObserver：测试环境保持默认展开，真实桌面由这里接管。
   */
  useEffect(() => {
    const frame = workbenchFrameRef.current;
    if (!frame || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? frame.clientWidth;
      const narrow = width <= 560;
      setNarrowLayout(narrow);
      if (!inspectorUserToggledRef.current) setInspectorOpen(!narrow);
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const loadTree = useCallback(async () => {
    const token = loadTokenRef.current + 1;
    loadTokenRef.current = token;
    setLoading(true);
    setError(null);
    try {
      const [volumeResult, chapterResult] = await Promise.all([
        novelVolumeList(projectId),
        novelChapterList(projectId),
      ]);
      if (!mountedRef.current || token !== loadTokenRef.current || projectRef.current !== projectId) {
        return;
      }
      setVolumes(volumeResult.volumes);
      setChapters(chapterResult.chapters);
      const requested = initialAppliedRef.current ? null : initialChapterIdRef.current;
      setSelectedId((current) => {
        if (requested) {
          // 必须同时校验章节存在且属于当前项目：不能把上一项目的 ID 当成有效目标。
          const target = chapterResult.chapters.find(
            (c) => c.id === requested && c.projectId === projectId,
          );
          // 目标已删除/不属于本项目时回退第一章，而不是停在旧选择。
          return target?.id ?? chapterResult.chapters[0]?.id ?? null;
        }
        if (current && chapterResult.chapters.some((c) => c.id === current)) return current;
        return chapterResult.chapters[0]?.id ?? null;
      });
      if (requested) {
        initialAppliedRef.current = true;
        // 已消费（含回退场景）：父级清掉暂存 ID，下次普通进入正文不再重复跳转。
        onInitialChapterAppliedRef.current?.();
      }
    } catch (e) {
      if (mountedRef.current && token === loadTokenRef.current) {
        setError(errorMessage(e));
      }
    } finally {
      if (mountedRef.current && token === loadTokenRef.current) setLoading(false);
    }
  }, [projectId]);

  // 项目切换：父级 selectProject 必须先 await flush，但这里仍做最后一道异步防线。
  // 在 flush 成功前保留旧项目的唯一草稿与界面状态；失败则保留原稿并提示，绝不先清空。
  useEffect(() => {
    if (projectRef.current === projectId) return;
    const token = projectChangeTokenRef.current + 1;
    projectChangeTokenRef.current = token;
    void (async () => {
      const ok = await flushRef.current();
      if (!mountedRef.current || token !== projectChangeTokenRef.current) return;
      if (!ok) {
        if (conflictRef.current) setConflictOpen(true);
        onNoticeRef.current("error", "项目切换已取消：正文尚未保存，已保留当前草稿");
        return;
      }
      projectRef.current = projectId;
      clearTimer();
      savePromiseRef.current = null;
      conflictRef.current = false;
      shaRef.current = null;
      setConflictOpen(false);
      setConfirmReloadOpen(false);
      setVolumes([]);
      setChapters([]);
      setSelectedId(null);
      setChapter(null);
      setDraft("");
      savedRef.current = "";
      setSaveState("idle");
      setRenaming(null);
      setDeleteTarget(null);
      setDeleteError(null);
      void loadTree();
    })();
  }, [projectId, clearTimer, loadTree]);

  useEffect(() => {
    void loadTree();
  }, [loadTree]);

  const persistOnce = useCallback(
    async (
      chapterId: string,
      targetProject: string,
      content: string,
      expectedSha: string | null,
    ): Promise<boolean> => {
      const startedAt = performance.now();
      // 只记章节短 ID 与状态；content 绝不上送。
      manuscriptTrace("MANUSCRIPT_SAVE_STARTED", {
        chapterId,
        dirty: true,
        archived: archivedRef.current,
      });
      if (mountedRef.current) setSaveState("saving");
      try {
        // 基线为空（旧章节未回填哈希）时省略第三个参数，保持旧的无条件保存行为；
        // 有基线时后端会在库内正文已被改写时返回 content_conflict 且不写库。
        const result = expectedSha
          ? await novelChapterSaveContent(chapterId, content, expectedSha)
          : await novelChapterSaveContent(chapterId, content);
        // 数据已落库：同一项目/同一章内即使组件已卸载，也要更新已保存基线，
        // 否则卸载后的 flush 循环会误判草稿仍脏并无限重复写库。
        if (projectRef.current === targetProject && selectedRef.current === chapterId) {
          savedRef.current = content;
          let nextSha = result.chapter.contentSha256 ?? null;
          if (!nextSha && mountedRef.current) {
            // 保存成功后后端必定返回新哈希；旧后端或异常路径缺失时重读一次摘要，
            // 避免下次保存拿旧哈希被误判为冲突；重读也失败则基线下沉为 null，
            // 下次保存退化为无条件写（不会因此伪造冲突）。
            try {
              const fresh = await novelChapterGet(chapterId);
              nextSha = fresh.chapter.contentSha256 ?? null;
            } catch {
              nextSha = null;
            }
          }
          if (projectRef.current === targetProject && selectedRef.current === chapterId) {
            shaRef.current = nextSha;
            conflictRef.current = false;
            if (mountedRef.current) {
              setConflictOpen(false);
              setChapters((prev) =>
                prev.map((c) =>
                  c.id === chapterId
                    ? {
                        ...c,
                        wordCount: result.chapter.wordCount,
                        updatedAt: result.chapter.updatedAt,
                      }
                    : c,
                ),
              );
              setSaveState(draftRef.current === content ? "saved" : "pending");
            }
          }
        }
        manuscriptTrace("MANUSCRIPT_SAVE_COMPLETED", {
          chapterId,
          durationMs: elapsedMs(startedAt),
          result: "ok",
        });
        return true;
      } catch (e) {
        const message = errorMessage(e);
        if (message.startsWith("content_conflict")) {
          // 其他窗口/Agent 已改写正文：不覆盖、不自动重试，保留本地草稿等待用户选择。
          conflictRef.current = true;
          manuscriptTrace("MANUSCRIPT_SAVE_CONFLICT", {
            chapterId,
            durationMs: elapsedMs(startedAt),
            result: "conflict",
          });
          if (mountedRef.current) {
            setSaveState("conflict");
            setConflictOpen(true);
          }
          onNotice(
            "error",
            "本章正文已在其他窗口或 Agent 中被修改；本地草稿已保留，请选择如何处理",
          );
          return false;
        }
        // 保存失败的原始 message 可能含路径：只进诊断中心（Rust 侧会过滤），
        // 终端 trace 只记 result=error。
        manuscriptTrace("MANUSCRIPT_SAVE_FAILED", {
          chapterId,
          durationMs: elapsedMs(startedAt),
          result: "error",
        });
        if (mountedRef.current) setSaveState("error");
        onNotice("error", `正文保存失败：${message}`);
        return false;
      }
    },
    [onNotice],
  );

  /**
   * 单章节串行落盘：同一时刻只允许一个请求；请求结束后若最新草稿仍未保存，
   * 自动再写一次最新版本。并发调用者共享同一轮在途请求，不会产生乱序写入。
   */
  const flush = useCallback(async (): Promise<boolean> => {
    clearTimer();
    const chapterId = selectedRef.current;
    if (!chapterId) return true;
    const targetProject = projectRef.current;
    const startedAt = performance.now();
    manuscriptTrace("MANUSCRIPT_FLUSH_STARTED", {
      chapterId,
      dirty: draftRef.current !== savedRef.current,
      inflight: savePromiseRef.current !== null,
      archived: archivedRef.current,
    });
    /** 所有出口都留一条完成记录：STARTED 没有配对就是「卡在某个 await」的直接证据。 */
    const done = (ok: boolean, result: string): boolean => {
      manuscriptTrace("MANUSCRIPT_FLUSH_COMPLETED", {
        chapterId,
        dirty: draftRef.current !== savedRef.current,
        inflight: savePromiseRef.current !== null,
        archived: archivedRef.current,
        durationMs: elapsedMs(startedAt),
        result,
      });
      return ok;
    };
    /** 归档只读：脏稿无法写库，必须明确拒绝（不能静默丢弃）。 */
    const archivedBlocked = (): boolean => {
      if (mountedRef.current) setSaveState("error");
      onNotice("error", "项目已归档，未保存的正文无法写入；请先恢复为进行中");
      return done(false, "archived");
    };
    if (archivedRef.current) {
      if (draftRef.current === savedRef.current) {
        manuscriptTrace("MANUSCRIPT_FLUSH_SKIPPED_CLEAN", { chapterId, archived: true });
        return done(true, "clean");
      }
      return archivedBlocked();
    }
    // 冲突态绝不强行覆盖：保持本地草稿，等待用户选择载入最新或强制保存。
    if (conflictRef.current) {
      if (mountedRef.current) setSaveState("conflict");
      return done(false, "conflict");
    }
    while (true) {
      if (selectedRef.current !== chapterId || projectRef.current !== targetProject) {
        // 已离开该章节/项目，旧请求不再影响新界面。
        return done(true, "left");
      }
      if (archivedRef.current) {
        return archivedBlocked();
      }
      if (conflictRef.current) {
        if (mountedRef.current) setSaveState("conflict");
        return done(false, "conflict");
      }
      if (draftRef.current === savedRef.current) {
        if (mountedRef.current) {
          setSaveState((s) => (s === "pending" || s === "saving" ? "saved" : s));
        }
        manuscriptTrace("MANUSCRIPT_FLUSH_SKIPPED_CLEAN", { chapterId });
        return done(true, "clean");
      }
      if (savePromiseRef.current) {
        // 复用同一笔在途保存：并发 flush 不产生第二次写入。
        manuscriptTrace("MANUSCRIPT_FLUSH_WAIT_EXISTING_SAVE", {
          chapterId,
          dirty: true,
          inflight: true,
        });
        if (!(await savePromiseRef.current)) return done(false, "inflight-failed");
        continue;
      }
      const content = draftRef.current;
      const promise = persistOnce(chapterId, targetProject, content, shaRef.current);
      savePromiseRef.current = promise;
      const ok = await promise;
      if (savePromiseRef.current === promise) savePromiseRef.current = null;
      if (!ok) return done(false, "save-failed");
      // 继续循环：若用户在保存期间又输入，自动提交最新草稿。
    }
  }, [clearTimer, onNotice, persistOnce]);

  flushRef.current = flush;

  // 向父级注册离开前保存协议；父级切模块/切项目必须 await 它。
  useEffect(() => {
    if (!registerFlush) return;
    registerFlush(() => flushRef.current());
    return () => registerFlush(null);
  }, [registerFlush]);

  // 卸载兜底：不复用旧闭包、不再直接发裸 IPC；与在途请求串行并补交最新草稿。
  // 注意：窗口被强杀时无法等待完成，见验收报告的未验证项。
  useEffect(() => {
    return () => {
      void flushRef.current();
    };
  }, []);

  // 防抖自动保存：正文变化立即标记 pending；900ms 后走同一个串行 flush。
  useEffect(() => {
    draftRef.current = draft;
    if (!selectedId || chapterLoading) return;
    // 冲突态下禁用自动保存：避免每次输入都失败刷屏，等待用户明确处理。
    if (conflictRef.current) return;
    if (archived) {
      if (draft !== savedRef.current) setSaveState("error");
      return;
    }
    if (draft === savedRef.current) {
      if (timerRef.current === null) setSaveState((s) => (s === "error" ? s : "idle"));
      return;
    }
    setSaveState((s) => (s === "saving" ? s : "pending"));
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void flushRef.current();
    }, AUTOSAVE_MS);
    return clearTimer;
  }, [draft, selectedId, chapterLoading, archived, clearTimer]);

  // 进入冲突态时停掉可能已排队的自动保存，不再重试写库。
  useEffect(() => {
    if (saveState === "conflict") clearTimer();
  }, [saveState, clearTimer]);

  // 读取选中章节正文：只接受最新一次请求的结果。
  useEffect(() => {
    if (!selectedId) {
      setChapter(null);
      setDraft("");
      savedRef.current = "";
      shaRef.current = null;
      conflictRef.current = false;
      setConflictOpen(false);
      setConfirmReloadOpen(false);
      setChapterLoading(false);
      return;
    }
    const token = chapterTokenRef.current + 1;
    chapterTokenRef.current = token;
    setChapterLoading(true);
    setSaveState("idle");
    conflictRef.current = false;
    setConflictOpen(false);
    setConfirmReloadOpen(false);
    novelChapterGet(selectedId)
      .then((result) => {
        if (!mountedRef.current || token !== chapterTokenRef.current) return;
        setChapter(result.chapter);
        setDraft(result.chapter.content);
        savedRef.current = result.chapter.content;
        // 读取时的正文哈希就是本次编辑会话的保存基线。
        shaRef.current = result.chapter.contentSha256 ?? null;
      })
      .catch((e) => {
        if (!mountedRef.current || token !== chapterTokenRef.current) return;
        setChapter(null);
        setDraft("");
        shaRef.current = null;
        setSaveState("error");
        onNoticeRef.current("error", `读取章节失败：${errorMessage(e)}`);
      })
      .finally(() => {
        if (mountedRef.current && token === chapterTokenRef.current) setChapterLoading(false);
      });
    return () => {
      chapterTokenRef.current += 1;
    };
  }, [selectedId]);

  // 归档时立即关闭所有可写交互；已输入的正文草稿保留在 textarea，恢复后可重试保存。
  useEffect(() => {
    if (!archived) return;
    setRenaming(null);
    setDeleteTarget(null);
    setDeleteError(null);
    setNewVolumeTitle("");
    setRenameDraft("");
    skipRenameBlurRef.current = true;
  }, [archived]);

  const selectChapter = useCallback(
    async (id: string) => {
      if (id === selectedRef.current) return;
      // 冲突未处理时不切章：切走会用新章节内容覆盖本地未保存草稿，且保存必然失败。
      if (conflictRef.current) {
        setConflictOpen(true);
        return;
      }
      // 保存失败时停留在当前章，避免用下一章覆盖未落盘的草稿。
      if (!(await flushRef.current())) return;
      setSelectedId(id);
    },
    [],
  );

  /** 冲突处理：强制保存本地版本（不带 expectedSha256），成功后以返回哈希作为新基线。 */
  const forceSaveConflict = useCallback(async () => {
    const chapterId = selectedRef.current;
    if (!chapterId) return;
    const targetProject = projectRef.current;
    setConflictBusy(true);
    try {
      const ok = await persistOnce(chapterId, targetProject, draftRef.current, null);
      if (!ok) {
        // 其他窗口恰好在强写前又改了一次：继续停留在冲突态，提示仍在。
        if (conflictRef.current && mountedRef.current) setConflictOpen(true);
        return;
      }
      onNotice("ok", "已保存本地版本，后续保存以本次写入为基线");
      // 强写等待期间用户继续输入：立即补交一次，避免残留草稿等不到防抖计时器。
      if (draftRef.current !== savedRef.current) void flushRef.current();
    } finally {
      if (mountedRef.current) setConflictBusy(false);
    }
  }, [persistOnce, onNotice]);

  /**
   * 冲突处理：载入最新正文。会丢弃本地未保存修改，因此必须走确认框；
   * 载入后把最新哈希作为新基线，并退出冲突态。
   */
  const loadLatestConflict = useCallback(async () => {
    const chapterId = selectedRef.current;
    if (!chapterId) return;
    const targetProject = projectRef.current;
    setConflictBusy(true);
    try {
      const result = await novelChapterGet(chapterId);
      if (
        !mountedRef.current ||
        selectedRef.current !== chapterId ||
        projectRef.current !== targetProject
      ) {
        return;
      }
      chapterTokenRef.current += 1;
      setChapter(result.chapter);
      setDraft(result.chapter.content);
      draftRef.current = result.chapter.content;
      savedRef.current = result.chapter.content;
      shaRef.current = result.chapter.contentSha256 ?? null;
      conflictRef.current = false;
      setSaveState("idle");
      setConfirmReloadOpen(false);
      setConflictOpen(false);
      onNotice("ok", "已载入最新正文，本地未保存修改已丢弃");
    } catch (e) {
      onNotice("error", `载入最新正文失败：${errorMessage(e)}`);
    } finally {
      if (mountedRef.current) setConflictBusy(false);
    }
  }, [onNotice]);

  const sortedVolumes = useMemo(() => [...volumes].sort(byOrder), [volumes]);
  const unfiledChapters = useMemo(
    () => chapters.filter((c) => !c.volumeId).sort(byOrder),
    [chapters],
  );
  const chaptersOf = useCallback(
    (volumeId: string) => chapters.filter((c) => c.volumeId === volumeId).sort(byOrder),
    [chapters],
  );
  /**
   * 全书阅读顺序（卷顺序 → 卷内章顺序 → 未分卷），只用于「上一章 / 下一章」导航与
   * 章节序号；不改变数据排序，也不参与保存决策。找不到所属卷的孤立章节不进入导航，
   * 与左侧可见树保持同一口径。
   */
  const orderedChapters = useMemo(() => {
    const rows: NovelChapterSummary[] = [];
    for (const volume of sortedVolumes) rows.push(...chaptersOf(volume.id));
    rows.push(...unfiledChapters);
    return rows;
  }, [sortedVolumes, chaptersOf, unfiledChapters]);
  const orderedIndex = useMemo(
    () => orderedChapters.findIndex((c) => c.id === selectedId),
    [orderedChapters, selectedId],
  );
  const prevChapter = orderedIndex > 0 ? orderedChapters[orderedIndex - 1] : null;
  const nextChapter =
    orderedIndex >= 0 && orderedIndex < orderedChapters.length - 1
      ? orderedChapters[orderedIndex + 1]
      : null;
  const totalWords = useMemo(
    () => chapters.reduce((sum, c) => sum + c.wordCount, 0),
    [chapters],
  );
  const visibleChapters = chapters.filter((c) => c.volumeId === null || volumes.some((v) => v.id === c.volumeId));
  const currentWordCount = chapterLoading ? (chapter?.wordCount ?? 0) : countWords(draft);

  // 章节位置（卷 / 第 N 章）：页头只表达所在位置，章名只在正文大标题出现一次。
  const chapterPath = useMemo(() => {
    if (!selectedId) return null;
    const item = chapters.find((c) => c.id === selectedId);
    if (!item) return null;
    const volumeTitle = item.volumeId
      ? (volumes.find((v) => v.id === item.volumeId)?.title ?? "")
      : "未分卷";
    const bucket = item.volumeId ? chaptersOf(item.volumeId) : unfiledChapters;
    const index = bucket.findIndex((c) => c.id === item.id);
    return { volumeTitle, ordinal: index >= 0 ? index + 1 : null };
  }, [selectedId, chapters, volumes, chaptersOf, unfiledChapters]);

  // 章节显示名：与章节选择器同一口径（卷名 / 章名），未分卷显式标注。
  const inspectorChapterLabel = useMemo(() => {
    if (!selectedId) return "";
    const item = chapters.find((c) => c.id === selectedId);
    if (!item) return refChapterLabel({ volumeTitle: "", chapterTitle: chapter?.title ?? "" });
    const volumeTitle = item.volumeId
      ? (volumes.find((v) => v.id === item.volumeId)?.title ?? "")
      : "";
    return refChapterLabel({ volumeTitle, chapterTitle: item.title });
  }, [selectedId, chapters, volumes, chapter]);

  // 保存状态只保留一个紧凑胶囊（页头），不再同时渲染第二份「保存状态文字」；
  // 胶囊文案由真实保存状态 / 归档 / 读取中派生，不展示未接入的目标或进度环。

  const savedAt = formatSavedAt(chapter?.updatedAt);
  // 仅在草稿已落库（已保存 / 干净空闲）时展示保存时间；待保存 / 保存中 / 失败时
  // 不把陈旧的 updatedAt 当成「刚刚自动保存」。
  const showSavedAt =
    Boolean(savedAt) && !archived && (saveState === "saved" || saveState === "idle");

  // 切章/切项目后先清零，等资料面板重新上报，避免把上一章的人数带到新章节。
  // 同时收起上一章的「开始写这一章」引导：新章节若为空需要重新给一次入口。
  useEffect(() => {
    setChapterCounts(EMPTY_CHAPTER_REF_COUNTS);
    setEditorEngaged(false);
  }, [selectedId, projectId]);

  const runBusy = useCallback(async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }, []);

  const addVolume = useCallback(async () => {
    if (archived) {
      onNotice("info", "项目已归档，只读");
      return;
    }
    const title = trimTitle(newVolumeTitle);
    if (!title) {
      onNotice("error", "卷标题不能为空");
      return;
    }
    await runBusy(async () => {
      try {
        const result = await novelVolumeSave({ projectId, title });
        setVolumes((prev) => [...prev, result.volume]);
        setNewVolumeTitle("");
        onNotice("ok", `已新建卷「${result.volume.title}」`);
      } catch (e) {
        onNotice("error", `新建卷失败：${errorMessage(e)}`);
      }
    });
  }, [newVolumeTitle, projectId, runBusy, onNotice, archived]);

  /**
   * 全书空白时的主操作：直接建第一卷，避免用户先去左侧输入卷名再回来。
   * 与左侧「新建卷」走同一条写库路径，只自动给一个可改的默认标题。
   */
  const addFirstVolume = useCallback(async () => {
    if (archived) {
      onNotice("info", "项目已归档，只读");
      return;
    }
    await runBusy(async () => {
      try {
        const result = await novelVolumeSave({
          projectId,
          title: `第 ${sortedVolumes.length + 1} 卷`,
        });
        setVolumes((prev) => [...prev, result.volume]);
        onNotice("ok", `已新建卷「${result.volume.title}」，可在左侧改名`);
      } catch (e) {
        onNotice("error", `新建卷失败：${errorMessage(e)}`);
      }
    });
  }, [projectId, runBusy, onNotice, archived, sortedVolumes.length]);

  /** 空白章节的「开始写这一章」：切到编辑器并聚焦第一行，不预填任何文本。 */
  const startWriting = useCallback(() => {
    setEditorEngaged(true);
  }, []);

  useEffect(() => {
    if (editorEngaged) textareaRef.current?.focus();
  }, [editorEngaged]);

  const addChapter = useCallback(
    async (volumeId: string | null) => {
      if (archived) {
        onNotice("info", "项目已归档，只读");
        return;
      }
      // 新建前先把当前章草稿落盘；失败则中止，避免切走后丢正文。
      if (conflictRef.current) {
        setConflictOpen(true);
        return;
      }
      if (!(await flushRef.current())) return;
      await runBusy(async () => {
        try {
          const result = await novelChapterSave({
            projectId,
            volumeId,
            title: "新章节",
            sortOrder: null,
          });
          setChapters((prev) => [...prev, result.chapter]);
          setSelectedId(result.chapter.id);
          setRenaming(result.chapter.id);
          setRenameDraft(result.chapter.title);
          onNotice("ok", "已新建章节；可直接改标题后开始写作");
        } catch (e) {
          onNotice("error", `新建章节失败：${errorMessage(e)}`);
        }
      });
    },
    [projectId, runBusy, onNotice, archived],
  );

  const startRename = useCallback(
    (id: string, title: string) => {
      if (archived) {
        onNotice("info", "项目已归档，只读");
        return;
      }
      skipRenameBlurRef.current = false;
      setRenaming(id);
      setRenameDraft(title);
      setDeleteTarget(null);
    },
    [archived, onNotice],
  );

  const submitRename = useCallback(async () => {
    if (skipRenameBlurRef.current) {
      skipRenameBlurRef.current = false;
      return;
    }
    if (!renaming) return;
    if (archivedRef.current) {
      setRenaming(null);
      return;
    }
    const title = trimTitle(renameDraft);
    if (!title) {
      onNotice("error", "标题不能为空");
      return;
    }
    const targetId = renaming;
    const volume = volumes.find((v) => v.id === targetId);
    const chapterItem = chapters.find((c) => c.id === targetId);
    await runBusy(async () => {
      try {
        if (volume) {
          const result = await novelVolumeSave({
            id: volume.id,
            projectId,
            title,
            sortOrder: volume.sortOrder,
          });
          setVolumes((prev) => prev.map((v) => (v.id === volume.id ? result.volume : v)));
        } else if (chapterItem) {
          const result = await novelChapterSave({
            id: chapterItem.id,
            projectId,
            volumeId: chapterItem.volumeId,
            title,
            sortOrder: chapterItem.sortOrder,
          });
          setChapters((prev) =>
            prev.map((c) => (c.id === chapterItem.id ? { ...c, title: result.chapter.title } : c)),
          );
          setChapter((prev) => (prev && prev.id === chapterItem.id ? { ...prev, title } : prev));
        } else {
          throw new Error("目标已不存在，请刷新后重试");
        }
        setRenaming(null);
        onNotice("ok", "标题已保存");
      } catch (e) {
        onNotice("error", `重命名失败：${errorMessage(e)}`);
      }
    });
  }, [renaming, renameDraft, volumes, chapters, projectId, runBusy, onNotice]);

  const reorderVolumes = useCallback(
    async (volumeId: string, delta: number) => {
      if (archived) return;
      const list = [...sortedVolumes];
      const index = list.findIndex((v) => v.id === volumeId);
      const target = index + delta;
      if (index < 0 || target < 0 || target >= list.length) return;
      const [moved] = list.splice(index, 1);
      list.splice(target, 0, moved);
      await runBusy(async () => {
        try {
          const updated: NovelVolume[] = [];
          for (let i = 0; i < list.length; i += 1) {
            const item = list[i];
            if (item.sortOrder === i) {
              updated.push(item);
            } else {
              const result = await novelVolumeSave({
                id: item.id,
                projectId,
                title: item.title,
                sortOrder: i,
              });
              updated.push(result.volume);
            }
          }
          if (mountedRef.current) setVolumes(updated);
        } catch (e) {
          onNotice("error", `调整卷顺序失败：${errorMessage(e)}`);
          await loadTree();
        }
      });
    },
    [sortedVolumes, projectId, runBusy, onNotice, loadTree, archived],
  );

  const reorderChapters = useCallback(
    async (chapterId: string, delta: number) => {
      if (archived) return;
      const item = chapters.find((c) => c.id === chapterId);
      if (!item) return;
      // 只调整同一卷（或未分卷桶）内顺序，跨卷移动不在 B1 范围。
      const bucket = item.volumeId === null ? unfiledChapters : chaptersOf(item.volumeId);
      const index = bucket.findIndex((c) => c.id === chapterId);
      const target = index + delta;
      if (index < 0 || target < 0 || target >= bucket.length) return;
      const rows = [...bucket];
      const [moved] = rows.splice(index, 1);
      rows.splice(target, 0, moved);
      await runBusy(async () => {
        try {
          const updated: NovelChapterSummary[] = [];
          for (let i = 0; i < rows.length; i += 1) {
            const row = rows[i];
            if (row.sortOrder === i) {
              updated.push(row);
            } else {
              const result = await novelChapterSave({
                id: row.id,
                projectId,
                volumeId: row.volumeId,
                title: row.title,
                sortOrder: i,
              });
              updated.push({ ...row, sortOrder: result.chapter.sortOrder });
            }
          }
          if (mountedRef.current) {
            setChapters((prev) => {
              const byId = new Map(updated.map((row) => [row.id, row]));
              return prev.map((row) => byId.get(row.id) ?? row);
            });
          }
        } catch (e) {
          onNotice("error", `调整章节顺序失败：${errorMessage(e)}`);
          await loadTree();
        }
      });
    },
    [chapters, chaptersOf, unfiledChapters, projectId, runBusy, onNotice, loadTree, archived],
  );

  const settleInFlight = useCallback(async () => {
    clearTimer();
    const pending = savePromiseRef.current;
    if (!pending) return;
    // 删除/丢弃也必须等已发出的正文请求彻底结束，不能让旧请求在删除后再写库。
    await pending;
    if (savePromiseRef.current === pending) savePromiseRef.current = null;
  }, [clearTimer]);

  const requestDeleteChapter = useCallback(
    (item: NovelChapterSummary) => {
      if (archived || busy || deleteBusyRef.current || chapterLoading) return;
      setDeleteError(null);
      setDeleteTarget({ kind: "chapter", chapter: item });
    },
    [archived, busy, chapterLoading],
  );

  const requestDeleteVolume = useCallback(
    (volume: NovelVolume) => {
      if (archived || busy || deleteBusyRef.current || chapterLoading) return;
      setDeleteError(null);
      setDeleteTarget({ kind: "volume", volume });
    },
    [archived, busy, chapterLoading],
  );

  const closeDeleteDialog = useCallback(() => {
    if (deleteBusyRef.current || busy) return;
    deleteImpactTokenRef.current += 1;
    setDeleteTarget(null);
    setDeleteError(null);
  }, [busy]);

  const confirmDelete = useCallback(
    async (discardDraft: boolean) => {
      // 内部兜底 early-return：不能只靠按钮 disabled。归档、在途删除、影响未就绪
      // （加载中 / 查询失败 / 旧快照已作废）一律不发任何写请求。
      if (
        !deleteTarget ||
        archivedRef.current ||
        deleteBusyRef.current ||
        busy ||
        deleteImpactState !== "ready"
      ) {
        return;
      }
      deleteBusyRef.current = true;
      setDeleteError(null);
      try {
        await runBusy(async () => {
          const target = deleteTarget;
          const currentSelected = selectedRef.current;
          const currentInTarget =
            target.kind === "chapter"
              ? currentSelected === target.chapter.id
              : chapters.some(
                  (c) => c.id === currentSelected && c.volumeId === target.volume.id,
                );

          if (currentInTarget) {
            if (!discardDraft) {
              // 保存后删除：flush 会先等待在途请求，再补交最新草稿。
              if (!(await flushRef.current())) {
                setDeleteError("正文保存失败，已取消删除；当前草稿仍保留，可重试。");
                return;
              }
            } else {
              // 明确丢弃：不再发起新保存，但必须先等待已经发出的请求结束。
              clearTimer();
              selectedRef.current = null;
              await settleInFlight();
            }
          }

          if (currentInTarget) selectedRef.current = null;
          try {
            if (target.kind === "chapter") {
              await novelChapterDelete(target.chapter.id);
            } else {
              await novelVolumeDelete(target.volume.id);
            }
          } catch (e) {
            if (currentInTarget) selectedRef.current = currentSelected;
            setDeleteError(`删除失败：${errorMessage(e)}`);
            onNotice("error", `删除失败：${errorMessage(e)}`);
            return;
          }

          clearTimer();
          if (target.kind === "chapter") {
            setChapters((prev) => prev.filter((c) => c.id !== target.chapter.id));
            if (currentInTarget) {
              chapterTokenRef.current += 1;
              setSelectedId(null);
              setChapter(null);
              setDraft("");
              savedRef.current = "";
              shaRef.current = null;
              conflictRef.current = false;
              setConflictOpen(false);
              setSaveState("idle");
            }
            onNotice("ok", `已删除章节「${target.chapter.title}」`);
          } else {
            const removed = chapters.filter((c) => c.volumeId === target.volume.id);
            setVolumes((prev) => prev.filter((v) => v.id !== target.volume.id));
            setChapters((prev) => prev.filter((c) => c.volumeId !== target.volume.id));
            if (currentInTarget) {
              chapterTokenRef.current += 1;
              setSelectedId(null);
              setChapter(null);
              setDraft("");
              savedRef.current = "";
              shaRef.current = null;
              conflictRef.current = false;
              setConflictOpen(false);
              setSaveState("idle");
            }
            onNotice("ok", `已删除卷「${target.volume.title}」及其 ${removed.length} 章`);
          }
          setDeleteTarget(null);
          setDeleteError(null);
        });
      } finally {
        deleteBusyRef.current = false;
      }
    },
    [
      deleteTarget,
      busy,
      deleteImpactState,
      runBusy,
      chapters,
      clearTimer,
      settleInFlight,
      onNotice,
    ],
  );

  const renderChapterRow = (item: NovelChapterSummary) => {
    const isSelected = selectedId === item.id;
    const isRenaming = renaming === item.id;
    const bucketSize = (item.volumeId === null ? unfiledChapters : chaptersOf(item.volumeId)).length;
    const bucketIndex = (item.volumeId === null ? unfiledChapters : chaptersOf(item.volumeId)).findIndex(
      (c) => c.id === item.id,
    );
    return (
      <div
        key={item.id}
        className={`manuscript-chapter ${isSelected ? "is-active" : ""}`}
      >
        {isRenaming ? (
          <input
            className="ws-input ws-flex manuscript-rename-input"
            value={renameDraft}
            autoFocus
            onChange={(e) => setRenameDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                void submitRename();
                skipRenameBlurRef.current = true;
              }
              if (e.key === "Escape") {
                skipRenameBlurRef.current = true;
                setRenaming(null);
              }
            }}
            onBlur={() => void submitRename()}
            aria-label="章节标题"
          />
        ) : (
          <>
            {/* 章序号与卷徽标一起构成「卷 / 章 / 未分卷章」三级可辨的树形层级。 */}
            <span className="manuscript-chapter-index" aria-hidden="true">
              {bucketIndex >= 0 ? bucketIndex + 1 : "·"}
            </span>
            <button
              type="button"
              className="manuscript-chapter-title"
              onClick={() => void selectChapter(item.id)}
              aria-current={isSelected ? "true" : undefined}
            >
              {item.title}
            </button>
          </>
        )}
        <span className="manuscript-count">{item.wordCount} 字</span>
        {!isRenaming && (
          <span className="manuscript-row-actions">
            <button
              type="button"
              className="ws-btn ws-btn-quiet"
              aria-label={`重命名章节「${item.title}」`}
              disabled={busy || archived}
              onClick={() => startRename(item.id, item.title)}
            >
              <Pencil size={11} />
            </button>
            <button
              type="button"
              className="ws-btn ws-btn-quiet"
              aria-label={`上移章节「${item.title}」`}
              disabled={busy || archived || bucketIndex <= 0}
              onClick={() => void reorderChapters(item.id, -1)}
            >
              <ChevronUp size={11} />
            </button>
            <button
              type="button"
              className="ws-btn ws-btn-quiet"
              aria-label={`下移章节「${item.title}」`}
              disabled={busy || archived || bucketIndex < 0 || bucketIndex >= bucketSize - 1}
              onClick={() => void reorderChapters(item.id, 1)}
            >
              <ChevronDown size={11} />
            </button>
            <button
              type="button"
              className="ws-btn ws-btn-quiet"
              aria-label={`删除章节「${item.title}」`}
              disabled={busy || archived || chapterLoading}
              onClick={() => requestDeleteChapter(item)}
            >
              <Trash2 size={11} />
            </button>
          </span>
        )}
      </div>
    );
  };

  const renderVolumeBlock = (volume: NovelVolume | null) => {
    const key = volume ? volume.id : "unfiled";
    const title = volume ? volume.title : "未分卷";
    const rows = volume ? chaptersOf(volume.id) : unfiledChapters;
    const words = rows.reduce((sum, c) => sum + c.wordCount, 0);
    const isRenaming = volume ? renaming === volume.id : false;
    const index = volume ? sortedVolumes.findIndex((v) => v.id === volume.id) : -1;
    return (
      <section className="manuscript-volume" key={key} aria-label={title}>
        <header className="manuscript-volume-head">
          <span
            className="manuscript-node-kind"
            data-kind={volume ? "volume" : "unfiled"}
            aria-hidden="true"
          >
            {volume ? "卷" : "章"}
          </span>
          {isRenaming && volume ? (
            <input
              className="ws-input ws-flex manuscript-rename-input"
              value={renameDraft}
              autoFocus
              onChange={(e) => setRenameDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  void submitRename();
                  skipRenameBlurRef.current = true;
                }
                if (e.key === "Escape") {
                  skipRenameBlurRef.current = true;
                  setRenaming(null);
                }
              }}
              onBlur={() => void submitRename()}
              aria-label="卷标题"
            />
          ) : (
            <button
              type="button"
              className="manuscript-volume-title"
              onClick={() => volume && startRename(volume.id, volume.title)}
              disabled={!volume || archived}
              data-tip={volume ? "点击重命名" : undefined}
            >
              {title}
            </button>
          )}
          <span className="manuscript-count">{words} 字</span>
          {volume && !isRenaming && (
            <span className="manuscript-row-actions">
              <button
                type="button"
                className="ws-btn ws-btn-quiet"
                aria-label={`上移卷「${volume.title}」`}
                disabled={busy || archived || index <= 0}
                onClick={() => void reorderVolumes(volume.id, -1)}
              >
                <ChevronUp size={11} />
              </button>
              <button
                type="button"
                className="ws-btn ws-btn-quiet"
                aria-label={`下移卷「${volume.title}」`}
                disabled={busy || archived || index < 0 || index >= sortedVolumes.length - 1}
                onClick={() => void reorderVolumes(volume.id, 1)}
              >
                <ChevronDown size={11} />
              </button>
              <button
                type="button"
                className="ws-btn ws-btn-quiet"
                aria-label={`删除卷「${volume.title}」及其章节`}
                disabled={busy || archived || chapterLoading}
                onClick={() => requestDeleteVolume(volume)}
              >
                <Trash2 size={11} />
              </button>
            </span>
          )}
        </header>
        {rows.length === 0 && <div className="manuscript-empty-row">本卷还没有章节</div>}
        {rows.map(renderChapterRow)}
        <div className="manuscript-add">
          <button
            type="button"
            className="ws-btn manuscript-add-btn"
            disabled={busy || archived}
            onClick={() => void addChapter(volume ? volume.id : null)}
          >
            <Plus size={11} /> 新建章节
          </button>
        </div>
      </section>
    );
  };

  const deleteInfo = useMemo(() => {
    if (!deleteTarget) return null;
    if (deleteTarget.kind === "chapter") {
      const row = chapters.find((c) => c.id === deleteTarget.chapter.id) ?? deleteTarget.chapter;
      const isCurrent = selectedRef.current === row.id;
      const dirty =
        isCurrent && (draft !== savedRef.current || savePromiseRef.current !== null);
      return { kind: "chapter" as const, title: row.title, dirty };
    }
    const volume = volumes.find((v) => v.id === deleteTarget.volume.id) ?? deleteTarget.volume;
    const rows = chapters.filter((c) => c.volumeId === volume.id);
    const current = rows.find((c) => c.id === selectedRef.current);
    const dirty =
      Boolean(current) && (draft !== savedRef.current || savePromiseRef.current !== null);
    return { kind: "volume" as const, title: volume.title, dirty };
  }, [deleteTarget, chapters, volumes, draft, selectedId, chapterLoading, saveState]);

  /**
   * 唯一的保存状态展示：文案 + 胶囊色调。页头不再渲染第二份重复文字，
   * 「保存失败」时另配一个重试按钮（唯一可执行入口）。
   */
  const savePill = (() => {
    const label = (() => {
      if (archived) {
        return draft !== savedRef.current ? "项目已归档，正文未保存" : "项目已归档，只读";
      }
      if (chapterLoading) return "读取正文…";
      if (saveState === "conflict") return "正文冲突";
      if (saveState === "saving") return "保存中…";
      if (saveState === "saved") return "已自动保存";
      if (saveState === "error") return "保存失败，可重试";
      if (saveState === "pending" || (selectedId && draft !== savedRef.current)) return "待保存";
      return "自动保存";
    })();
    const tone: "muted" | "saved" | "saving" | "pending" | "error" = archived
      ? draft !== savedRef.current
        ? "error"
        : "muted"
      : chapterLoading
        ? "pending"
        : saveState === "conflict"
          ? "error"
          : saveState === "error"
            ? "error"
          : saveState === "saving"
            ? "saving"
            : saveState === "saved"
              ? "saved"
              : saveState === "pending" || draft !== savedRef.current
                ? "pending"
                : "muted";
    return { label, tone };
  })();

  // 所有删除按钮（含「保存后删除」「丢弃草稿并删除」）统一禁用条件：
  // 归档只读 / 删除在途 / 正文读取中 / 影响加载中 / 影响查询失败。
  // 失败态不得把上一次成功快照当可删状态；confirmDelete 内部另有 early-return 兜底。
  const deleteBlocked =
    archived ||
    busy ||
    chapterLoading ||
    deleteImpactState === "loading" ||
    deleteImpactState === "error";

  return (
    <div className="manuscript-root novel-msx-root" data-reading-width={readingWidth}>
      <WorkspaceSplit
        id="novel-manuscript"
        sidebarLabel="卷与章节"
        defaultWidth={280}
        minWidth={240}
        maxWidth={360}
        sidebar={
          <div className="manuscript-tree">
            <div className="manuscript-tree-head">
              <span className="manuscript-eyebrow">正文</span>
              <strong>卷与章节</strong>
              <span className="ws-meta">
                全书 {totalWords} 字 · {chapters.length} 章
              </span>
            </div>
            <div className="manuscript-toolbar">
              <input
                className="ws-input manuscript-volume-input"
                placeholder="新建卷标题"
                aria-label="新建卷标题"
                value={newVolumeTitle}
                disabled={archived || busy}
                onChange={(e) => setNewVolumeTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void addVolume();
                }}
              />
              <button
                type="button"
                className="ws-btn ws-btn-primary manuscript-new-volume"
                disabled={archived || busy || !newVolumeTitle.trim()}
                onClick={() => void addVolume()}
              >
                <Plus size={11} /> 新建卷
              </button>
            </div>
            {error && (
              <div className="ws-notice" data-tone="error" role="alert">
                <AlertCircle size={13} />
                <span>读取章节树失败：{error}</span>
                <button type="button" className="ws-btn" onClick={() => void loadTree()}>
                  重试
                </button>
              </div>
            )}
            <div className="manuscript-tree-scroll">
              {loading ? (
                <div className="ws-state" data-tone="muted">
                  <Loader2 size={12} className="ws-spin" /> 正在读取卷与章节…
                </div>
              ) : (
                <>
                  {sortedVolumes.map((volume) => renderVolumeBlock(volume))}
                  {renderVolumeBlock(null)}
                  {sortedVolumes.length === 0 && visibleChapters.length === 0 && (
                    <div className="manuscript-empty-tree">
                      还没有内容。先新建一卷，或直接在「未分卷」下写第一章。
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        }
      >
        {/* 右侧：中央正文 + 本章资料检查器（同层 flex，不再嵌套 WorkspaceSplit）。
            容器查询放在外层 frame：CSS 容器不能查询自身，把 container-type 写在本层
            会导致 flex-direction 永远停在 row（1280 下正文被压到 76px）。 */}
        <div className="manuscript-workbench-frame" ref={workbenchFrameRef}>
        <div className="manuscript-workbench">
        <section className="manuscript-editor" aria-label="正文编辑器">
          {!selectedId && !chapterLoading && (
            <EmptyState
              size="fill"
              icon={<BookOpen size={22} />}
              title="还没有选中的章节"
              hint={
                archived
                  ? "正文按章保存到本地数据库，不写入外部文件。项目已归档：恢复为进行中后才能新建或编辑章节。"
                  : "正文按章保存到本地数据库，不写入外部文件。可以在左侧新建一卷再在卷下新建章节，或直接在「未分卷」下写第一章。"
              }
              action={
                sortedVolumes.length === 0 && chapters.length === 0 ? (
                  <button
                    type="button"
                    className="ws-btn ws-btn-primary"
                    disabled={archived || busy}
                    onClick={() => void addFirstVolume()}
                  >
                    <Plus size={12} /> 新建第一卷
                  </button>
                ) : (
                  <button
                    type="button"
                    className="ws-btn ws-btn-primary"
                    disabled={archived || busy}
                    onClick={() => void addChapter(sortedVolumes[0]?.id ?? null)}
                  >
                    <Plus size={12} /> 新建第一章
                  </button>
                )
              }
              secondaryAction={
                sortedVolumes.length === 0 && chapters.length === 0 ? (
                  <button
                    type="button"
                    className="ws-btn"
                    disabled={archived || busy}
                    onClick={() => void addChapter(null)}
                  >
                    新建第一章
                  </button>
                ) : undefined
              }
              testId="manuscript-no-selection"
            />
          )}
          {selectedId && chapterLoading && (
            <div className="ws-state" data-tone="muted">
              <Loader2 size={12} className="ws-spin" /> 正在读取正文…
            </div>
          )}
          {selectedId && !chapterLoading && (
            <>
              <header className="manuscript-editor-head">
                <nav className="novel-msx-breadcrumb" aria-label="章节位置">
                  {chapterPath ? (
                    <>
                      <span className="novel-msx-breadcrumb-path">{chapterPath.volumeTitle}</span>
                      {chapterPath.ordinal !== null && (
                        <>
                          <span className="novel-msx-breadcrumb-sep" aria-hidden="true">
                            /
                          </span>
                          <span className="novel-msx-breadcrumb-path">
                            第 {chapterPath.ordinal} 章
                          </span>
                        </>
                      )}
                    </>
                  ) : (
                    <span className="novel-msx-breadcrumb-path">章节已删除</span>
                  )}
                </nav>
                <div className="novel-msx-head-right">
                  <span className="novel-msx-pill" data-tone={savePill.tone}>
                    {saveState === "saved" && <CheckCircle2 size={12} />}
                    {savePill.tone === "error" && <AlertCircle size={12} />}
                    {(saveState === "pending" || saveState === "saving") && (
                      <span className="manuscript-save-dot" aria-hidden="true" />
                    )}
                    {savePill.label}
                  </span>
                  {saveState === "conflict" && !conflictOpen && !archived && (
                    <button
                      type="button"
                      className="ws-btn"
                      onClick={() => setConflictOpen(true)}
                    >
                      处理冲突
                    </button>
                  )}
                  {saveState === "error" && !archived && !conflictRef.current && (
                    <button
                      type="button"
                      className="ws-btn"
                      onClick={() => void flushRef.current()}
                    >
                      重试保存
                    </button>
                  )}
                  {/* 上下章切换：按真实卷/章顺序导航，切换前仍走原有落盘守卫。 */}
                  <div className="novel-msx-chapter-nav" role="group" aria-label="章节切换">
                    <button
                      type="button"
                      className="novel-msx-chapter-btn"
                      aria-label="上一章"
                      data-tip={prevChapter ? `上一章：${prevChapter.title}` : "已经是第一章"}
                      disabled={!prevChapter}
                      onClick={() => prevChapter && void selectChapter(prevChapter.id)}
                    >
                      <ChevronLeft size={12} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="novel-msx-chapter-btn"
                      aria-label="下一章"
                      data-tip={nextChapter ? `下一章：${nextChapter.title}` : "已经是最后一章"}
                      disabled={!nextChapter}
                      onClick={() => nextChapter && void selectChapter(nextChapter.id)}
                    >
                      <ChevronRight size={12} aria-hidden="true" />
                    </button>
                  </div>
                  <button
                    type="button"
                    className="ws-btn manuscript-inspector-toggle"
                    aria-expanded={inspectorOpen}
                    aria-controls="manuscript-chapter-context"
                    data-tip={inspectorOpen ? "收起本章资料" : "展开本章资料"}
                    onClick={() => {
                      inspectorUserToggledRef.current = true;
                      setInspectorOpen((value) => !value);
                    }}
                  >
                    {inspectorOpen ? <PanelRightClose size={12} /> : <PanelRightOpen size={12} />}
                    本章资料
                  </button>
                </div>
              </header>
              <div className="manuscript-editor-heading">
                <h2 className="manuscript-editor-title">
                  {chapter?.title ?? "（章节已删除）"}
                </h2>
                <div className="manuscript-editor-stats">
                  <span>本章 {currentWordCount} 字</span>
                  <span aria-hidden="true">·</span>
                  <span>全书 {totalWords} 字</span>
                </div>
              </div>
              {archived && (
                <div className="ws-notice" data-tone="info">
                  项目已归档：正文可查看，恢复为进行中后才能继续编辑。
                </div>
              )}
              {conflictOpen && !archived && (
                <div className="ws-notice" data-tone="error" role="alert">
                  <AlertCircle size={13} />
                  <span>
                    正文冲突：本章正文已在其他窗口或 Agent 中被修改。本地草稿已保留，
                    请选择如何处理。
                  </span>
                  <div className="ws-resource-toolbar">
                    <button
                      type="button"
                      className="ws-btn"
                      disabled={conflictBusy}
                      onClick={() => setConfirmReloadOpen(true)}
                    >
                      载入最新正文
                    </button>
                    <button
                      type="button"
                      className="ws-btn ws-btn-primary"
                      disabled={conflictBusy}
                      onClick={() => void forceSaveConflict()}
                    >
                      保存我的版本
                    </button>
                    <button
                      type="button"
                      className="ws-btn ws-btn-quiet"
                      disabled={conflictBusy}
                      onClick={() => setConflictOpen(false)}
                    >
                      稍后处理
                    </button>
                  </div>
                </div>
              )}
              {draft.length === 0 && !archived && !editorEngaged ? (
                <EmptyState
                  size="fill"
                  icon={<Pencil size={22} />}
                  title="这一章还没有正文"
                  hint="从第一句话开始；停止输入约 1 秒后自动保存到本地数据库，也可以随时手动切换章节。"
                  action={
                    <button
                      type="button"
                      className="ws-btn ws-btn-primary"
                      onClick={startWriting}
                    >
                      开始写这一章
                    </button>
                  }
                  testId="manuscript-blank-chapter"
                />
              ) : (
                <textarea
                  ref={textareaRef}
                  className="manuscript-textarea"
                  value={draft}
                  readOnly={archived}
                  spellCheck={false}
                  placeholder="在这里写正文…（纯文本，自动保存）"
                  aria-label={`${chapter?.title ?? "章节"}正文`}
                  onChange={(e) => setDraft(e.target.value)}
                  onBlur={() => {
                    if (!archived) void flushRef.current();
                  }}
                />
              )}
              <div className="novel-msx-footer">
                <div className="novel-msx-footer-group">
                  {showSavedAt && (
                    <span className="novel-msx-footer-item">
                      <CheckCircle2 size={12} /> 自动保存于 {savedAt}
                    </span>
                  )}
                  <span className="manuscript-editor-facts">
                    <span
                      className="manuscript-fact"
                      data-tip={`本章 ${chapterCounts.characters} 位人物（实际出场 ${chapterCounts.onStage}，仅提及 ${chapterCounts.mentioned}）`}
                    >
                      人物 {chapterCounts.characters}
                    </span>
                    <span className="manuscript-fact" data-tip={`本章 ${chapterCounts.locations} 处地点`}>
                      地点 {chapterCounts.locations}
                    </span>
                  </span>
                </div>
                <div className="novel-msx-footer-group">
                  <div className="novel-msx-width-switch" role="group" aria-label="正文阅读宽度">
                    {(
                      [
                        { id: "comfort" as const, label: "舒适" },
                        { id: "wide" as const, label: "宽屏" },
                      ]
                    ).map((option) => (
                      <button
                        key={option.id}
                        type="button"
                        className="novel-msx-width-btn"
                        aria-pressed={readingWidth === option.id}
                        data-tip={
                          option.id === "comfort"
                            ? "约 46 汉字/行，适合沉浸阅读"
                            : "约 58 汉字/行，宽窗口下一次看更多"
                        }
                        onClick={() => setReadingWidth(option.id)}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                  <span
                    className="novel-msx-footer-item novel-msx-hint"
                    data-tip={EDITOR_HINT}
                  >
                    <Info size={12} aria-hidden="true" />
                    <span className="sr-only">{EDITOR_HINT}</span>
                  </span>
                </div>
              </div>
            </>
          )}
        </section>

        {/*
          本章资料检查器：选中章节后才挂载；折叠用 hidden 而不是卸载，
          这样头部计数与面板状态保持一致，重新展开也不会重复读库。
        */}
        {selectedId && (
          <aside
            id="manuscript-chapter-context"
            className="manuscript-inspector"
            aria-label="本章资料"
            hidden={!inspectorOpen}
          >
            {/* 窄容器下检查器是覆盖式抽屉：必须自带关闭入口，否则头部切换按钮被盖住。 */}
            {narrowLayout && (
              <div className="manuscript-inspector-drawer-head">
                <span className="novel-eyebrow">本章资料</span>
                <button
                  type="button"
                  className="ws-btn ws-btn-quiet"
                  aria-label="收起本章资料"
                  onClick={() => {
                    inspectorUserToggledRef.current = true;
                    setInspectorOpen(false);
                  }}
                >
                  <PanelRightClose size={12} /> 收起
                </button>
              </div>
            )}
            <ChapterContextPanel
              projectId={projectId}
              chapterId={selectedId}
              chapterLabel={inspectorChapterLabel}
              archived={archived}
              onNotice={onNotice}
              onCountsChange={setChapterCounts}
            />
          </aside>
        )}
        </div>
        </div>
      </WorkspaceSplit>

      {deleteTarget && deleteInfo && (
        <ManuscriptDeleteDialog
          info={deleteInfo}
          impact={deleteImpact}
          impactState={deleteImpactState}
          error={deleteError}
          busy={busy}
          blocked={deleteBlocked}
          onClose={closeDeleteDialog}
          onConfirm={(discardDraft) => void confirmDelete(discardDraft)}
          onReloadImpact={() => void loadDeleteImpact()}
        />
      )}

      <ConfirmDialog
        open={confirmReloadOpen}
        title="载入最新正文？"
        detail="当前编辑器里未保存的本地修改会被丢弃，替换为数据库中保存的最新正文。"
        confirmLabel="丢弃并载入最新正文"
        cancelLabel="取消"
        danger
        busy={conflictBusy}
        onConfirm={() => void loadLatestConflict()}
        onCancel={() => setConfirmReloadOpen(false)}
      />
    </div>
  );
}
