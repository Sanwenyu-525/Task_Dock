import { useEffect, useId, useRef, useState } from "react";
import { CheckCircle2, Target } from "lucide-react";
import { Dialog } from "../../../components/ui";
import { novelChapterGet, type NovelChapterSummary } from "../../../lib/bridge";
import { useProjectOperationRefresh } from "../../../hooks/useProjectOperationRefresh";
import { novelChapterGoalSave } from "./chapterGoalIpc";
import { errorText } from "./shared";
import "./chapterWordGoal.css";
import type { ChapterGoalReadWindow } from "./chapterGoalReadWindow";

interface Props {
  chapter: NovelChapterSummary;
  wordCount: number;
  archived: boolean;
  disabled?: boolean;
  onChanged: (chapter: NovelChapterSummary) => void;
  readWindow?: ChapterGoalReadWindow | null;
  /** `inline` 为独立摘要行；`footer` 把进度并入页脚「本章 N/M 字」字数位，只保留一个可点触发按钮。 */
  variant?: "inline" | "footer";
  /** 页脚形态的保存/清除成功反馈走全局通知，避免状态文案撑宽页脚导致折行；未提供时退回行内消息。 */
  onNotice?: (kind: "ok" | "error" | "info", text: string) => void;
}

const GOAL_KINDS = ["novel.chapter_goal"];

/** 目标只拥有自己的表单与请求代次；正文草稿、哈希和光标由正文工作台持有。 */
export function ChapterWordGoal({ chapter, wordCount, archived, disabled = false, onChanged, readWindow, variant = "inline", onNotice }: Props) {
  const [editing, setEditing] = useState(false);
  const [input, setInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const baseline = useRef(0);
  const generation = useRef(0);
  const refreshSequence = useRef(0);
  const lock = useRef(false);
  const latestChapter = useRef(chapter);
  latestChapter.current = chapter;
  const scope = useRef({ projectId: chapter.projectId, chapterId: chapter.id, archived });
  scope.current = { projectId: chapter.projectId, chapterId: chapter.id, archived };
  const formId = useId();
  const target = chapter.targetWords && chapter.targetWords > 0 ? chapter.targetWords : null;
  const revision = chapter.goalRevision ?? 0;
  const reached = target !== null && wordCount >= target;
  const progress = target ? Math.min(1, Math.max(0, wordCount / target)) : 0;

  useEffect(() => {
    ++generation.current;
    lock.current = false;
    setEditing(false); setPending(false); setError(null); setMessage("");
    return () => { ++generation.current; };
  }, [chapter.projectId, chapter.id, archived]);

  useEffect(() => {
    if (editing && revision !== baseline.current) {
      setError("本章目标已在其他窗口修改，输入已保留，请重新读取目标后再保存。");
    }
  }, [editing, revision]);

  async function refreshGoal() {
    const token = ++refreshSequence.current;
    const epoch = generation.current;
    const { projectId, id } = chapter;
    const current = () => token === refreshSequence.current && epoch === generation.current &&
      scope.current.projectId === projectId && scope.current.chapterId === id && !scope.current.archived;
    try {
      const result = await novelChapterGet(id, projectId);
      if (!current() || result.chapter.id !== id || result.chapter.projectId !== projectId ||
          (result.chapter.goalRevision ?? 0) < (latestChapter.current.goalRevision ?? 0)) return;
      if (!editing) setError(null);
      onChanged(result.chapter);
    } catch (cause) {
      if (current()) setError(`读取本章目标失败：${errorText(cause)}。当前草稿已保留。`);
    }
  }
  // 目标独立回读，即使正文或目标表单正在编辑，也只合并目标字段，不重载正文。
  useProjectOperationRefresh(chapter.projectId, GOAL_KINDS, () => void refreshGoal(), archived);

  useEffect(() => {
    // 既有目标订阅先挂好，再结束正文读取期间的短期监听，避免首次打开漏读。
    readWindow?.close();
    if (!archived && readWindow && readWindow.projectId === chapter.projectId && readWindow.chapterId === chapter.id && readWindow.takeChanged()) {
      void refreshGoal();
    }
  }, [readWindow, archived, chapter.projectId, chapter.id]);

  function beginEdit() {
    if (archived || disabled || lock.current) return;
    baseline.current = revision;
    setInput(target === null ? "" : String(target));
    setError(null); setMessage(""); setEditing(true);
  }

  function close() {
    if (!lock.current) { setEditing(false); setError(null); setMessage(""); }
  }

  function validInput() {
    const value = Number(input.trim());
    if (!/^\d+$/.test(input.trim()) || !Number.isSafeInteger(value) || value < 1 || value > 50_000_000) {
      setError("请输入 1 到 5000 万之间的整数；清除目标请用「清除本章目标」。");
      return null;
    }
    return value;
  }

  async function request(action: "save" | "reload", nextTarget = 0) {
    if (archived || disabled || lock.current || !editing) return;
    if (action === "save" && baseline.current !== revision) {
      setError("本章目标已变化，输入已保留，请重新读取目标后再保存。");
      return;
    }
    const token = ++generation.current;
    const { projectId, id } = chapter;
    const current = () => token === generation.current && scope.current.projectId === projectId &&
      scope.current.chapterId === id && !scope.current.archived;
    lock.current = true; setPending(true); setError(null); setMessage("");
    try {
      const result = action === "reload"
        ? await novelChapterGet(id, projectId)
        : await novelChapterGoalSave(projectId, id, nextTarget, baseline.current);
      if (!current()) return;
      if (result.chapter.id !== id || result.chapter.projectId !== projectId) {
        throw new Error("返回的目标不属于当前章节，请重试。");
      }
      baseline.current = result.chapter.goalRevision ?? 0;
      onChanged(result.chapter);
      if (action === "reload") {
        setMessage(`最新目标${result.chapter.targetWords ? `为 ${result.chapter.targetWords} 字` : "未设置"}，当前输入已保留。`);
      } else {
        setEditing(false);
        const done = nextTarget === 0 ? "已清除本章目标" : "本章目标已保存";
        if (footer && onNotice) onNotice("ok", done);
        else setMessage(done);
      }
    } catch (cause) {
      if (current()) setError(`${action === "reload" ? "读取" : "保存"}本章目标失败：${errorText(cause)}。输入已保留。`);
    } finally {
      if (current()) { lock.current = false; setPending(false); }
    }
  }

  const footer = variant === "footer";
  // 触发按钮的可访问名包含可见字数与目标状态（label-in-name），并保留原有「设置/修改本章目标」查询语义。
  const triggerLabel = target === null
    ? `本章 ${wordCount} 字，设置本章目标`
    : `本章 ${wordCount}/${target} 字，${reached ? "已达标" : `还差 ${target - wordCount} 字`}，修改本章目标`;
  const triggerTip = archived
    ? "项目已归档，恢复后可调整本章目标"
    : target === null
      ? "设置本章目标"
      : `修改本章目标 · 目标 ${target} 字${reached ? " · 已达标" : ` · 还差 ${target - wordCount} 字`}`;

  return <div className={`chapter-word-goal${footer ? " chapter-word-goal--footer" : ""}`} aria-label="本章写作目标">
    {footer ? (
      <button
        type="button"
        className="chapter-word-goal-trigger"
        disabled={archived || disabled}
        onClick={beginEdit}
        aria-label={triggerLabel}
        data-tip={triggerTip}
      >
        {target === null ? (
          <>本章 {wordCount} 字<span className="chapter-word-goal-set-hint"> · 设目标</span></>
        ) : (
          <>本章 {wordCount}/{target} 字{reached && <CheckCircle2 size={12} aria-hidden="true" className="chapter-word-goal-trigger-icon" />}</>
        )}
      </button>
    ) : <>
      <div className="chapter-word-goal-summary">
        <Target size={12} aria-hidden="true" />
        {target === null ? <span>本章未设置目标</span> : <>
          <span className="chapter-word-goal-target">本章目标 <strong>{target}</strong> 字</span>
          {reached
            ? <span className="chapter-word-goal-reached"><CheckCircle2 size={12} aria-hidden="true" />已达标</span>
            : <span className="chapter-word-goal-remaining">还差 <strong>{target - wordCount}</strong> 字</span>}
        </>}
      </div>
      {target !== null && (
        <div
          className={`chapter-word-goal-track${reached ? " is-reached" : ""}`}
          role="progressbar"
          aria-label="本章字数目标进度"
          aria-valuemin={0}
          aria-valuemax={target}
          aria-valuenow={Math.min(wordCount, target)}
          aria-valuetext={`已写 ${wordCount} 字，目标 ${target} 字，${reached ? "已达标" : `还差 ${target - wordCount} 字`}`}
        >
          <div className="chapter-word-goal-fill" style={{ width: `${progress * 100}%` }} />
        </div>
      )}
      <button type="button" className="btn ghost sm chapter-word-goal-edit" disabled={archived || disabled}
        onClick={beginEdit} data-tip={archived ? "项目已归档，恢复后可调整本章目标" : undefined}>
        {target === null ? "设置本章目标" : "修改本章目标"}
      </button>
    </>}
    {!editing && !footer && message && <span className="chapter-word-goal-message" role="status">{message}</span>}
    {!editing && error && <span className="chapter-word-goal-error" role="alert">{error}
      <button type="button" className="btn ghost sm" onClick={() => void refreshGoal()}>重试读取本章目标</button>
    </span>}
    <Dialog open={editing && !archived} title="本章字数目标" size="sm" onClose={close} dismissOnScrim={!pending}
      footer={<>
        {target !== null && <button type="button" className="btn" disabled={pending} onClick={() => void request("save", 0)}>清除本章目标</button>}
        <button type="submit" form={formId} className="btn primary" disabled={pending}>{pending ? "正在处理…" : "保存目标"}</button>
        <button type="button" className="btn" disabled={pending} onClick={close}>取消</button>
      </>}>
      <form id={formId} className="chapter-word-goal-form" aria-label="本章字数目标设置" aria-busy={pending} noValidate
        onSubmit={event => {
          event.preventDefault();
          const value = validInput();
          if (value === null) inputRef.current?.focus();
          else void request("save", value);
        }}>
        <p className="chapter-word-goal-chapter">{chapter.title}</p>
        <label htmlFor={`${formId}-words`}>本章字数目标</label>
        <span id={`${formId}-hint`} className="ws-meta">1 到 5000 万字；按当前章草稿的非空白字符实时计数。</span>
        <input ref={inputRef} id={`${formId}-words`} name="targetWords" type="text" inputMode="numeric"
          className="ws-input" required pattern="[0-9]+" maxLength={8} data-autofocus
          value={input} disabled={pending} aria-invalid={Boolean(error)}
          aria-describedby={`${formId}-hint${error ? ` ${formId}-error` : ""}`}
          onChange={event => { setInput(event.target.value); setError(null); }}
          onBlur={() => { if (input.trim()) validInput(); }}
          onKeyDown={event => {
            if (event.key === "Enter" && event.nativeEvent.isComposing) event.preventDefault();
          }} />
        {error && <>
          <p id={`${formId}-error`} className="chapter-word-goal-error" role="alert">{error}</p>
          <button type="button" className="ws-btn" disabled={pending} onClick={() => void request("reload")}>重新读取目标</button>
        </>}
        {message && <p role="status">{message}</p>}
      </form>
    </Dialog>
  </div>;
}
