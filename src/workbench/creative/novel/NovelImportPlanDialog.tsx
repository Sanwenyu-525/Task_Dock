//! 导入计划对话框：统计、逐节动作与冲突预警。
//! 计划在 10 分钟内有效；应用前后端重算全部源文件哈希，页面停留不会导致脏写。

import { AlertCircle, ArrowRight, Loader2, ShieldAlert } from "lucide-react";

import { Dialog } from "../../../components/ui";
import type { NovelImportAction, NovelImportPlan } from "../../../lib/bridge";

export interface NovelImportPlanDialogProps {
  plan: NovelImportPlan | null;
  targetVolumeTitle?: string;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onApply: () => void;
}

export function NovelImportPlanDialog({
  plan,
  targetVolumeTitle,
  busy,
  error,
  onClose,
  onApply,
}: NovelImportPlanDialogProps) {
  const actionable = plan ? plan.summary.create + plan.summary.update + plan.summary.link : 0;
  const conflicts = plan?.summary.conflict ?? 0;
  const confirmLabel = actionable > 0 ? `开始导入（${actionable}）` : conflicts > 0 ? `登记冲突（${conflicts}）` : "开始导入";
  /** 计划上限 2 万节；一次只渲染前 200 项，避免大文件把对话框拖死。 */
  const visibleItems = plan?.items.slice(0, 200) ?? [];
  const hiddenCount = plan ? Math.max(0, plan.items.length - visibleItems.length) : 0;
  return (
    <Dialog
      open={Boolean(plan)}
      onClose={onClose}
      title="导入预览"
      size="lg"
      panelClassName="novel-import-plan-dialog"
      dismissOnScrim={!busy}
      footer={
        plan ? (
          <div className="novel-sources-foot">
            <span className="novel-sources-foot-meta">
              导入计划在预览后 10 分钟内有效
            </span>
            <span className="novel-sources-foot-actions">
              <button
                type="button"
                className="ws-btn ws-btn-primary"
                disabled={busy || actionable + conflicts === 0}
                onClick={onApply}
              >
                {busy ? <Loader2 size={12} className="ws-spin" /> : <ArrowRight size={12} />}
                {busy ? "正在应用…" : confirmLabel}
              </button>
              <button type="button" className="ws-btn ws-btn-quiet" disabled={busy} onClick={onClose}>
                取消
              </button>
            </span>
          </div>
        ) : null
      }
    >
      {plan && (
        <div className="novel-import-plan">
          {targetVolumeTitle && (
            <p className="ws-meta">{plan.mode === "chapter_files" ? "按文件名建章" : "按正文分节建章"} · {targetVolumeTitle}</p>
          )}
          <div className="novel-import-summary" role="list" aria-label="导入计划统计">
            <PlanStat label="新建" value={plan.summary.create} tone="ok" />
            <PlanStat label="安全更新" value={plan.summary.update} tone="info" />
            <PlanStat label="只建溯源" value={plan.summary.link} tone="muted" />
            <PlanStat label="跳过" value={plan.summary.skip} tone="muted" />
            <PlanStat label="冲突" value={plan.summary.conflict} tone="warn" />
          </div>
          {error && (
            <div className="novel-sources-error" role="alert">
              <AlertCircle size={13} aria-hidden="true" /> {error}
            </div>
          )}
          {plan.summary.conflict > 0 && (
            <div className="novel-sources-archive" role="status">
              <ShieldAlert size={13} aria-hidden="true" />
              双方都改过的分节不会写入正文；应用后进入「冲突」，可保留本地、采用来源或解除关联。
            </div>
          )}
          <div className="novel-import-items">
            {visibleItems.map((item) => (
              <div key={item.key} className={`novel-import-item is-${item.action}`}>
                <span className={`novel-sources-badge is-${actionTone(item.action)}`}>
                  {actionLabel(item.action)}
                </span>
                <span className="novel-import-item-copy">
                  <strong title={item.title}>{item.title}</strong>
                  <span className="ws-meta">
                    {item.relativePath} · {item.charCount} 字
                    {item.chapterTitle && item.chapterTitle !== item.title
                      ? ` · 匹配「${item.chapterTitle}」`
                      : ""}
                  </span>
                  {item.reason && <span className="novel-import-reason">{item.reason}</span>}
                </span>
              </div>
            ))}
          </div>
          {hiddenCount > 0 && (
            <div className="novel-import-reason" role="status">
              还有 {hiddenCount} 项未在列表中展示；导入仍按完整计划执行。
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}

function PlanStat({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <div className={`novel-import-stat is-${tone}`} role="listitem">
      <strong>{value}</strong>
      <span>{label}</span>
    </div>
  );
}

function actionLabel(action: NovelImportAction): string {
  return {
    create: "新建",
    update: "更新",
    link: "关联",
    skip: "跳过",
    conflict: "冲突",
  }[action];
}

function actionTone(action: NovelImportAction): string {
  return {
    create: "ok",
    update: "info",
    link: "muted",
    skip: "muted",
    conflict: "warn",
  }[action];
}
