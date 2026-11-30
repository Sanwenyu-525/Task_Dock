//! 右栏：文档阅读、索引诊断与关联来源追踪。
//!
//! - 元信息：来源路径、mime、大小、哈希、更新时间；
//! - 索引诊断：状态、失败原因、分块数、索引时间、检索分块定位；
//! - 关联：任务/项目/笔记/会话/工作流/文件的既有关联与移除，新增走搜索选择器；
//! - 重建索引、删除（仅索引/受管副本，原文件保留）。

import { Link2, RefreshCw, Trash2, X } from "lucide-react";
import { EmptyState, StatusBadge } from "../../ui";
import type {
  KnowledgeBase,
  KnowledgeDocumentDetail,
  KnowledgeLink,
} from "../../../lib/bridge";
import {
  formatSize,
  linkKindLabel,
  modeLabel,
  sourceLabel,
  statusTone,
  type Translator,
} from "./shared";
import LinkPickerField from "./LinkPickerField";
import { formatCapabilityTime } from "../formatTime";

interface DocDetailColumnProps {
  t: Translator;
  doc: KnowledgeDocumentDetail | null;
  base: KnowledgeBase | null;
  projectId: string | null;
  busy: boolean;
  lastHitOffset: number | null;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onClose: () => void;
  onReindex: () => void;
  onDelete: () => void;
  onRemoveLink: (linkId: string) => void;
  onAddLink: (kind: KnowledgeLink["targetKind"], targetId: string, label: string) => void;
}

export default function DocDetailColumn({
  t,
  doc,
  base,
  projectId,
  busy,
  lastHitOffset,
  collapsed,
  onToggleCollapse,
  onClose,
  onReindex,
  onDelete,
  onRemoveLink,
  onAddLink,
}: DocDetailColumnProps) {
  if (!doc) {
    return (
      <div className="cap-col">
        <div className="cap-col-head">
          <span>{t("cap.doc.detailTitle")}</span>
        </div>
        <EmptyState title={t("cap.doc.select")} hint={t("cap.doc.selectHint")} />
      </div>
    );
  }

  return (
    <div className={`cap-col kb-detail${collapsed ? " collapsed" : ""}`}>
      <div className="cap-col-head">
        <span className="cap-ellipsis">{doc.title}</span>
        <span className="cap-inline">
          <button
            type="button"
            className="icon-btn sm"
            aria-label={collapsed ? t("cap.kb.expand") : t("cap.kb.collapse")}
            onClick={onToggleCollapse}
          >
            {collapsed ? "›" : "‹"}
          </button>
          <button
            type="button"
            className="icon-btn sm"
            aria-label={t("common.close")}
            onClick={onClose}
          >
            <X size={13} />
          </button>
        </span>
      </div>

      <div className="cap-detail">
        <div className="cap-card">
          <div className="cap-card-title">
            <StatusBadge tone={statusTone(doc.status)} size="sm">
              {t(`cap.doc.status.${doc.status}` as "cap.doc.status.indexed")}
            </StatusBadge>
            <span className="cap-ellipsis">{doc.title}</span>
          </div>
          <dl className="cap-kv">
            <dt>{t("cap.doc.sourceTitle")}</dt>
            <dd data-tip={doc.sourcePath ?? undefined}>
              {sourceLabel(t, doc.sourceKind)} · {doc.sourcePath ?? t("cap.doc.inline")}
            </dd>
            <dt>{t("cap.doc.modeTitle")}</dt>
            <dd>{modeLabel(t, doc.sourceMode)}</dd>
            <dt>{t("cap.kb.detail.mime")}</dt>
            <dd>{doc.mime || "—"}</dd>
            <dt>{t("cap.doc.size")}</dt>
            <dd>{formatSize(doc.sizeBytes)}</dd>
            <dt>{t("cap.kb.detail.hash")}</dt>
            <dd className="kb-hash">{doc.contentHash || "—"}</dd>
            <dt>{t("cap.kb.detail.updatedAt")}</dt>
            <dd>{formatCapabilityTime(doc.updatedAt)}</dd>
            {base ? (
              <>
                <dt>{t("cap.kb.binding")}</dt>
                <dd>
                  {t(`cap.kb.kind.${base.kind}` as "cap.kb.kind.personal")}
                  {base.projectId ? ` · ${base.projectId}` : ""}
                </dd>
              </>
            ) : null}
          </dl>
          <div className="cap-inline">
            <button type="button" className="btn xs" disabled={busy} onClick={onReindex}>
              <RefreshCw size={12} aria-hidden="true" /> {t("cap.doc.reindex")}
            </button>
            <button type="button" className="btn xs" onClick={onDelete}>
              <Trash2 size={12} aria-hidden="true" /> {t("cap.delete")}
            </button>
          </div>
        </div>

        <div className="cap-card">
          <div className="cap-card-title">{t("cap.kb.detail.diagnostics")}</div>
          <dl className="cap-kv">
            <dt>{t("cap.doc.chunks")}</dt>
            <dd>{doc.chunkCount}</dd>
            <dt>{t("cap.doc.indexedAt")}</dt>
            <dd>{formatCapabilityTime(doc.indexedAt)}</dd>
          </dl>
          <p className="cap-muted">
            {lastHitOffset !== null
              ? t("cap.kb.detail.chunkLocate", { offset: lastHitOffset })
              : t("cap.kb.detail.noChunkLocate")}
          </p>
          {doc.error ? (
            <p className="cap-danger" role="alert">
              {doc.error}
            </p>
          ) : null}
        </div>

        <div className="cap-card">
          <div className="cap-card-title">{t("cap.doc.content")}</div>
          <pre className="cap-content">{doc.content || t("cap.doc.noContent")}</pre>
          {doc.truncated ? <span className="cap-muted">{t("cap.doc.contentTruncated")}</span> : null}
        </div>

        <div className="cap-card">
          <div className="cap-card-title">
            <Link2 size={12} aria-hidden="true" /> {t("cap.doc.links")}
          </div>
          {doc.links.length === 0 ? (
            <p className="cap-muted">{t("cap.doc.selectHint")}</p>
          ) : (
            <div className="kb-link-list">
              {doc.links.map((link) => (
                <div key={link.id} className="cap-inline">
                  <span className="cap-muted">
                    {linkKindLabel(t, link.targetKind)}
                    {link.label ? ` · ${link.label}` : ""}
                  </span>
                  <button
                    type="button"
                    className="icon-btn sm"
                    aria-label={t("cap.doc.removeLink")}
                    onClick={() => onRemoveLink(link.id)}
                  >
                    <X size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}
          <LinkPickerField t={t} projectId={projectId} disabled={busy} onAdd={onAddLink} />
        </div>
      </div>
    </div>
  );
}
