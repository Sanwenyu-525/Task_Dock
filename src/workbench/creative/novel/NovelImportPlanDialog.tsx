//! 导入计划对话框：统计、逐节动作与冲突预警。
//! 计划在 10 分钟内有效；应用前后端重算全部源文件哈希，页面停留不会导致脏写。

import { AlertCircle, ArrowRight, CheckCircle2, ShieldAlert } from "lucide-react";
import Spinner from "../../../components/ui/Spinner";
import { useEffect, useRef, useState } from "react";

import { Dialog } from "../../../components/ui";
import type { NovelImportAction, NovelImportPlan } from "../../../lib/bridge";

export interface NovelImportPlanDialogProps {
  plan: NovelImportPlan | null;
  targetVolumeTitle?: string;
  busy: boolean;
  error: string | null;
  outcomeUnknown?: boolean;
  onClose: () => void;
  onApply: () => void;
}

export function NovelImportPlanDialog({
  plan,
  targetVolumeTitle,
  busy,
  error,
  outcomeUnknown = false,
  onClose,
  onApply,
}: NovelImportPlanDialogProps) {
  const [paging, setPaging] = useState({ planId: "", page: 0 });
  const itemsRef = useRef<HTMLDivElement>(null);
  const actionable = plan ? plan.summary.create + plan.summary.update + plan.summary.link : 0;
  const conflicts = plan?.summary.conflict ?? 0;
  const hasChanges = actionable + conflicts > 0;
  const expiry = Date.parse(plan?.expiresAt ?? "");
  const [, tick] = useState(0);
  useEffect(() => {
    if (!plan || !hasChanges || !Number.isFinite(expiry) || expiry <= Date.now()) return;
    // The normal backend TTL is ten minutes. A timer updates an otherwise
    // idle preview, while the apply hook independently checks actual time.
    const timer = window.setTimeout(() => tick(value=>value+1), Math.min(expiry-Date.now()+1, 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [plan?.planId, expiry, hasChanges]);
  const expired = hasChanges && Number.isFinite(expiry) && Date.now() >= expiry;
  const blocked = hasChanges && !outcomeUnknown && (expired || Boolean(error));
  const confirmLabel = actionable > 0 ? `开始导入（${actionable}）` : `登记冲突（${conflicts}）`;
  /** 计划上限 2 万节；每页只渲染 200 项，全部跳过原因仍可逐页查看。 */
  const pageCount = Math.max(1, Math.ceil((plan?.items.length ?? 0) / 200));
  const page = paging.planId === plan?.planId ? Math.min(paging.page, pageCount - 1) : 0;
  const visibleItems = plan?.items.slice(page * 200, (page + 1) * 200) ?? [];
  const showPage = (next: number) => {
    setPaging({ planId: plan?.planId ?? "", page: next });
    if (itemsRef.current) itemsRef.current.scrollTop = 0;
  };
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
              {blocked ? "需重新预览" : outcomeUnknown ? "仅核对原计划" : hasChanges ? "导入计划在预览后 10 分钟内有效" : "无需应用导入计划"}
            </span>
            <span className="novel-sources-foot-actions">
              <button
                type="button"
                className="ws-btn ws-btn-primary"
                disabled={busy}
                onClick={hasChanges && !blocked ? onApply : onClose}
              >
                {busy ? <Spinner size={12} aria-hidden="true" />
                  : hasChanges && !blocked ? <ArrowRight size={12} aria-hidden="true" /> : <CheckCircle2 size={12} aria-hidden="true" />}
                {busy ? "正在应用…" : blocked ? "返回重新预览" : outcomeUnknown ? "核对／重试原操作" : hasChanges ? confirmLabel : "完成预览"}
              </button>
              {hasChanges && !blocked && (
                <button type="button" className="ws-btn ws-btn-quiet" disabled={busy} onClick={onClose}>
                  {outcomeUnknown ? "暂不处理" : "取消"}
                </button>
              )}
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
          {outcomeUnknown && <p className="ws-meta">仅使用原导入计划核对提交结果：若已提交读取原回执；若未提交，由后端核对原计划是否仍有效。不另建计划。</p>}
          {(error || (expired && !outcomeUnknown)) && (
            <div className="novel-sources-error" role="alert">
              <AlertCircle size={13} aria-hidden="true" /> {error ?? "导入计划已过期，请返回选择后重新预览。"}
            </div>
          )}
          {!hasChanges && (
            <div className="novel-sources-archive" role="status">
              <CheckCircle2 size={13} aria-hidden="true" />
              无需导入：本次没有需要应用的项目，预览尚未写入正文或来源关联。
            </div>
          )}
          {plan.summary.conflict > 0 && (
            <div className="novel-sources-archive" role="status">
              <ShieldAlert size={13} aria-hidden="true" />
              双方都改过的分节不会写入正文；应用后进入「冲突」，可保留本地、采用来源或解除关联。
            </div>
          )}
          <div className="novel-import-items" role="list" aria-label="逐项导入计划" ref={itemsRef}>
            {visibleItems.map((item) => {
              const withinBatch = item.matchKind === "duplicate_source_content";
              const duplicate = withinBatch || item.matchKind === "duplicate_content";
              const itemClass = duplicate ? "novel-import-item" : `novel-import-item is-${item.action}`;
              return (
                <div key={item.key} className={itemClass} role="listitem">
                  <span className={`novel-sources-badge is-${actionTone(item.action)}`}>
                    {actionLabel(item.action)}
                  </span>
                  <span className="novel-import-item-copy">
                    <strong title={item.title}>{item.title}</strong>
                    <span className="ws-meta">
                      {item.relativePath} · {item.charCount} 字
                    </span>
                    {item.chapterTitle && (
                      <span className="novel-import-reason">
                        {withinBatch ? "本批保留" : "已有章节"}「{item.chapterTitle}」
                      </span>
                    )}
                    {item.reason && <span className="novel-import-reason">{item.reason}</span>}
                  </span>
                </div>
              );
            })}
          </div>
          {pageCount > 1 && (
            <nav className="novel-sources-foot" aria-label="导入预览分页">
              <span className="novel-sources-foot-meta" role="status">
                第 {page + 1} / {pageCount} 页 · 正在查看 {page * 200 + 1}–{page * 200 + visibleItems.length} / {plan.items.length} 项
              </span>
              <span className="novel-sources-foot-actions">
                <button type="button" className="ws-btn ws-btn-quiet" disabled={page === 0} onClick={() => showPage(page - 1)}>
                  上一页
                </button>
                <button type="button" className="ws-btn ws-btn-quiet" disabled={page === pageCount - 1} onClick={() => showPage(page + 1)}>
                  下一页
                </button>
              </span>
            </nav>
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
