//! 右栏：文档工作区（内容预览 / 索引诊断 / 关联资源）。
//!
//! - 只有存在选中文档时才由父级渲染本列；无文档不保留空详情列；
//! - 加载中与失败不展示上一篇正文；失败提供重试，关闭详情由父级使旧请求失效；
//! - 内容预览消费数据库正文（KnowledgeDocumentReader），不读磁盘；
//! - 索引诊断展示真实元信息与分块（KnowledgeChunkList，按需加载）；
//! - 关联继续复用 LinkPickerField，不提供手输内部 ID。

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, Link2, RefreshCw, Trash2, X } from "lucide-react";
import { EmptyState, SectionTabs, StatusBadge } from "../../ui";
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
import KnowledgeDocumentReader from "./KnowledgeDocumentReader";
import KnowledgeChunkList from "./KnowledgeChunkList";
import { formatCapabilityTime } from "../formatTime";
import SourceDiagnostics, { SourceAlert, type SourceDiagnosticsProps } from "./SourceDiagnostics";

export type KnowledgeDetailTab = "content" | "diagnostics" | "links";

interface DocDetailColumnProps {
  t: Translator;
  doc: KnowledgeDocumentDetail | null;
  loading: boolean;
  error: string | null;
  base: KnowledgeBase | null;
  projectId: string | null;
  projects?: ReadonlyArray<{ id: string; name: string }>;
  docBusy: boolean;
  linksBusy: boolean;
  lastHitOffset: number | null;
  onClose: () => void;
  onBackToList: () => void;
  onRetry: () => void;
  onReindex: () => void;
  onDelete: () => void;
  onRemoveLink: (linkId: string) => void;
  onAddLink: (kind: KnowledgeLink["targetKind"], targetId: string, label: string) => Promise<boolean>;
  onNotice?: (message: string) => void;
  source?: Omit<SourceDiagnosticsProps, "t" | "doc" | "disabled">;
  diagnosticsRequest?: number;
}

const TAB_LABEL_KEY: Record<
  KnowledgeDetailTab,
  "cap.kb.detail.tab.content" | "cap.kb.detail.tab.diagnostics" | "cap.kb.detail.tab.links"
> = {
  content: "cap.kb.detail.tab.content",
  diagnostics: "cap.kb.detail.tab.diagnostics",
  links: "cap.kb.detail.tab.links",
};

export default function DocDetailColumn({
  t,
  doc,
  loading,
  error,
  base,
  projectId,
  projects = [],
  docBusy,
  linksBusy,
  lastHitOffset,
  onClose,
  onBackToList,
  onRetry,
  onReindex,
  onDelete,
  onRemoveLink,
  onAddLink,
  onNotice,
  source,
  diagnosticsRequest = 0,
}: DocDetailColumnProps) {
  const tabIdPrefix = useId();
  const consumedDiagnosticsRequest = useRef(0);
  const [tabSelection, setTabSelection] = useState<{ docId: string | undefined; tab: KnowledgeDetailTab }>({
    docId: doc?.id, tab: "content",
  });
  const tab = tabSelection.docId === doc?.id ? tabSelection.tab : "content";
  const [linkNames, setLinkNames] = useState<Record<string, string>>({});
  const cacheLinkNames = useCallback((kind: KnowledgeLink["targetKind"], options: ReadonlyArray<{ value: string; label: string }>) => {
    setLinkNames((current) => ({
      ...Object.fromEntries(Object.entries(current).filter(([key]) => !key.startsWith(`${kind}:`))),
      ...Object.fromEntries(options.map((option) => [`${kind}:${option.value}`, option.label])),
    }));
  }, []);

  // 文档身份变化的首帧即使用内容 Tab，提交时清理选择与名称缓存，
  // 避免短暂挂载旧 Tab，也避免多发一次候选读取。
  useLayoutEffect(() => {
    setTabSelection({ docId: doc?.id, tab: "content" });
    setLinkNames({});
  }, [doc?.id]);

  useEffect(() => {
    if (diagnosticsRequest > 0 && diagnosticsRequest !== consumedDiagnosticsRequest.current) {
      setTabSelection({ docId: doc?.id, tab: "diagnostics" });
    }
    consumedDiagnosticsRequest.current = diagnosticsRequest;
  }, [diagnosticsRequest, doc?.id]);

  const stable = !!doc && !loading && !error;
  const actionsDisabled = !stable || docBusy || !!source?.checking;

  return (
    <div className="cap-col kb-detail">
      <div className="cap-col-head kb-head">
        <button
          type="button"
          className="btn xs kb-back"
          aria-label={t("cap.kb.backToList")}
          data-tip={t("cap.kb.backToList")}
          onClick={onBackToList}
        >
          <ArrowLeft size={12} aria-hidden="true" />
          <span className="kb-back-label">{t("cap.kb.backToList")}</span>
        </button>
        <span className="cap-ellipsis">{doc?.title ?? t("cap.doc.detailTitle")}</span>
        <span className="cap-inline">
          {stable ? (
            <>
              <button
                type="button"
                className="icon-btn sm"
                aria-label={t("cap.doc.reindex")}
                data-tip={t("cap.doc.reindex")}
                disabled={actionsDisabled}
                onClick={onReindex}
              >
                <RefreshCw size={12} />
              </button>
              <button
                type="button"
                className="icon-btn sm"
                aria-label={t("cap.delete")}
                data-tip={t("cap.delete")}
                disabled={actionsDisabled}
                onClick={() => {
                  if (!stable) return;
                  onDelete();
                }}
              >
                <Trash2 size={12} />
              </button>
            </>
          ) : null}
          <button
            type="button"
            className="icon-btn sm"
            aria-label={t("common.close")}
            data-tip={t("common.close")}
            onClick={onClose}
          >
            <X size={13} />
          </button>
        </span>
      </div>

      {loading ? (
        <EmptyState role="status" title={t("cap.kb.loading")} />
      ) : error ? (
        <EmptyState
          role="alert"
          title={t("cap.kb.detailLoadError")}
          hint={error}
          action={
            <div className="cap-inline">
              <button type="button" className="btn sm" onClick={onRetry}>
                {t("common.retry")}
              </button>
              <button type="button" className="btn sm" onClick={onBackToList}>
                {t("cap.kb.backToList")}
              </button>
            </div>
          }
        />
      ) : doc ? (
        <>
          <div className="kb-detail-meta">
            <StatusBadge tone={statusTone(doc.status)} size="sm">
              {t(`cap.doc.status.${doc.status}` as "cap.doc.status.indexed")}
            </StatusBadge>
            <span className="cap-muted">
              {sourceLabel(t, doc.sourceKind)} · {modeLabel(t, doc.sourceMode)}
            </span>
            <span className="cap-muted">{doc.mime || "—"}</span>
          </div>

          {source?.check && ["changed", "missing", "inaccessible", "unsupported"].includes(source.check.status) && tab !== "diagnostics" ? (
            <div className="kb-source-notice">
              <SourceAlert t={t} check={source.check} />
              <button type="button" className="btn xs" onClick={() => setTabSelection({ docId: doc.id, tab: "diagnostics" })}>
                {t("cap.kb.sourceHealth.openDiagnostics")}
              </button>
            </div>
          ) : null}

          <SectionTabs
            items={(Object.keys(TAB_LABEL_KEY) as KnowledgeDetailTab[]).map((item) => ({
              id: item, label: t(TAB_LABEL_KEY[item]),
            }))}
            activeId={tab}
            onChange={(item) => setTabSelection({ docId: doc.id, tab: item })}
            aria-label={t("cap.doc.detailTitle")}
            idPrefix={tabIdPrefix}
            size="sm"
            className="kb-detail-tabs"
          />

          <div
            className="kb-detail-body"
            role="tabpanel"
            id={`${tabIdPrefix}-panel-${tab}`}
            aria-labelledby={`${tabIdPrefix}-tab-${tab}`}
          >
            {tab === "content" ? (
              <KnowledgeDocumentReader doc={doc} onNotice={onNotice} />
            ) : null}

            {tab === "diagnostics" ? (
              <div className="cap-detail kb-detail-diagnostics">
                {source ? <SourceDiagnostics t={t} doc={doc} {...source} disabled={docBusy} /> : null}
                <div className="cap-card">
                  <div className="cap-card-title">{t("cap.kb.detail.diagnostics")}</div>
                  <dl className="cap-kv">
                    <dt>{t("cap.doc.chunks")}</dt>
                    <dd>{doc.chunkCount}</dd>
                    {!source ? <><dt>{t("cap.doc.indexedAt")}</dt><dd>{formatCapabilityTime(doc.indexedAt)}</dd></> : null}
                    <dt>{t("cap.kb.detail.updatedAt")}</dt>
                    <dd>{formatCapabilityTime(doc.updatedAt)}</dd>
                    <dt>{t("cap.doc.size")}</dt>
                    <dd>{formatSize(doc.sizeBytes)}</dd>
                    {!source ? <>
                      <dt>{t("cap.kb.detail.hash")}</dt><dd className="kb-hash">{doc.contentHash || "—"}</dd>
                      <dt>{t("cap.doc.sourceTitle")}</dt><dd data-tip={doc.sourcePath ?? undefined}>{doc.sourcePath ?? t("cap.doc.inline")}</dd>
                    </> : null}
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
                  <div className="cap-card-title">{t("cap.kb.detail.chunks")}</div>
                  <KnowledgeChunkList
                    key={`${doc.id}:${doc.contentHash}:${doc.indexedAt}`}
                    docId={doc.id}
                    projectId={projectId}
                    lastHitOffset={lastHitOffset}
                  />
                </div>
              </div>
            ) : null}

            {tab === "links" ? (
              <div className="cap-detail kb-detail-links">
                <div className="cap-card">
                  <div className="cap-card-title">
                    <Link2 size={12} aria-hidden="true" /> {t("cap.doc.links")}
                  </div>
                  {doc.links.length === 0 ? (
                    <p className="cap-muted">{t("cap.kb.link.emptyHint")}</p>
                  ) : (
                    <div className="kb-link-list">
                      {doc.links.map((link) => {
                        const targetName = (link.targetKind === "project"
                          ? projects.find((project) => project.id === link.targetId)?.name
                          : undefined) ?? linkNames[`${link.targetKind}:${link.targetId}`];
                        return (
                          <div key={link.id} className="cap-inline">
                            <div className="kb-link-target">
                              <span className="cap-list-title">
                                {linkKindLabel(t, link.targetKind)} · {targetName || link.label || t("cap.kb.link.nameUnavailable")}
                              </span>
                              {targetName && link.label && link.label !== targetName ? (
                                <span className="cap-muted">{t("cap.kb.link.annotation", { label: link.label })}</span>
                              ) : null}
                              {!targetName ? (
                                <span className="cap-muted kb-link-identity">
                                  {t(link.label ? "cap.kb.link.savedLabelHint" : "cap.kb.link.unresolvedHint", { id: link.targetId })}
                                </span>
                              ) : null}
                            </div>
                            <button
                              type="button"
                              className="icon-btn sm"
                              aria-label={t("cap.doc.removeLink")}
                              disabled={linksBusy}
                              onClick={() => onRemoveLink(link.id)}
                            >
                              <X size={12} />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                  <LinkPickerField
                    key={doc.id}
                    t={t}
                    projectId={projectId}
                    ownerProjectId={base?.projectId ?? base?.workspaceId}
                    disabled={linksBusy}
                    onAdd={onAddLink}
                    onOptionsLoaded={cacheLinkNames}
                  />
                </div>
              </div>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  );
}
