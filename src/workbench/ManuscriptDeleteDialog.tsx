//! 正文模块「删除章节 / 删除卷」确认对话框（2026-11-29 从 `NovelManuscriptPanel` 拆出）。
//!
//! 拆分理由：面板已超过 800 行治理线，删除影响面渲染是一个自包含、无业务写入的纯展示块；
//! 抽出后主面板只保留状态与写入编排，影响面文案仍由 Rust `novelChapterDeleteImpact` /
//! `novelVolumeDeleteImpact` 的真实计数驱动（不编造任何数字）。
//!
//! 边界：本组件不调用 IPC、不做保存决策；「保存后删除 / 丢弃草稿并删除」的差异由父级
//! `onConfirm(discardDraft)` 处理，未知影响（loading/error）时确认按钮保持禁用。

import { AlertCircle, Loader2 } from "lucide-react";

import { Dialog } from "../components/ui";
import type { NovelDeleteImpact } from "../lib/bridge";

export interface ManuscriptDeleteDialogInfo {
  kind: "chapter" | "volume";
  title: string;
  /** 当前章是否有未保存草稿（只有当前章可能为 true）。 */
  dirty: boolean;
}

export interface ManuscriptDeleteDialogProps {
  info: ManuscriptDeleteDialogInfo;
  impact: NovelDeleteImpact | null;
  impactState: "idle" | "loading" | "ready" | "error";
  error: string | null;
  busy: boolean;
  /** 父级统一的禁用条件：归档 / 忙 / 读取章节中 / 影响未知。 */
  blocked: boolean;
  onClose: () => void;
  onConfirm: (discardDraft: boolean) => void;
  onReloadImpact: () => void;
}

export function ManuscriptDeleteDialog({
  info,
  impact,
  impactState,
  error,
  busy,
  blocked,
  onClose,
  onConfirm,
  onReloadImpact,
}: ManuscriptDeleteDialogProps) {
  const confirmButton = (
    <button
      key="confirm"
      type="button"
      className="ws-btn ws-btn-danger"
      disabled={blocked}
      onClick={() => onConfirm(false)}
    >
      {busy ? (
        <>
          <Loader2 size={11} className="ws-spin" /> 删除中…
        </>
      ) : info.dirty ? (
        "保存正文并更新影响"
      ) : (
        "删除"
      )}
    </button>
  );
  return (
    <Dialog
      open
      title={info.kind === "chapter" ? "删除章节" : "删除卷"}
      onClose={onClose}
      dismissOnScrim={false}
      size="sm"
      ariaLabel={info.kind === "chapter" ? "确认删除章节" : "确认删除卷"}
      footer={
        <>
          {info.dirty && confirmButton}
          <button type="button" className="ws-btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          {info.dirty && (
            <button
              type="button"
              className="ws-btn ws-btn-danger"
              disabled={blocked}
              onClick={() => onConfirm(true)}
            >
              丢弃草稿并删除
            </button>
          )}
          {!info.dirty && confirmButton}
        </>
      }
    >
      <p>
        确定删除{info.kind === "chapter" ? "章节" : "卷"}「{info.title}」？
      </p>

      {impactState === "loading" && (
        <div className="ws-state" data-tone="muted">
          <Loader2 size={12} className="ws-spin" /> 正在查询删除影响…
        </div>
      )}

      {impactState === "error" && (
        <div className="ws-notice" data-tone="error" role="alert">
          <AlertCircle size={13} />
          <span>删除影响查询失败；请重新查询后再决定是否删除。</span>
          <button type="button" className="ws-btn" onClick={onReloadImpact}>
            重新查询影响
          </button>
        </div>
      )}

      {impactState === "ready" && impact && (
        <div className="msx-delete-impact">
          <ul className="msx-delete-impact-facts">
            {info.kind === "volume" ? (
              <>
                <li>卷内章节：{impact.chapterCount} 章</li>
                <li>已保存正文总字数：{impact.wordCount} 字</li>
              </>
            ) : (
              <li>本章正文：{impact.wordCount} 字</li>
            )}
            <li>未保存草稿：{info.dirty ? "有" : "无"}</li>
            {(impact.weakInvalid.pendingBetaFeedback ?? 0) > 0 && (
              <li>有 {impact.weakInvalid.pendingBetaFeedback} 条章级试读反馈尚未转为审校问题。删除后仍能查看读者原话，但无法再按原章转换。</li>
            )}
          </ul>

          <section className="msx-delete-impact-group" aria-label="永久删除">
            <h4 className="msx-delete-impact-title">永久删除</h4>
            <ul className="msx-delete-impact-list">
              <li>
                版本快照：{impact.cascade.revisions} 个（{impact.cascade.revisionWordCount} 字）
              </li>
              <li>场景：{impact.cascade.scenes} 个</li>
              <li>场景关联：{impact.cascade.sceneLinks} 条</li>
              <li>叙事呈现：{impact.cascade.presentations} 条</li>
              <li>人物引用：{impact.cascade.entityRefsCharacter} 条</li>
              <li>世界观引用：{impact.cascade.entityRefsWorldview} 条</li>
              <li>实体引用合计：{impact.cascade.entityRefs} 条</li>
            </ul>
          </section>

          <section className="msx-delete-impact-group" aria-label="解除引用，保留记录">
            <h4 className="msx-delete-impact-title">解除引用，保留记录</h4>
            <ul className="msx-delete-impact-list">
              <li>审校问题：{impact.nulled.reviewIssues} 条</li>
              <li>审校轮次：{impact.nulled.reviewRounds} 轮</li>
              <li>弧光节点：{impact.nulled.arcNodes} 个</li>
              <li>关系阶段：{impact.nulled.relationStages} 个</li>
              <li>大纲节点：{impact.nulled.outlineNodes} 个</li>
              <li>主线状态历史：{impact.nulled.threadStatusHistory} 条</li>
              <li>连续性 Finding 作用域：{impact.nulled.continuityFindingScopes} 个</li>
            </ul>
          </section>

          <section className="msx-delete-impact-group" aria-label="保留但引用失效">
            <h4 className="msx-delete-impact-title">保留但引用失效</h4>
            <ul className="msx-delete-impact-list">
              <li>
                StoryThread 弱引用：{impact.weakInvalid.storyThreadLinks} 条（章节关联{" "}
                {impact.weakInvalid.storyThreadLinkChapters} / 场景关联{" "}
                {impact.weakInvalid.storyThreadLinkScenes}）
              </li>
              <li>连续性 Finding 目标：{impact.weakInvalid.continuityFindingTargets} 个</li>
              <li>连续性证据：{impact.weakInvalid.continuityEvidence} 条</li>
              <li>连续性运行记录：{impact.weakInvalid.continuityRuns} 次</li>
              {(impact.weakInvalid.chapterResearch ?? 0) > 0 &&
                <li>正文调研记录：{impact.weakInvalid.chapterResearch} 条，仍可在本书调研记录回看</li>}
              {(impact.weakInvalid.objectResearchPreserved ?? 0) > 0 &&
                <li>场景调研记录：{impact.weakInvalid.objectResearchPreserved} 条，仍可在场景调研历史回看</li>}
              <li>
                时间线事件：{impact.preserved.timelineEvents} 个（关联{" "}
                {impact.preserved.timelineEventLinks} 条）；事件本体与关联保留，只是失去本章呈现
              </li>
            </ul>
          </section>
        </div>
      )}

      {info.kind === "volume" ? (
        <p className="ws-novel-delete-warning">
          删除卷会级联删除该卷全部章节和正文，删除后不可通过普通撤销恢复。
        </p>
      ) : (
        <p className="ws-novel-delete-warning">删除会移除当前章节及其版本快照，无法撤销。</p>
      )}
      {info.dirty && (
        <p className="ws-novel-delete-warning">
          「保存正文并更新影响」会保存最新草稿，重新预览后再确认删除。「丢弃草稿并删除」会放弃未保存修改。
        </p>
      )}
      {error && (
        <div className="ws-notice" data-tone="error" role="alert">
          <AlertCircle size={13} />
          <span>{error}</span>
        </div>
      )}
    </Dialog>
  );
}
