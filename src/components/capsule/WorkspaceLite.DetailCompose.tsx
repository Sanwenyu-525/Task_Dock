//! 工作空间面板 · 项目速览的「新建」速录卡（需求 / Bug / 任务 / 事项）。
//!
//! 需求 / Bug（协作中心 `collab_issues`，挂在当前计划上）：
//! - 开发工作空间（`kind === "development"`）：后端禁止桌面直接建 issue，必须走
//!   `development_lifecycle_preview_issue` 查重预览 → `development_lifecycle_create_issue`
//!   带 `{ previewToken, confirmed: true }` 确认创建；草案不变时重试复用同一个
//!   `clientRequestId`（幂等），改动草案即换新 ID 并作废预览；预览/创建返回的
//!   项目范围对不上或版本冲突都按真实原因回显，不宣称成功；
//! - 其他计划（通用 / 小说 / 游戏等）：协作中心允许桌面入口，直接 `collab_issue_create`；
//! 事项：`workspace_item_save`（不传 id = 新建，状态走后端默认 todo），所有项目类型可用。
//! 任务：`useTasksStore.create` 建任务 → `workspace_task_link_add` 挂到当前项目；任务已建但
//! 关联失败时留在卡内说明并允许只重试关联，绝不再建第二条。
//! 成功后通过 `onCreated(message)` 交给外层：关闭速录卡、提示、重读快照 / 事项 / 需求。

import { useEffect, useRef, useState } from "react";
import { workspaceItemSave } from "../../lib/bridge";
import { collabIssueCreate } from "../../lib/collab";
import {
  createLifecycleIssue,
  previewLifecycleIssue,
  type LifecycleIssueInput,
  type LifecycleIssuePreview,
} from "../../lib/developmentLifecycle";
import { errorMessage, normalizeError } from "../../lib/errors";
import type { ProjectHubProjectSummary } from "../../lib/contracts/models";
import {
  createRequestId,
  emptyRequestIdState,
  resolveRequestId,
  type RequestIdState,
} from "../../lib/projectHub/requestId";
import { Segmented } from "./PanelKit";
import { useComposeTask } from "./WorkspaceLite.useComposeTask";
import { issueKindLabel, issueStatusLabel, type Translate } from "./WorkspaceLite.shared";

export type ComposeTab = "requirement" | "bug" | "task" | "item";

const PRIORITIES = ["P0", "P1", "P2", "P3"] as const;
type Priority = (typeof PRIORITIES)[number];

interface PreviewState {
  data: LifecycleIssuePreview;
  input: LifecycleIssueInput;
}

export default function WorkspaceCompose({
  project,
  planId,
  initialTab,
  onClose,
  onCreated,
  t,
}: {
  project: ProjectHubProjectSummary;
  /** 当前计划（= 协作中心项目 id）；为 null 时不能建需求 / Bug，只给事项。 */
  planId: string | null;
  initialTab: ComposeTab;
  onClose: () => void;
  /** 创建成功后交给外层：提示、关闭速录卡并重读数据。 */
  onCreated: (message: string) => void;
  t: Translate;
}) {
  const canIssue = planId !== null && planId !== "";
  const isDev = project.kind === "development";
  const [tab, setTab] = useState<ComposeTab>(() => {
    if (canIssue) return initialTab;
    return initialTab === "task" ? "task" : "item";
  });
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState<Priority>("P2");
  const [stage, setStage] = useState("");
  const [busy, setBusy] = useState<"preview" | "create" | "item" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const task = useComposeTask({ projectId: project.id, onCreated, t });
  const requestId = useRef<RequestIdState>(emptyRequestIdState());
  const op = useRef<symbol | null>(null);

  // 卸载（或外层换 key 重挂）后在途回包不能落到新会话
  useEffect(
    () => () => {
      op.current = null;
    },
    [],
  );

  const trimmedTitle = title.trim();
  const titleLength = Array.from(trimmedTitle).length;
  const isIssue = tab === "requirement" || tab === "bug";
  const isTask = tab === "task";
  const isBug = tab === "bug";
  const anyBusy = busy !== null || task.busy;
  const shownError = isTask ? task.error : error;
  const shortTitle = isIssue ? titleLength < 2 : titleLength === 0;
  const noun = t(isBug ? "capsule.workspace.composeNounBug" : "capsule.workspace.composeNounReq");
  const draftSignature = JSON.stringify([project.id, planId, tab, trimmedTitle, description, priority]);

  function resetForEdit() {
    setPreview(null);
    setError(null);
    task.clearError();
    requestId.current = emptyRequestIdState();
  }

  function editTab(next: ComposeTab) {
    // 任务已落库但未关联时不允许切走，否则会丢掉唯一的「重试关联」入口
    if (anyBusy || task.partialTask !== null || next === tab) return;
    setTab(next);
    resetForEdit();
  }

  async function startIssue() {
    const plan = planId;
    if (!canIssue || plan === null) return;
    const kind = isBug ? "bug" : "feature";
    const detail = description.trim();
    setError(null);
    if (!isDev) {
      // 独立协作计划：桌面入口直接创建（与协作中心同一命令）
      setBusy("create");
      try {
        await collabIssueCreate(plan, {
          kind,
          title: trimmedTitle,
          description: detail,
          priority,
          clientRequestId: createRequestId(),
        });
        onCreated(t("capsule.workspace.composeCreatedIssue", { noun, title: trimmedTitle }));
      } catch (e) {
        setError(t("capsule.workspace.composeFailed", { reason: errorMessage(e) }));
      } finally {
        setBusy(null);
      }
      return;
    }
    // 开发工作空间：先查重预览，拿不到 previewToken 就不能创建
    const request = resolveRequestId(requestId.current, draftSignature, createRequestId);
    requestId.current = request.state;
    const input: LifecycleIssueInput = {
      kind,
      title: trimmedTitle,
      description: detail,
      priority,
      clientRequestId: request.id,
    };
    const intent = Symbol("preview");
    op.current = intent;
    setBusy("preview");
    try {
      const result = await previewLifecycleIssue(project.id, plan, input);
      if (op.current !== intent) return;
      if (
        result.workspaceProjectId !== project.id ||
        result.planningProjectId !== plan ||
        !result.previewToken
      ) {
        throw new Error(t("capsule.workspace.composePreviewInconsistent"));
      }
      setPreview({ data: result, input });
    } catch (e) {
      if (op.current === intent) {
        setError(t("capsule.workspace.composeFailed", { reason: errorMessage(e) }));
      }
    } finally {
      if (op.current === intent) {
        op.current = null;
        setBusy(null);
      }
    }
  }

  async function confirmIssue(checked: PreviewState) {
    const plan = planId;
    if (plan === null) return;
    const intent = Symbol("create");
    op.current = intent;
    setBusy("create");
    setError(null);
    try {
      const result = await createLifecycleIssue(project.id, plan, checked.input, {
        previewToken: checked.data.previewToken,
        confirmed: true,
      });
      if (op.current !== intent) return;
      if (result.issue.projectId !== plan) {
        throw new Error(t("capsule.workspace.composePreviewInconsistent"));
      }
      onCreated(t("capsule.workspace.composeCreatedIssue", { noun, title: trimmedTitle }));
    } catch (e) {
      if (op.current !== intent) return;
      const code = normalizeError(e).code;
      if (code === "CONFLICT" || code === "PERMISSION_DENIED") {
        // 预览过期 / 候选范围变化：必须重新查重，不能拿旧 token 重试
        setPreview(null);
        const message = errorMessage(e);
        const hint = t("capsule.workspace.composeStaleHint");
        const reason = message.includes(hint) ? message : `${message} ${hint}`;
        setError(t("capsule.workspace.composeFailed", { reason }));
      } else {
        setError(t("capsule.workspace.composeFailed", { reason: errorMessage(e) }));
      }
    } finally {
      if (op.current === intent) {
        op.current = null;
        setBusy(null);
      }
    }
  }

  async function submitItem() {
    if (busy !== null || titleLength === 0) return;
    setBusy("item");
    setError(null);
    try {
      await workspaceItemSave({
        projectId: project.id,
        title: trimmedTitle,
        stage: stage.trim() || null,
      });
      onCreated(t("capsule.workspace.composeCreatedItem", { title: trimmedTitle }));
    } catch (e) {
      setError(t("capsule.workspace.composeFailed", { reason: errorMessage(e) }));
    } finally {
      setBusy(null);
    }
  }

  function handlePrimary() {
    if (anyBusy || (task.partialTask === null && shortTitle)) return;
    if (isTask) {
      void task.submit(trimmedTitle);
      return;
    }
    if (!isIssue) {
      void submitItem();
      return;
    }
    if (preview) void confirmIssue(preview);
    else void startIssue();
  }

  let primaryLabel: string;
  if (busy === "preview") primaryLabel = t("capsule.workspace.composeBusyPreview");
  else if (busy === "create") primaryLabel = t("capsule.workspace.composeBusyCreate");
  else if (busy === "item") primaryLabel = t("capsule.workspace.composeBusyItem");
  else if (task.busy) {
    const key = task.partialTask ? "composeBusyLinkTask" : "composeBusyTask";
    primaryLabel = t(`capsule.workspace.${key}`);
  } else if (task.partialTask) primaryLabel = t("capsule.workspace.composeRetryLinkTask");
  else if (isTask) primaryLabel = t("capsule.workspace.composeSubmitTask");
  else if (!isIssue) primaryLabel = t("capsule.workspace.composeSubmitItem");
  else if (preview) {
    primaryLabel = t(
      preview.data.candidates.length > 0
        ? "capsule.workspace.composeConfirmAnyway"
        : "capsule.workspace.composeConfirmCreate",
      { noun },
    );
  } else if (isDev) primaryLabel = t("capsule.workspace.composeCheckCreate");
  else primaryLabel = t("capsule.workspace.composeCreate", { noun });

  const cancelDisabled = busy !== null || task.busy;
  const scope = preview?.data.scope;
  const tabOptions: { value: ComposeTab; label: string }[] = [
    ...(canIssue ? [
      { value: "requirement" as const, label: t("capsule.workspace.composeKindRequirement") },
      { value: "bug" as const, label: t("capsule.workspace.composeKindBug") },
    ] : []),
    { value: "task", label: t("capsule.workspace.composeKindTask") },
    { value: "item", label: t("capsule.workspace.composeKindItem") },
  ];

  return (
    <section className="cap-card cap-ws-compose cap-view-rise" aria-label={t("capsule.workspace.composeTitle")}>
      <span className="cap-ws-compose-title">{t("capsule.workspace.composeTitle")}</span>
      {task.partialTask === null ? (
        <Segmented<ComposeTab>
          label={t("capsule.workspace.composeTypeAria")}
          options={tabOptions}
          value={tab}
          onChange={editTab}
        />
      ) : null}

      {task.partialTask ? (
        <section className="cap-ws-preview" aria-label={t("capsule.workspace.composeTaskPartialTitle")}>
          <p className="cap-ws-preview-title" title={task.partialTask.title}>{task.partialTask.title}</p>
          <p className="cap-ws-preview-note">{t("capsule.workspace.composeTaskPartialNote")}</p>
        </section>
      ) : preview && scope ? (
        <section className="cap-ws-preview" aria-label={t("capsule.workspace.composePreviewTitle")}>
          <p className="cap-ws-preview-title" title={trimmedTitle}>{trimmedTitle}</p>
          <p className="cap-ws-preview-meta">
            {t("capsule.workspace.composePreviewScope", { kind: issueKindLabel(scope.kind, t) })}
          </p>
          <p className="cap-ws-preview-meta">
            {t("capsule.workspace.composeScanned", {
              scanned: scope.scanned,
              total: scope.total,
              label: t(
                scope.truncated
                  ? "capsule.workspace.composeShown"
                  : "capsule.workspace.composeFound",
              ),
              count: preview.data.candidates.length,
            })}
          </p>
          {scope.truncated ? (
            <p className="cap-ws-preview-note" role="status">
              {t("capsule.workspace.composeTruncated", { limit: scope.scanLimit })}
            </p>
          ) : null}
          {preview.data.candidates.length > 0 ? (
            <>
              <p className="cap-ws-preview-note">
                {t("capsule.workspace.composeCandidatesHint", { noun })}
              </p>
              <ul className="cap-ws-candidates">
                {preview.data.candidates.map((candidate) => (
                  <li key={candidate.id}>
                    <span className="cap-ws-cand-title" title={candidate.title}>
                      {candidate.title}
                    </span>
                    <span className="cap-ws-preview-meta">
                      {t("capsule.workspace.composeCandidateMeta", {
                        kind: issueKindLabel(candidate.kind, t),
                        status: issueStatusLabel(candidate.status, t),
                        percent: Math.round(candidate.score * 100),
                      })}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="cap-ws-preview-note">
              {t("capsule.workspace.composeNoCandidates", { noun })}
            </p>
          )}
        </section>
      ) : (
        <>
          <label className="cap-ws-field">
            <span className="cap-ws-field-label">{t("capsule.workspace.composeTitleLabel")}</span>
            <div className="cap-input">
              <input
                className="input-embedded"
                autoFocus
                value={title}
                maxLength={200}
                disabled={anyBusy}
                placeholder={t(
                  isBug
                    ? "capsule.workspace.composeTitlePlaceholderBug"
                    : isIssue
                      ? "capsule.workspace.composeTitlePlaceholderRequirement"
                      : isTask
                        ? "capsule.workspace.composeTitlePlaceholderTask"
                        : "capsule.workspace.composeTitlePlaceholderItem",
                )}
                onChange={(event) => {
                  if (anyBusy) return;
                  setTitle(event.target.value);
                  resetForEdit();
                }}
              />
            </div>
          </label>
          {isIssue ? (
            <>
              <label className="cap-ws-field">
                <span className="cap-ws-field-label">
                  {t("capsule.workspace.composeDescLabel")}
                </span>
                <textarea
                  className="cap-ws-textarea"
                  rows={2}
                  maxLength={4000}
                  value={description}
                  disabled={anyBusy}
                  placeholder={t("capsule.workspace.composeDescPlaceholder")}
                  onChange={(event) => {
                    if (anyBusy) return;
                    setDescription(event.target.value);
                    resetForEdit();
                  }}
                />
              </label>
              <div
                className="cap-ws-field"
                role="group"
                aria-label={t("capsule.workspace.composePriorityAria")}
              >
                <span className="cap-ws-field-label">
                  {t("capsule.workspace.composePriorityAria")}
                </span>
                <div className="cap-ws-pri-row">
                  {PRIORITIES.map((value) => (
                    <button
                      key={value}
                      type="button"
                      className="cap-ws-pri-chip"
                      aria-pressed={priority === value}
                      disabled={anyBusy}
                      onClick={() => {
                        if (anyBusy) return;
                        setPriority(value);
                        resetForEdit();
                      }}
                    >
                      {value}
                    </button>
                  ))}
                </div>
              </div>
            </>
          ) : isTask ? (
            <label className="cap-ws-field">
              <span className="cap-ws-field-label">{t("capsule.workspace.composeDueLabel")}</span>
              <input
                type="datetime-local"
                className="cap-task-date"
                aria-label={t("capsule.workspace.composeDueLabel")}
                value={task.taskDue}
                disabled={anyBusy}
                onChange={(event) => {
                  if (anyBusy) return;
                  task.setTaskDue(event.target.value);
                  resetForEdit();
                }}
              />
            </label>
          ) : (
            <label className="cap-ws-field">
              <span className="cap-ws-field-label">{t("capsule.workspace.composeStageLabel")}</span>
              <div className="cap-input">
                <input
                  className="input-embedded"
                  value={stage}
                  maxLength={64}
                  disabled={anyBusy}
                  placeholder={t("capsule.workspace.composeStagePlaceholder")}
                  onChange={(event) => {
                    if (anyBusy) return;
                    setStage(event.target.value);
                  }}
                />
              </div>
            </label>
          )}
        </>
      )}

      {isIssue && titleLength > 0 && titleLength < 2 ? (
        <p className="cap-ws-compose-hint" role="status">
          {t("capsule.workspace.composeTitleShort")}
        </p>
      ) : null}
      {shownError ? (
        <p className="cap-ws-compose-error" role="alert">
          {shownError}
        </p>
      ) : null}

      <div className="cap-ws-compose-actions">
        <button
          type="button"
          className="cap-mini is-primary"
          disabled={anyBusy || (task.partialTask === null && shortTitle)}
          onClick={handlePrimary}
        >
          {primaryLabel}
        </button>
        <button
          type="button"
          className="cap-mini"
          disabled={cancelDisabled}
          onClick={() => {
            if (preview && task.partialTask === null) {
              setPreview(null);
              setError(null);
            } else {
              onClose();
            }
          }}
        >
          {t(
            preview && task.partialTask === null
              ? "capsule.workspace.composeBack"
              : "common.cancel",
          )}
        </button>
      </div>
    </section>
  );
}