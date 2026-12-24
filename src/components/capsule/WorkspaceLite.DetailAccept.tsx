//! 工作空间面板 · 项目速览的「待我验收」区（胶囊内的交付物验收）。
//!
//! 唯一写操作：`project_hub_deliverable_transition`（后端是唯一校验者）。
//! 本组件只按 `deliverableTransitions` 决定给不给按钮；驳回必须先写原因；
//! 成功后通过 `onChanged` 让外层重读快照（不就地猜新状态），失败把真实原因
//! 交给外层提示。确认条就地落在交付物卡片内（不弹全局 Dialog，避免被裁切）。

import { useState } from "react";
import { projectHubDeliverableTransition } from "../../lib/bridge";
import {
  deliverableTransitions,
  type ProjectHubDeliverable,
} from "../../lib/contracts/models";
import { errorMessage } from "../../lib/errors";
import { formatShortDay, type Translate } from "./WorkspaceLite.shared";

type ConfirmKind = "accept" | "reject";

interface ConfirmState {
  deliverableId: string;
  title: string;
  kind: ConfirmKind;
}

export default function WorkspaceAcceptSection({
  projectId,
  pending,
  onNotice,
  onChanged,
  t,
}: {
  projectId: string;
  /** 仅 `status === "produced"` 的交付物；空数组时整段不渲染。 */
  pending: readonly ProjectHubDeliverable[];
  onNotice: (message: string | null) => void;
  onChanged: () => Promise<void>;
  t: Translate;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [reason, setReason] = useState("");

  const startConfirm = (item: ProjectHubDeliverable, kind: ConfirmKind) => {
    onNotice(null);
    setReason("");
    setConfirm({ deliverableId: item.id, title: item.title, kind });
  };

  const runTransition = async (item: ProjectHubDeliverable, kind: ConfirmKind) => {
    if (busyId !== null) return;
    const trimmed = reason.trim();
    if (kind === "reject" && trimmed === "") {
      onNotice(t("capsule.workspace.rejectNeedsReason"));
      return;
    }
    setBusyId(item.id);
    onNotice(null);
    try {
      await projectHubDeliverableTransition(
        projectId,
        item.id,
        kind,
        item.revision,
        kind === "reject" ? { rejectReason: trimmed } : {},
      );
      onNotice(
        t(kind === "accept" ? "capsule.workspace.acceptDone" : "capsule.workspace.rejectDone", {
          title: item.title,
        }),
      );
      setConfirm(null);
      setReason("");
      // 权威状态以重读为准：验收后 revision / 状态可能同时变化
      await onChanged();
    } catch (e) {
      onNotice(t("capsule.workspace.acceptFailed", { reason: errorMessage(e) }));
    } finally {
      setBusyId(null);
    }
  };

  const pendingCount = pending.length;
  if (pendingCount === 0) return null;

  return (
    <section className="cap-ws-section" aria-label={t("capsule.workspace.acceptTitle")}>
      <div className="cap-ws-section-head">
        <span>{t("capsule.workspace.acceptTitle")}</span>
        <span className="cap-ws-section-count">{pendingCount}</span>
      </div>
      {pending.map((item) => {
        const actions = deliverableTransitions(item.status);
        const active = confirm?.deliverableId === item.id ? confirm : null;
        const day = formatShortDay(item.submittedAt ?? item.producedAt);
        return (
          <div className="cap-card cap-ws-accept" key={item.id}>
            <div className="cap-ws-accept-text">
              <span className="cap-ws-accept-title" title={item.title}>
                {item.title}
              </span>
              <span className="cap-ws-accept-meta">
                {day ? t("capsule.workspace.acceptItemMeta", { kind: item.kind, day }) : item.kind}
              </span>
            </div>
            <div className="cap-ws-accept-actions">
              {actions.includes("accept") ? (
                <button
                  type="button"
                  className="cap-mini is-ok"
                  aria-label={t("capsule.workspace.acceptApproveAria", { title: item.title })}
                  disabled={busyId !== null}
                  onClick={() => startConfirm(item, "accept")}
                >
                  {t("capsule.workspace.acceptApprove")}
                </button>
              ) : null}
              {actions.includes("reject") ? (
                <button
                  type="button"
                  className="cap-mini"
                  aria-label={t("capsule.workspace.acceptRejectAria", { title: item.title })}
                  disabled={busyId !== null}
                  onClick={() => startConfirm(item, "reject")}
                >
                  {t("capsule.workspace.acceptReject")}
                </button>
              ) : null}
            </div>

            {active ? (
              <div
                className="cap-confirm"
                role="alertdialog"
                aria-label={
                  active.kind === "accept"
                    ? t("capsule.workspace.acceptConfirmTitle", { title: item.title })
                    : t("capsule.workspace.rejectConfirmTitle", { title: item.title })
                }
              >
                <p className="cap-confirm-text">
                  {active.kind === "accept"
                    ? t("capsule.workspace.acceptConfirmTitle", { title: item.title })
                    : t("capsule.workspace.rejectConfirmTitle", { title: item.title })}
                  <span>{t("capsule.workspace.acceptConfirmDetail")}</span>
                  {/* 验收要对着证据做：有就显示一行（完整内容在 title），没有就明说 */}
                  <span className="cap-ws-evidence" title={item.evidence || undefined}>
                    {item.evidence
                      ? t("capsule.workspace.acceptEvidence", { text: item.evidence })
                      : t("capsule.workspace.acceptNoEvidence")}
                  </span>
                </p>
                {active.kind === "reject" ? (
                  <div className="cap-input">
                    <input
                      value={reason}
                      aria-label={t("capsule.workspace.rejectReasonAria")}
                      placeholder={t("capsule.workspace.rejectReasonPlaceholder")}
                      maxLength={200}
                      onChange={(e) => setReason(e.target.value)}
                    />
                  </div>
                ) : null}
                <div className="cap-confirm-actions">
                  <button
                    type="button"
                    className={`cap-mini${active.kind === "reject" ? " cap-confirm-danger" : " is-ok"}`}
                    disabled={busyId !== null || (active.kind === "reject" && reason.trim() === "")}
                    onClick={() => void runTransition(item, active.kind)}
                  >
                    {active.kind === "accept"
                      ? t("capsule.workspace.acceptApprove")
                      : t("capsule.workspace.acceptReject")}
                  </button>
                  <button
                    type="button"
                    className="cap-mini"
                    disabled={busyId !== null}
                    onClick={() => {
                      setConfirm(null);
                      setReason("");
                    }}
                  >
                    {t("common.cancel")}
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        );
      })}
    </section>
  );
}