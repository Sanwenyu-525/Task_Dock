import { useState } from "react";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { ConfirmDialog, Dialog } from "../../../components/ui";
import type { ManuscriptRecoveryMeta } from "./manuscriptRecoveryIpc";
import type { ManuscriptRecoveryController } from "./useManuscriptRecovery";
import "./manuscriptRecovery.css";

interface Props {
  recovery: ManuscriptRecoveryController;
  archived: boolean;
  chapterTitle: string;
  inert?: boolean;
}

function timestamp(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "时间未知" : date.toLocaleString("zh-CN", { hour12: false });
}

/** 与主编辑区字数口径一致：非空白字符数；只用于对比列的派生显示。 */
function wordCount(text: string) {
  let count = 0;
  for (const ch of text) {
    if (!/\p{White_Space}/u.test(ch)) count += 1;
  }
  return count;
}

/** 候选始终先预览；关闭只收起，不清理其他会话的恢复内容。 */
export function ManuscriptRecovery({ recovery: r, archived, chapterTitle, inert }: Props) {
  const [open, setOpen] = useState(false);
  const [discardTarget, setDiscardTarget] = useState<ManuscriptRecoveryMeta | null>(null);
  const preview = r.preview;
  const conflictReview = preview !== null && preview.record === null;
  const sameContent = preview !== null && preview.content === preview.current.content;
  const readingList = r.listStatus === "loading";
  const listReady = r.listStatus === "ready";
  const noticeError = r.checkpointError || r.error || r.listError;
  const close = () => { if (!r.busy) { setOpen(false); setDiscardTarget(null); r.close(); } };
  return <>
    {(r.items.length > 0 || noticeError || r.retainedNotice) && <div className="ws-notice" data-tone={noticeError ? "error" : "info"} inert={inert}>
      <span role={noticeError ? "alert" : "status"}>
        {r.checkpointError ?? r.error ?? r.listError ?? r.retainedNotice?.message ?? (readingList
          ? "正在重新读取本章恢复稿…" : `本章有 ${r.items.length} 份恢复副本，可先查看再决定是否恢复。`)}
      </span>
      <div className="ws-resource-toolbar">
        {(!r.retainedNotice || r.items.length > 0 || noticeError) && <button type="button" className="ws-btn" disabled={r.busy} onClick={() => setOpen(true)}>查看恢复稿</button>}
        {r.checkpointError && !archived && <button type="button" className="ws-btn" onClick={r.retryCheckpoint}>重试保护草稿</button>}
        {(r.error || r.listError || r.retainedNotice) && <button type="button" className="ws-btn" disabled={r.busy || readingList} onClick={() => void r.refresh()}>重新读取恢复稿</button>}
      </div>
    </div>}
    <Dialog open={open || preview !== null} onClose={close} title={`${chapterTitle} · ${conflictReview ? "审阅正文冲突" : "恢复正文"}`} ariaLabel={conflictReview ? "审阅正文冲突" : "恢复正文"} size="lg" dismissOnScrim={false} panelClassName="manuscript-recovery-dialog"
      footer={<>
        {preview && <button type="button" className="btn primary" disabled={archived || r.busy || preview.record?.ownerActive || (!!preview.record && !listReady)}
          onClick={() => { void r.apply().then(applied => { if (applied) setOpen(false); }); }}>{conflictReview ? "保存已审阅的我的版本" : sameContent ? "确认清理相同恢复稿" : "采用已审阅的恢复稿"}</button>}
        <button type="button" className="btn" disabled={r.busy} onClick={close}>稍后处理</button>
      </>}>
      <p className="novel-meta manuscript-recovery-intro">{conflictReview ? "请核对下面的最新正式稿与我的版本。确认后只会按已审阅的正式稿版本保存；正式稿再次变化会停止保存。" : "恢复副本保存在本机。请核对下面的正式稿与恢复稿，明确采用后才会进入编辑器并按当前正式稿版本安全保存。"}</p>
      {archived && <p className="novel-meta">项目已归档：可以预览，恢复为进行中后才能采用或丢弃。</p>}
      {r.error && <p className="novel-load-error" role="alert">{r.error}</p>}
      {r.listError && <p className="novel-load-error" role="alert">{r.listError}</p>}
      {r.busy && <p className="novel-meta" role="status">正在读取或处理恢复副本…</p>}
      {readingList && <p className="novel-meta" role="status">正在读取恢复稿列表…</p>}
      {!conflictReview && <div className="manuscript-recovery-actions">
        <button type="button" className="novel-btn-ghost" disabled={r.busy || readingList} onClick={() => void r.refresh()}>重新读取恢复稿列表</button>
      </div>}
      {!listReady && r.items.length > 0 && <p className="novel-meta">以下为上次读取的候选；重新读取成功后方可预览。</p>}
      {!preview && !r.busy && listReady && !r.error && r.items.length === 0 && <p className="novel-meta">当前没有可读取的恢复稿。</p>}
      <ul className="manuscript-recovery-list" aria-label="本章恢复稿">
        {r.items.map(item => {
          const currentItem = preview?.record?.id === item.id;
          return <li key={item.id} aria-current={currentItem ? "true" : undefined}>
            <div className="manuscript-recovery-candidate">
              <strong className="manuscript-recovery-candidate-title">恢复稿 · {timestamp(item.updatedAt)}</strong>
              <span className="novel-meta manuscript-recovery-candidate-meta">记录 {item.id.slice(0, 8)} · 第 {item.sequence} 次保护</span>
              {item.ownerActive && <p className="novel-meta">另一编辑器正在使用此草稿，当前只能查看。</p>}
            </div>
            <button type="button" className="novel-btn-ghost" disabled={r.busy || !listReady} onClick={() => void r.review(item)}>
              {currentItem ? "正在预览" : "预览恢复稿"}
            </button>
          </li>;
        })}
      </ul>
      {preview && <div className="manuscript-recovery-preview">
        {sameContent && <p className="manuscript-recovery-banner" data-tone="success" role="status">
          <CheckCircle2 size={14} aria-hidden="true" />
          <span>{conflictReview ? "审阅时两稿相同。确认时会再核对正式稿，不会重复写入正文。" : "两稿相同，正式正文已经保存。确认只清理这一份恢复副本，不会再次写入正文。"}</span>
        </p>}
        {!sameContent && preview.baseSha256 !== preview.current.contentSha256 && <p className="manuscript-recovery-banner" data-tone="warning" role="status">
          <AlertTriangle size={14} aria-hidden="true" />
          <span>正式稿在这份草稿之后有变化。请对照两份内容，再决定是否采用恢复稿。</span>
        </p>}
        {preview.record?.ownerActive && <p className="novel-meta">另一编辑器仍在编辑此恢复稿，当前不能采用或丢弃。</p>}
        <div className="manuscript-recovery-comparison">
          <label className="novel-field manuscript-recovery-column">
            <span className="manuscript-recovery-column-head">
              <span className="manuscript-recovery-column-title">当前正式稿 · {timestamp(preview.current.updatedAt)}</span>
              <span className="manuscript-recovery-column-count">{wordCount(preview.current.content)} 字</span>
            </span>
            <textarea className="novel-textarea manuscript-recovery-textarea" rows={8} readOnly value={preview.current.content} />
          </label>
          <label className="novel-field manuscript-recovery-column">
            <span className="manuscript-recovery-column-head">
              <span className="manuscript-recovery-column-title">{preview.record ? `恢复稿 · ${timestamp(preview.record.updatedAt)}` : "当前编辑器保留的草稿"}</span>
              <span className="manuscript-recovery-column-count">{wordCount(preview.content)} 字</span>
            </span>
            <textarea className="novel-textarea manuscript-recovery-textarea" rows={8} readOnly value={preview.content} />
          </label>
        </div>
        <p className="novel-meta manuscript-recovery-note">采用前必须保留好编辑器里原有的未保存修改。若正式稿再次变化，保存会停止并要求重新审阅。</p>
        <div className="manuscript-recovery-actions">
          <button type="button" className="novel-btn-ghost" disabled={r.busy || (!!preview.record && !listReady)} onClick={() => void r.review(preview.record ?? undefined)}>重新审阅最新正式稿</button>
          {preview.record && <button type="button" className="novel-btn-ghost is-danger manuscript-recovery-discard" disabled={archived || r.busy || !listReady || preview.record.ownerActive}
            onClick={() => setDiscardTarget(preview.record)}>丢弃这份恢复稿</button>}
        </div>
      </div>}
    </Dialog>
    <ConfirmDialog open={discardTarget !== null} title="丢弃这份恢复稿？" danger busy={r.busy}
      detail={discardTarget && `只删除 ${timestamp(discardTarget.updatedAt)} 的恢复稿（记录 ${discardTarget.id.slice(0, 8)}，第 ${discardTarget.sequence} 次保护），不改变正式正文；丢弃后无法从此处恢复。`}
      confirmLabel="确认丢弃恢复稿" onCancel={() => { if (!r.busy) setDiscardTarget(null); }}
      onConfirm={() => { if (discardTarget) void r.discard(discardTarget).then(() => setDiscardTarget(null)); }} />
  </>;
}
