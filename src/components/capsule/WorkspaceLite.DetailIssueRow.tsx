//! 工作空间面板 · 需求 / Bug 行（含开发项目的行内主操作）。
//!
//! 按钮只按 lifecycle 投影 `WorkItem.actions` 里已启用的动作出现，不猜状态机：
//! - open / triaged → 开始处理（`start`，无载荷，一键）；
//! - in_progress → 标为已解决（`resolve` 必填处理结果 / 修复说明，行内单行输入）；
//! - resolved 的 Bug → 验证（`verify` 必选当前 Bug 的回归证据，行内选择）；
//! - resolved 的非 Bug → 关闭（`close` 必填关闭理由，行内单行输入）。
//! 带原因 / 证据的操作绝不替用户编默认值；提交带并发展望 revision，冲突时如实提示
//! 并请外层重读最新状态；成功后交给外层提示并重读，不就地猜新状态。

import { useEffect, useRef, useState } from "react";
import { collabEvidenceList, type Evidence, type Issue } from "../../lib/collab";
import {
  writeLifecycleIssue,
  type EntityRef,
  type LifecycleIssueAction,
  type WorkItem,
} from "../../lib/developmentLifecycle";
import { errorMessage, normalizeError } from "../../lib/errors";
import type { MessageKey } from "../../i18n";
import {
  issueKindLabel,
  issueStateTone,
  issueStatusLabel,
  type Translate,
} from "./WorkspaceLite.shared";

type ActKind = "start" | "resolve" | "close" | "verify";

const ACT_LABEL: Record<ActKind, MessageKey> = {
  start: "capsule.workspace.issueActStart",
  resolve: "capsule.workspace.issueActResolve",
  close: "capsule.workspace.issueActClose",
  verify: "capsule.workspace.issueActVerify",
};

const ACT_ARIA: Record<ActKind, MessageKey> = {
  start: "capsule.workspace.issueActStartAria",
  resolve: "capsule.workspace.issueActResolveAria",
  close: "capsule.workspace.issueActCloseAria",
  verify: "capsule.workspace.issueActVerifyAria",
};

const ACT_DONE: Record<ActKind, MessageKey> = {
  start: "capsule.workspace.issueActStarted",
  resolve: "capsule.workspace.issueActResolved",
  close: "capsule.workspace.issueActClosed",
  verify: "capsule.workspace.issueActVerified",
};

/** 按后端 actions 与本行状态决定唯一主操作（没有就返回 null，只展示）。 */
function primaryAction(issue: Issue, workItem: WorkItem | undefined): ActKind | null {
  if (!workItem) return null;
  const enabled = new Set(
    workItem.actions.filter((action) => action.enabled).map((action) => action.id),
  );
  if ((issue.status === "open" || issue.status === "triaged") && enabled.has("start")) {
    return "start";
  }
  if (issue.status === "in_progress" && enabled.has("resolve")) return "resolve";
  if (issue.status === "resolved") {
    if (issue.kind === "bug") return enabled.has("verify") ? "verify" : null;
    return enabled.has("close") ? "close" : null;
  }
  return null;
}

export function IssueRow({
  issue,
  workItem,
  workspaceProjectId,
  planId,
  onDone,
  onActionStart,
  onReload,
  t,
}: {
  issue: Issue;
  workItem: WorkItem | undefined;
  workspaceProjectId: string;
  planId: string;
  onDone: (message: string) => void;
  /** 开始新动作前清掉旧提示（sticky 提示条不挡行内输入 / 按钮）。 */
  onActionStart: () => void;
  onReload: () => void;
  t: Translate;
}) {
  const [editing, setEditing] = useState<ActKind | null>(null);
  const [text, setText] = useState("");
  const [evidence, setEvidence] = useState<Evidence[] | null>(null);
  const [evidenceId, setEvidenceId] = useState("");
  const [evidenceLoading, setEvidenceLoading] = useState(false);
  const [evidenceError, setEvidenceError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  const busyRef = useRef(false);
  const evidenceSeq = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      evidenceSeq.current += 1;
    };
  }, []);

  const tone = issueStateTone(issue.status);
  const ref: EntityRef | null = workItem
    ? {
        workspaceProjectId,
        kind: "issue",
        id: issue.id,
        planningProjectId: planId,
      }
    : null;
  // 投影返回的引用与版本必须属于当前 issue / 计划，否则宁可不给行内操作
  const usable =
    workItem !== undefined &&
    ref !== null &&
    workItem.ref.kind === "issue" &&
    workItem.ref.id === issue.id &&
    workItem.ref.workspaceProjectId === workspaceProjectId &&
    workItem.ref.planningProjectId === planId &&
    typeof workItem.nativeRevision === "number";
  const act = usable ? primaryAction(issue, workItem) : null;

  const closeEditor = () => {
    evidenceSeq.current += 1;
    setEditing(null);
    setText("");
    setEvidence(null);
    setEvidenceId("");
    setEvidenceError(null);
    setEvidenceLoading(false);
    setError(null);
  };

  const openEditor = (kind: ActKind) => {
    if (busyRef.current || act !== kind) return;
    onActionStart();
    setError(null);
    setText("");
    setEvidenceId("");
    setEvidence(null);
    setEvidenceError(null);
    setEditing(kind);
    if (kind !== "verify") return;
    const seq = ++evidenceSeq.current;
    setEvidenceLoading(true);
    void collabEvidenceList(issue.projectId, "issue", issue.id)
      .then((page) => {
        if (!mounted.current || evidenceSeq.current !== seq) return;
        setEvidence(page && Array.isArray(page.items) ? page.items : []);
        setEvidenceLoading(false);
      })
      .catch((e: unknown) => {
        if (!mounted.current || evidenceSeq.current !== seq) return;
        setEvidenceError(errorMessage(e));
        setEvidence([]);
        setEvidenceLoading(false);
      });
  };

  const run = async (kind: ActKind) => {
    if (!usable || !ref || !workItem || typeof workItem.nativeRevision !== "number") return;
    if (busyRef.current) return;
    const trimmed = text.trim();
    if ((kind === "resolve" || kind === "close") && trimmed === "") return;
    if (kind === "verify" && evidenceId === "") return;
    let action: LifecycleIssueAction;
    if (kind === "start") action = { kind: "start" };
    else if (kind === "resolve") action = { kind: "resolve", resolution: trimmed };
    else if (kind === "close") action = { kind: "close", reason: trimmed };
    else action = { kind: "verify", evidenceId };
    busyRef.current = true;
    onActionStart();
    setBusy(true);
    setError(null);
    try {
      await writeLifecycleIssue(ref, workItem.nativeRevision, action);
      if (!mounted.current) return;
      evidenceSeq.current += 1;
      setEditing(null);
      setText("");
      setEvidence(null);
      setEvidenceId("");
      setEvidenceError(null);
      setEvidenceLoading(false);
      onDone(t(ACT_DONE[kind], { title: issue.title }));
    } catch (e) {
      if (!mounted.current) return;
      if (normalizeError(e).code === "CONFLICT") {
        // 版本 / 状态已在别处变化：收起旧操作并重读，按最新 actions 再决定下一步
        evidenceSeq.current += 1;
        setEditing(null);
        setText("");
        setEvidence(null);
        setEvidenceId("");
        setEvidenceError(null);
        setEvidenceLoading(false);
        setError(t("capsule.workspace.issueActConflict", { reason: errorMessage(e) }));
        onReload();
      } else {
        setError(t("capsule.workspace.issueActFailed", { reason: errorMessage(e) }));
      }
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  const editorPlaceholder =
    editing === "resolve"
      ? t(
          issue.kind === "bug"
            ? "capsule.workspace.issueResolveBugPlaceholder"
            : "capsule.workspace.issueResolvePlaceholder",
        )
      : t("capsule.workspace.issueClosePlaceholder");
  const confirmKey: MessageKey =
    editing === "resolve"
      ? "capsule.workspace.issueActConfirmResolve"
      : editing === "close"
        ? "capsule.workspace.issueActConfirmClose"
        : editing === "verify"
          ? "capsule.workspace.issueActConfirmVerify"
          : "capsule.workspace.issueActStart";
  const confirmDisabled =
    busy ||
    (editing === "resolve" || editing === "close"
      ? text.trim() === ""
      : editing === "verify"
        ? evidenceId === "" || evidenceLoading
        : false);

  return (
    <div className="cap-card cap-ws-issue">
      <div className="cap-ws-itemrow">
        <span className={`cap-ws-kind${issue.kind === "bug" ? " is-bug" : ""}`}>
          {issueKindLabel(issue.kind, t)}
        </span>
        <span className="cap-ws-item-title" title={issue.title}>
          {issue.title}
        </span>
        {issue.priority === "P0" || issue.priority === "P1" ? (
          <span className={`cap-ws-pri${issue.priority === "P0" ? " is-p0" : ""}`}>
            {issue.priority}
          </span>
        ) : null}
        <span className={`cap-ws-state${tone ? ` ${tone}` : ""}`}>
          {issueStatusLabel(issue.status, t)}
        </span>
        {act ? (
          <button
            type="button"
            className="cap-ws-act"
            aria-label={t(ACT_ARIA[act], { title: issue.title })}
            aria-expanded={act === "start" ? undefined : editing === act}
            disabled={busy}
            onClick={() => {
              if (act === "start") void run("start");
              else if (editing === act) closeEditor();
              else openEditor(act);
            }}
          >
            {t(ACT_LABEL[act])}
          </button>
        ) : null}
      </div>

      {editing && editing !== "start" ? (
        <div className="cap-ws-issue-editor">
          {editing === "verify" ? (
            <>
              {evidenceLoading ? (
                <p className="cap-ws-preview-note" role="status">
                  {t("capsule.workspace.issueEvidenceLoading")}
                </p>
              ) : evidenceError ? (
                <p className="cap-ws-compose-error" role="alert">
                  {t("capsule.workspace.issueEvidenceFailed", { reason: evidenceError })}
                </p>
              ) : evidence && evidence.length === 0 ? (
                <p className="cap-ws-preview-note">
                  {t("capsule.workspace.issueEvidenceEmpty")}
                </p>
              ) : evidence ? (
                <div
                  className="cap-ws-evidence-list"
                  role="group"
                  aria-label={t("capsule.workspace.issueEvidenceAria")}
                >
                  {evidence.map((item) => {
                    const label = item.title.trim() || item.kind || item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className="cap-ws-ev"
                        aria-pressed={evidenceId === item.id}
                        disabled={busy}
                        title={label}
                        onClick={() => setEvidenceId(item.id)}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </>
          ) : (
            <div className="cap-input">
              <input
                className="input-embedded"
                autoFocus
                value={text}
                maxLength={500}
                disabled={busy}
                aria-label={editorPlaceholder}
                placeholder={editorPlaceholder}
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    void run(editing);
                  }
                }}
              />
            </div>
          )}
          {error ? (
            <p className="cap-ws-compose-error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="cap-ws-compose-actions">
            <button
              type="button"
              className="cap-mini is-primary"
              disabled={confirmDisabled}
              onClick={() => void run(editing)}
            >
              {busy ? t("capsule.workspace.issueActBusy") : t(confirmKey)}
            </button>
            <button type="button" className="cap-mini" disabled={busy} onClick={closeEditor}>
              {t("common.cancel")}
            </button>
          </div>
        </div>
      ) : null}

      {error && editing === null ? (
        <p className="cap-ws-compose-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}