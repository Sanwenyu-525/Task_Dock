//! 中栏：文档列表与真实检索结果。
//!
//! - 列表走 `capabilityDocumentList`（query / status / sourceKind 过滤 + 分页）；
//! - 检索走 `capabilityKnowledgeSearch`，展示 rank、片段高亮、知识库/文档来源、状态与分块偏移；
//! - 命中项点击直接定位到对应文档；空态按场景给出可执行入口。

import {
  Download,
  FilePlus2,
  FolderPlus,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  Upload,
} from "lucide-react";
import { EmptyState, SearchField, Select, StatusBadge } from "../../ui";
import type {
  KnowledgeBase,
  KnowledgeDocStatus,
  KnowledgeDocument,
  KnowledgeSearchHit,
  KnowledgeSearchPage,
  KnowledgeSourceKind,
} from "../../../lib/bridge";
import { AgentOperationHighlight } from "../../agents/operations/AgentOperationHighlight";
import { highlightQuery, sourceLabel, statusTone, type ImportKind, type Translator } from "./shared";

interface DocListColumnProps {
  t: Translator;
  base: KnowledgeBase | null;
  docs: KnowledgeDocument[];
  total: number;
  hasMore: boolean;
  loading: boolean;
  activeDocId: string | null;
  searchResult: KnowledgeSearchPage | null;
  searchBusy: boolean;
  query: string;
  onQueryChange: (value: string) => void;
  onSearch: () => void;
  onClearSearch: () => void;
  status: "" | KnowledgeDocStatus;
  onStatusChange: (value: "" | KnowledgeDocStatus) => void;
  sourceKind: "" | KnowledgeSourceKind;
  onSourceKindChange: (value: "" | KnowledgeSourceKind) => void;
  onSelectDoc: (id: string, hit?: KnowledgeSearchHit) => void;
  onImport: (kind: ImportKind) => void;
  onRebuild: () => void;
  onEditKb: () => void;
  onDeleteKb: () => void;
  busy: boolean;
  onLoadMore: () => void;
}

const SOURCE_KINDS: KnowledgeSourceKind[] = ["file", "folder", "note", "capture", "text"];

export default function DocListColumn({
  t,
  base,
  docs,
  total,
  hasMore,
  loading,
  activeDocId,
  searchResult,
  searchBusy,
  query,
  onQueryChange,
  onSearch,
  onClearSearch,
  status,
  onStatusChange,
  sourceKind,
  onSourceKindChange,
  onSelectDoc,
  onImport,
  onRebuild,
  onEditKb,
  onDeleteKb,
  busy,
  onLoadMore,
}: DocListColumnProps) {
  if (!base) {
    return (
      <div className="cap-col">
        <div className="cap-col-head">
          <span>{t("cap.kb.select")}</span>
        </div>
        <EmptyState title={t("cap.kb.select")} hint={t("cap.kb.selectHint")} />
      </div>
    );
  }

  const importActions: Array<{ kind: ImportKind; label: string; icon: typeof Upload }> = [
    { kind: "file", label: t("cap.kb.importFile"), icon: Upload },
    { kind: "folder", label: t("cap.kb.importFolder"), icon: FolderPlus },
    { kind: "note", label: t("cap.kb.importNote"), icon: Download },
    { kind: "capture", label: t("cap.kb.importCapture"), icon: Download },
    { kind: "text", label: t("cap.kb.addText"), icon: FilePlus2 },
  ];

  return (
    <div className="cap-col kb-docs">
      <div className="cap-col-head">
        <span className="cap-ellipsis">{base.name}</span>
        <span className="cap-muted">{total}</span>
      </div>

      <div className="cap-toolbar">
        {importActions.map((action) => (
          <button
            key={action.kind}
            type="button"
            className="btn xs"
            onClick={() => onImport(action.kind)}
          >
            <action.icon size={12} aria-hidden="true" /> {action.label}
          </button>
        ))}
      </div>

      <div className="cap-toolbar">
        <SearchField
          value={query}
          onChange={onQueryChange}
          ariaLabel={t("cap.doc.searchPlaceholder")}
          placeholder={t("cap.doc.searchPlaceholder")}
          size="compact"
          onKeyDown={(event) => {
            if (event.key === "Enter") onSearch();
            if (event.key === "Escape") onClearSearch();
          }}
        />
        <button type="button" className="btn xs" disabled={searchBusy} onClick={onSearch}>
          <Search size={12} aria-hidden="true" /> {t("cap.search")}
        </button>
        <Select
          value={status}
          options={[
            { value: "", label: t("common.all") },
            { value: "indexed", label: t("cap.doc.status.indexed") },
            { value: "pending", label: t("cap.doc.status.pending") },
            { value: "failed", label: t("cap.doc.status.failed") },
          ]}
          onChange={(value) => onStatusChange(value as "" | KnowledgeDocStatus)}
          ariaLabel={t("cap.doc.statusTitle")}
          size="sm"
        />
        <Select
          value={sourceKind}
          options={[
            { value: "", label: t("cap.kb.filter.source.all") },
            ...SOURCE_KINDS.map((kind) => ({ value: kind, label: sourceLabel(t, kind) })),
          ]}
          onChange={(value) => onSourceKindChange(value as "" | KnowledgeSourceKind)}
          ariaLabel={t("cap.kb.filter.source")}
          size="sm"
        />
        <span className="cap-toolbar-spacer" />
        <button type="button" className="btn xs" disabled={busy} onClick={onRebuild}>
          <RefreshCw size={12} aria-hidden="true" /> {t("cap.kb.rebuild")}
        </button>
        <button type="button" className="btn xs" onClick={onEditKb}>
          <Pencil size={12} aria-hidden="true" /> {t("cap.edit")}
        </button>
        <button type="button" className="btn xs" onClick={onDeleteKb}>
          <Trash2 size={12} aria-hidden="true" /> {t("cap.delete")}
        </button>
      </div>

      {searchResult ? (
        <div className="cap-hits">
          <div className="cap-muted">
            {t("cap.search.summary", { total: searchResult.total, query: searchResult.query })}
          </div>
          {searchResult.hits.map((hit) => (
            <button
              key={`${hit.docId}-${hit.chunkOffset}`}
              type="button"
              className="cap-hit"
              onClick={() => onSelectDoc(hit.docId, hit)}
            >
              <span className="cap-list-title">
                <StatusBadge tone={statusTone(hit.status as KnowledgeDocStatus)} size="sm">
                  {t(`cap.doc.status.${hit.status}` as "cap.doc.status.indexed")}
                </StatusBadge>
                <span className="cap-ellipsis">{hit.title}</span>
                <span className="kb-hit-rank">
                  {t("cap.kb.search.rank", { rank: hit.rank + 1 })}
                </span>
              </span>
              <span className="cap-hit-snippet">
                {highlightQuery(hit.snippet, searchResult.query)}
              </span>
              <span className="cap-muted">
                {hit.kbName} · {sourceLabel(t, hit.sourceKind)} ·{" "}
                {t("cap.search.offset", { offset: hit.chunkOffset })}
              </span>
            </button>
          ))}
          {searchResult.hits.length === 0 ? (
            <EmptyState
              title={t("cap.search.noResults")}
              hint={t("cap.kb.search.noResultHint", { query: searchResult.query })}
            />
          ) : null}
        </div>
      ) : (
        <div className="cap-list">
          {docs.map((doc) => (
            <button
              key={doc.id}
              type="button"
              className={`cap-list-item${doc.id === activeDocId ? " active" : ""}`}
              onClick={() => onSelectDoc(doc.id)}
            >
              <span className="cap-list-title">
                <StatusBadge tone={statusTone(doc.status)} size="sm">
                  {t(`cap.doc.status.${doc.status}` as "cap.doc.status.indexed")}
                </StatusBadge>
                <span className="cap-ellipsis">{doc.title}</span>
                <AgentOperationHighlight resourceKind="knowledge" resourceId={doc.id} indicatorMax={1} />
              </span>
              <span className="cap-list-meta">
                {sourceLabel(t, doc.sourceKind)} · {doc.chunkCount} {t("cap.doc.chunksUnit")}
              </span>
              {doc.error ? <span className="cap-muted cap-danger">{doc.error}</span> : null}
            </button>
          ))}

          {!loading && docs.length === 0 ? (
            <EmptyState
              title={t("cap.doc.empty")}
              hint={t("cap.doc.emptyHint")}
              icon={<Upload size={18} />}
              action={
                <div className="kb-empty-actions">
                  {importActions.map((action) => (
                    <button
                      key={action.kind}
                      type="button"
                      className="btn xs"
                      onClick={() => onImport(action.kind)}
                    >
                      {action.label}
                    </button>
                  ))}
                </div>
              }
            />
          ) : null}
        </div>
      )}

      {hasMore && !searchResult ? (
        <button type="button" className="btn xs" onClick={onLoadMore} disabled={loading}>
          {t("cap.kb.more")}
        </button>
      ) : null}
    </div>
  );
}
