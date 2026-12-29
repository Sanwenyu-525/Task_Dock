import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, GitMerge, ShieldCheck } from "lucide-react";
import { ConfirmDialog } from "../../../components/ui";
import Spinner from "../../../components/ui/Spinner";
import type { NovelDraftInboxDetail } from "../../../lib/bridge";
import {
  buildMergedDraft,
  countWords,
  isMergeReady,
  segmentKindLabel,
  type MergeChoice,
  type MergeSegment,
  type MergeTitleChoice,
} from "./novelDraftMerge";
import "./novelDraftInbox.css";

interface Props {
  detail: NovelDraftInboxDetail;
  busy: boolean;
  /** 整章覆盖按钮是否可用（原章节删除 / 归档等）。 */
  overrideDisabled: boolean;
  /** 退回按钮是否可用。 */
  rejectDisabled: boolean;
  /** 合并预览被阻断的原因（如原章节已删除、项目已归档）；为空表示可提交。 */
  blockedHint?: string;
  /** 确认预览后提交合并稿；返回是否成功（失败时保留预览与选择）。 */
  onApplyMerged: (target: NovelDraftInboxDetail, title: string, content: string) => Promise<boolean>;
  /** 整章仍然覆盖（走既有冲突二次确认）。 */
  onOverride: () => void;
  /** 整章退回（走带理由/备注的退回确认）。 */
  onReject: () => void;
}

/** A row identity such as seg-2 is relative to one comparison, not stable across originals. */
function sameMergeSource(a: NovelDraftInboxDetail, b: NovelDraftInboxDetail): boolean {
  return a.id === b.id && a.projectId === b.projectId && a.chapterId === b.chapterId &&
    a.originalRevision === b.originalRevision && a.originalContent === b.originalContent &&
    a.originalTitle === b.originalTitle && a.content === b.content && a.proposedTitle === b.proposedTitle &&
    a.baseContent === b.baseContent && a.baseTitle === b.baseTitle;
}

interface MergeSelection {
  source: NovelDraftInboxDetail;
  decisions: Record<string, MergeChoice>;
  titleChoice: MergeTitleChoice;
  manualTitle: string;
  needsReview: boolean;
}
function initialSelection(source: NovelDraftInboxDetail, needsReview = false): MergeSelection {
  return { source, decisions: {}, titleChoice: "computer", manualTitle: "", needsReview };
}

function formatMergeTime(ms: number | null | undefined): string {
  if (!ms) return "未记录";
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "未记录";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(
    date.getMinutes(),
  )}`;
}

const CHOICE_OPTIONS: Array<{ value: MergeChoice; label: string; hint: string }> = [
  { value: "computer", label: "用电脑", hint: "保留电脑当前稿这一段" },
  { value: "phone", label: "用手机", hint: "采用手机草稿这一段" },
  { value: "both", label: "保留双方（电脑在前）", hint: "电脑段在前、手机段在后拼接" },
];

function ChoiceGroup({
  segment,
  value,
  onChoose,
}: {
  segment: MergeSegment;
  value: MergeChoice | undefined;
  onChoose: (choice: MergeChoice) => void;
}) {
  const needDecision = segment.competing && value === undefined;
  return (
    <div className="novel-merge-decide">
      <span className="novel-merge-decide-label">
        {needDecision ? "这段双方都改了，需要选择" : "本段决定"}
      </span>
      <div className="novel-merge-options" role="radiogroup" aria-label={`第 ${segment.index + 1} 段合并方式`}>
        {CHOICE_OPTIONS.map((option) => {
          const selected = value === option.value;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={selected}
              title={option.hint}
              className={`novel-merge-choice ${selected ? "is-selected" : ""} ${
                option.value === "both" ? "is-both" : ""
              }`}
              onClick={() => onChoose(option.value)}
            >
              {selected ? <ShieldCheck size={12} aria-hidden="true" /> : null}
              {option.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function MergeCell({
  segment,
  side,
}: {
  segment: MergeSegment;
  side: "base" | "computer" | "phone";
}) {
  const text = segment[side];
  const isFirst = side === "base";
  const changed =
    side === "computer"
      ? segment.kind === "desktop" || segment.kind === "both"
      : side === "phone"
        ? segment.kind === "phone" || segment.kind === "both"
        : false;
  const deleted =
    (side === "computer" && segment.desktopDeleted) ||
    (side === "phone" && segment.phoneDeleted);

  return (
    <div
      className={`novel-merge-cell ${text === null ? "is-empty" : ""} ${
        changed ? (side === "computer" ? "is-computer-changed" : "is-phone-changed") : ""
      } ${segment.competing ? "is-competing" : ""}`}
    >
      {isFirst ? (
        <span className={`novel-merge-tag is-${segment.kind}`}>
          {segmentKindLabel(segment)}
        </span>
      ) : null}
      {text === null ? (
        <span className="novel-merge-placeholder">
          {deleted ? "该段已删除" : "无此段"}
        </span>
      ) : (
        <p className="novel-merge-text">{text}</p>
      )}
    </div>
  );
}

export function NovelDraftInboxMerge({
  detail,
  busy,
  overrideDisabled,
  rejectDisabled,
  blockedHint,
  onApplyMerged,
  onOverride,
  onReject,
}: Props) {
  const [selection, setSelection] = useState(() => initialSelection(detail));
  // Derive the gate synchronously (before any effect): a changed source may
  // reuse segment IDs, but not its previous decisions. Commit the reset so a
  // later reload cannot resurrect choices even if it returns an earlier source.
  const currentSelection = sameMergeSource(selection.source, detail) ? selection : initialSelection(detail, true);
  const { decisions, titleChoice, manualTitle, needsReview } = currentSelection;
  useEffect(() => {
    setSelection(previous => sameMergeSource(previous.source, detail) ? previous : initialSelection(detail, true));
  }, [detail]);

  function updateSelection(update: (current: MergeSelection) => MergeSelection) {
    setSelection(previous => ({ ...update(sameMergeSource(previous.source, detail) ? previous : initialSelection(detail)), needsReview: false }));
  }
  // Keep precisely the input and result shown in the confirmation, even if the parent refreshes.
  const [preview, setPreview] = useState<{
    target: NovelDraftInboxDetail;
    draft: ReturnType<typeof buildMergedDraft>;
  } | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const draft = useMemo(
    () =>
      buildMergedDraft({
        baseContent: detail.baseContent ?? "",
        computerContent: detail.originalContent,
        phoneContent: detail.content,
        computerTitle: detail.originalTitle,
        phoneTitle: detail.proposedTitle,
        baseTitle: detail.baseTitle,
        decisions,
        titleChoice,
        manualTitle,
      }),
    [
      detail.baseContent,
      detail.baseTitle,
      detail.originalContent,
      detail.content,
      detail.originalTitle,
      detail.proposedTitle,
      decisions,
      titleChoice,
      manualTitle,
    ],
  );

  const ready = isMergeReady(draft);
  const canPreview = ready && !busy && !blockedHint;
  const changedCount =
    draft.summary.desktopOnly + draft.summary.phoneOnly + draft.summary.bothChanged;

  function choose(segmentId: string, choice: MergeChoice) {
    updateSelection(current => ({ ...current, decisions: { ...current.decisions, [segmentId]: choice } }));
  }

  const previewDraft = preview?.draft ?? draft;
  const previewStale = preview != null && !sameMergeSource(preview.target, detail);

  async function confirmPreview() {
    if (!preview || busy) return;
    if (previewStale) {
      setPreviewError("电脑端原稿已更新；预览未写入，请返回重新核对。");
      return;
    }
    setPreviewError(null);
    const ok = await onApplyMerged(preview.target, preview.draft.title, preview.draft.content);
    if (ok) setPreview(null);
    else setPreviewError("合并稿未写入。若原稿刚有更新，返回后请重新核对。");
  }

  function closePreview() {
    if (busy) return;
    // Keep the failed draft visible until the user explicitly dismisses the preview.
    // Decisions about old segment boundaries must not be reapplied to a new original.
    if (previewStale) setSelection(initialSelection(detail, true));
    setPreview(null);
    setPreviewError(null);
  }

  const headerColumns = [
    {
      key: "base",
      name: "基线稿",
      sub: "手机编辑时",
      words: countWords(detail.baseContent),
      time: formatMergeTime(detail.baseUpdatedAt),
      timeLabel: "手机基线时间",
      accent: false,
    },
    {
      key: "computer",
      name: "电脑当前稿",
      sub: "电脑端最近保存",
      words: detail.originalWordCount || countWords(detail.originalContent),
      time: formatMergeTime(detail.originalUpdatedAt),
      timeLabel: "电脑最近保存时间",
      accent: false,
    },
    {
      key: "phone",
      name: "手机草稿",
      sub: "手机保存",
      words: detail.wordCount || countWords(detail.content),
      time: formatMergeTime(detail.draftSavedAt),
      timeLabel: "手机保存时间",
      accent: true,
    },
  ];

  return (
    <section className="novel-merge" aria-label="三栏段落合并">
      <div className="novel-merge-summary" role="status">
        <span className="novel-merge-summary-title">
          <GitMerge size={14} aria-hidden="true" />
          段落合并
        </span>
        <span className="novel-merge-chip is-required">
          需决定 {draft.progress.required} 段
        </span>
        <span className="novel-merge-chip">已决定 {draft.progress.decided}/{draft.progress.required}</span>
        <span className="novel-merge-chip">自动沿用 {draft.summary.autoAdopted} 段</span>
        <span className="novel-merge-chip">改动 {changedCount} 段</span>
        <span className="novel-merge-chip">仅电脑 {draft.summary.desktopOnly}</span>
        <span className="novel-merge-chip">仅手机 {draft.summary.phoneOnly}</span>
        <span className="novel-merge-chip">双方都改 {draft.summary.bothChanged}</span>
        <span className="novel-merge-chip is-muted">未改 {draft.summary.unchanged}</span>
      </div>

      {draft.titleConflict ? (
        <div className="novel-merge-title" role="group" aria-label="标题冲突处理">
          <div className="novel-merge-title-head">
            <AlertTriangle size={13} aria-hidden="true" />
            <strong>标题冲突</strong>
            <span className="novel-merge-title-compare">
              <span>电脑：{detail.originalTitle || "（无标题）"}</span>
              <span aria-hidden="true">→</span>
              <span>手机：{detail.proposedTitle || "（无标题）"}</span>
            </span>
          </div>
          <div className="novel-merge-title-options" role="radiogroup" aria-label="标题选择">
            {(
              [
                { value: "computer", label: "保留电脑标题" },
                { value: "phone", label: "使用手机标题" },
                { value: "manual", label: "手改标题" },
              ] as Array<{ value: MergeTitleChoice; label: string }>
            ).map((option) => (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={titleChoice === option.value}
                className={`novel-merge-choice novel-merge-title-choice ${
                  titleChoice === option.value ? "is-selected" : ""
                }`}
                onClick={() => updateSelection(current => ({ ...current, titleChoice: option.value }))}
              >
                {option.label}
              </button>
            ))}
          </div>
          {titleChoice === "manual" ? (
            <input
              className="input novel-merge-title-input"
              type="text"
              maxLength={120}
              value={manualTitle}
              placeholder="输入合并后的章节标题"
              aria-label="手动修改的标题"
              onChange={(event) => { const value = event.target.value; updateSelection(current => ({ ...current, manualTitle: value })); }}
            />
          ) : null}
          {titleChoice === "manual" && draft.titleError ? (
            <p className="novel-merge-title-error" role="alert">
              {draft.titleError}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="novel-merge-scroll">
        <div className="novel-merge-grid">
          <div className="novel-merge-head">
            {headerColumns.map((column) => (
              <div
                key={column.key}
                className={`novel-merge-col-head ${column.accent ? "is-phone" : ""}`}
              >
                <div className="novel-merge-col-name">
                  <strong>{column.name}</strong>
                  <span>{column.sub}</span>
                </div>
                <div className="novel-merge-col-meta">
                  <span>{column.words} 字</span>
                  <span title={column.timeLabel}>
                    {column.timeLabel}：{column.time}
                  </span>
                </div>
              </div>
            ))}
          </div>

          <div className="novel-merge-rows">
            {draft.segments.map((segment) => {
              const value = decisions[segment.id] ?? segment.defaultChoice;
              const changed = segment.kind !== "same";
              return (
                <div
                  key={segment.id}
                  className={`novel-merge-seg is-${segment.kind} ${
                    segment.competing ? "is-competing" : ""
                  }`}
                >
                  <div className="novel-merge-cells">
                    <MergeCell segment={segment} side="base" />
                    <MergeCell segment={segment} side="computer" />
                    <MergeCell segment={segment} side="phone" />
                  </div>
                  {changed ? (
                    <ChoiceGroup
                      segment={segment}
                      value={value}
                      onChoose={(choice) => choose(segment.id, choice)}
                    />
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <footer className="novel-merge-actions">
        <div className="novel-merge-action-hint">
          {blockedHint ? (
            <span className="is-error">{blockedHint}</span>
          ) : needsReview ? (
            <span className="is-warning" role="status">原稿或草稿比较内容已更新，旧决定已清除，请重新核对。</span>
          ) : draft.progress.missing > 0 ? (
            <span className="is-warning">
              还有 {draft.progress.missing} 个双方冲突段未决定；单侧改动与新增段会自动沿用。
            </span>
          ) : draft.titleError ? (
            <span className="is-error">{draft.titleError}</span>
          ) : (
            <span>
              已决定 {draft.progress.decided}/{draft.progress.required} 个竞争段，
              自动沿用 {draft.summary.autoAdopted} 段。
            </span>
          )}
        </div>
        <div className="novel-merge-action-buttons">
          <button
            type="button"
            className="btn primary"
            disabled={!canPreview}
            data-tip={
              blockedHint ??
              (!ready ? draft.titleError ?? "还有冲突段未决定" : undefined)
            }
            onClick={() => { setPreview({ target: detail, draft }); setPreviewError(null); }}
          >
            {busy ? <Spinner size={13} aria-hidden="true" /> : null}
            预览并套用合并稿…
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy || overrideDisabled}
            onClick={onOverride}
          >
            仍然覆盖…
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy || rejectDisabled}
            onClick={onReject}
          >
            退回草稿…
          </button>
        </div>
      </footer>

      <ConfirmDialog
        open={preview !== null}
        title="预览并套用合并稿？"
        confirmLabel="确认套用合并稿"
        cancelLabel="返回继续调整"
        busy={busy}
        onConfirm={() => void confirmPreview()}
        onCancel={closePreview}
        detail={
          <div className="novel-merge-preview">
            {(previewError || previewStale) && (
              <p role="alert" className="novel-merge-preview-note">
                {previewError ?? "电脑端原稿已更新；本次预览已经失效，未写入正文。"}
              </p>
            )}
            <div className="novel-merge-preview-title">
              <span>合并标题</span>
              <strong>{previewDraft.title || "（空标题）"}</strong>
            </div>
            <div className="novel-merge-preview-stats">
              <span className="is-add">相对电脑稿 +{previewDraft.stats.addedChars} 字</span>
              <span className="is-remove">−{previewDraft.stats.removedChars} 字</span>
              <span>{previewDraft.stats.paragraphs} 段</span>
              <span>
                用电脑 {previewDraft.choiceCounts.computer} · 用手机{" "}
                {previewDraft.choiceCounts.phone} · 保留双方 {previewDraft.choiceCounts.both}
              </span>
            </div>
            <div className="novel-merge-preview-body" aria-label="合并稿正文预览">
              {previewDraft.content || "（合并后正文为空）"}
            </div>
            <p className="novel-merge-preview-note">
              确认后将写入电脑原稿，收件箱记录标记为「已套用（合并）」并移入已处理；
              原稿可在修订历史中恢复。
            </p>
          </div>
        }
      />
    </section>
  );
}
