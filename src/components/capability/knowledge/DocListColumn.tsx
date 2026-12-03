//! 中栏：文档列表与全文检索结果。
//!
//! - 普通列表走 `capabilityDocumentList`（status / sourceKind 过滤 + 分页），
//!   输入搜索草稿不会触发列表请求；
//! - 全文检索走 `capabilityKnowledgeSearch`，只在 Enter / 搜索按钮时提交，
//!   仅覆盖已索引文档，status 筛选在检索模式隐藏；
//! - rank 展示为匹配类别，不是名次或相似度；
//! - 普通列表分页与检索分页是两个独立入口；头部统计按当前视图取 total。
//! - 无库/空库都有固定层级的主区域引导，空库五种来源入口只出现一次。

import {
  ArrowLeft,
  BookOpen,
  Download,
  FilePlus2,
  FileText,
  FolderPlus,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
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
import {
  highlightQuery,
  modeLabel,
  searchMatchLabel,
  sourceLabel,
  statusTone,
  type ImportKind,
  type Translator,
} from "./shared";
import { formatCapabilityTime } from "../formatTime";

interface DocListColumnProps {
  t: Translator;
  base: KnowledgeBase | null;
  docs: KnowledgeDocument[];
  total: number;
  hasMore: boolean;
  docsLoading: boolean;
  docsMoreBusy: boolean;
  docsError: string | null;
  listsLoading: boolean;
  listsError: string | null;
  globalKbCount: number | null;
  onRetryLists: () => void;
  onNewKb: () => void;
  onRetryDocs: () => void;
  activeDocId: string | null;
  searchDraft: string;
  onSearchDraftChange: (value: string) => void;
  activeSearchQuery: string | null;
  searchResult: KnowledgeSearchPage | null;
  searchBusy: boolean;
  searchMoreBusy: boolean;
  searchError: string | null;
  onSearch: () => void;
  onClearSearch: () => void;
  onLoadMoreSearch: () => void;
  status: "" | KnowledgeDocStatus;
  onStatusChange: (value: "" | KnowledgeDocStatus) => void;
  sourceKind: "" | KnowledgeSourceKind;
  onSourceKindChange: (value: "" | KnowledgeSourceKind) => void;
  onClearFilters: () => void;
  onSelectDoc: (id: string, hit?: KnowledgeSearchHit) => void;
  onImport: (kind: ImportKind) => void;
  onRebuild: () => void;
  rebuildBusy: boolean;
  kbBusy: boolean;
  onEditKb: () => void;
  onDeleteKb: () => void;
  onLoadMore: () => void;
  onBackToNav: () => void;
}

const SOURCE_KINDS: KnowledgeSourceKind[] = ["file", "folder", "note", "capture", "text"];

export default function DocListColumn({
  t,
  base,
  docs,
  total,
  hasMore,
  docsLoading,
  docsMoreBusy,
  docsError,
  listsLoading,
  listsError,
  globalKbCount,
  onRetryLists,
  onNewKb,
  onRetryDocs,
  activeDocId,
  searchDraft,
  onSearchDraftChange,
  activeSearchQuery,
  searchResult,
  searchBusy,
  searchMoreBusy,
  searchError,
  onSearch,
  onClearSearch,
  onLoadMoreSearch,
  status,
  onStatusChange,
  sourceKind,
  onSourceKindChange,
  onClearFilters,
  onSelectDoc,
  onImport,
  onRebuild,
  rebuildBusy,
  kbBusy,
  onEditKb,
  onDeleteKb,
  onLoadMore,
  onBackToNav,
}: DocListColumnProps) {
  if (!base) {
    const scopeEmpty = (globalKbCount ?? 0) > 0;
    return (
      <div className="cap-col kb-docs">
        <div className="cap-col-head">
          <span>{t("cap.kb.listTitle")}</span>
          <button type="button" className="btn xs kb-back" onClick={onBackToNav}>
            <ArrowLeft size={12} aria-hidden="true" /> {t("cap.kb.backToNav")}
          </button>
        </div>
        {listsLoading ? (
          <EmptyState role="status" title={t("cap.kb.loading")} />
        ) : listsError ? (
          <EmptyState
            role="alert"
            title={t("cap.kb.listsLoadError")}
            hint={listsError}
            action={
              <button type="button" className="btn sm" onClick={onRetryLists}>
                {t("common.retry")}
              </button>
            }
          />
        ) : (
          <div className="kb-main-empty kb-onboard">
            <div className="kb-empty-icon" aria-hidden="true">
              <BookOpen size={26} />
            </div>
            <h3>
              {scopeEmpty
                ? t("cap.kb.scopeEmpty.title")
                : t("cap.kb.onboarding.title")}
            </h3>
            <p className="cap-muted">
              {scopeEmpty ? t("cap.kb.scopeEmpty.hint") : t("cap.kb.onboarding.hint")}
            </p>
            <button type="button" className="btn primary" onClick={onNewKb}>
              {t("cap.kb.onboarding.cta")}
            </button>
          </div>
        )}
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
  const importHint: Record<ImportKind, string> = {
    file: t("cap.kb.source.file"),
    folder: t("cap.kb.source.folder"),
    note: t("cap.kb.source.note"),
    capture: t("cap.kb.source.capture"),
    text: t("cap.kb.source.text"),
  };

  const searchMode = activeSearchQuery !== null;
  const filtersActive = status !== "" || sourceKind !== "";
  const emptyKb =
    !searchMode &&
    !filtersActive &&
    !docsLoading &&
    !docsError &&
    docs.length === 0 &&
    total === 0;
  const draftQuery = searchDraft.trim();
  const submittedQuery = activeSearchQuery ?? "";
  const draftDirty = draftQuery !== submittedQuery;
  const displayTotal = searchMode
    ? searchResult
      ? t("cap.kb.header.searchTotal", { total: searchResult.total })
      : t("cap.kb.header.searchLoading")
    : t("cap.kb.header.docTotal", { total });

  return (
    <div className="cap-col kb-docs">
      <div className="cap-col-head">
        <span className="cap-ellipsis">{base.name}</span>
        <span className="cap-inline">
          <span className={`cap-muted kb-doc-total${searchMode ? " is-search" : ""}`}>
            {displayTotal}
          </span>
          <button type="button" className="btn xs kb-back" onClick={onBackToNav}>
            <ArrowLeft size={12} aria-hidden="true" /> {t("cap.kb.backToNav")}
          </button>
        </span>
      </div>

      {!emptyKb ? (
        <div
          className="cap-toolbar kb-toolbar-group kb-import-group"
          role="group"
          aria-label={t("cap.kb.group.import")}
        >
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
      ) : null}

      <div
        className="cap-toolbar kb-toolbar-group kb-query-group"
        role="group"
        aria-label={t("cap.kb.group.query")}
      >
        <SearchField
          value={searchDraft}
          onChange={onSearchDraftChange}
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
        {searchMode ? (
          <button type="button" className="btn xs" onClick={onClearSearch}>
            <X size={12} aria-hidden="true" /> {t("cap.kb.search.clear")}
          </button>
        ) : null}
        {!searchMode ? (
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
        ) : null}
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
      </div>

      {searchMode ? (
        <div className="kb-search-state" role="status">
          {draftDirty
            ? t("cap.kb.search.draftChanged", { query: submittedQuery })
            : t("cap.kb.search.active", { query: submittedQuery })}
        </div>
      ) : draftQuery ? (
        <div className="kb-search-state is-draft" role="status">
          {t("cap.kb.search.draft")}
        </div>
      ) : null}

      <div
        className="cap-toolbar kb-toolbar-group kb-manage-group"
        role="group"
        aria-label={t("cap.kb.group.manage")}
      >
        <button
          type="button"
          className="btn xs"
          disabled={rebuildBusy || kbBusy}
          onClick={onRebuild}
        >
          <RefreshCw size={12} aria-hidden="true" />
          {rebuildBusy ? t("cap.kb.rebuilding") : t("cap.kb.rebuild")}
        </button>
        <button type="button" className="btn xs" disabled={kbBusy || rebuildBusy} onClick={onEditKb}>
          <Pencil size={12} aria-hidden="true" /> {t("cap.edit")}
        </button>
        <button
          type="button"
          className="btn xs"
          disabled={kbBusy || rebuildBusy}
          onClick={onDeleteKb}
        >
          <Trash2 size={12} aria-hidden="true" /> {t("cap.delete")}
        </button>
      </div>

      {searchMode ? (
        <div className="cap-hits kb-search-results">
          <p className="cap-muted">{t("cap.kb.search.scopeHint")}</p>

          {searchBusy && !searchResult ? (
            <EmptyState role="status" title={t("cap.kb.loading")} />
          ) : null}

          {!searchBusy && searchError && !searchResult ? (
            <EmptyState
              role="alert"
              title={t("cap.kb.search.error")}
              hint={searchError}
              action={
                <button type="button" className="btn sm" onClick={onSearch}>
                  {t("common.retry")}
                </button>
              }
            />
          ) : null}

          {searchResult ? (
            <>
              <div className="cap-muted">
                {t("cap.search.summary", { total: searchResult.total, query: searchResult.query })}
              </div>
              {searchResult.hits.map((hit) => (
                <button
                  key={hit.docId}
                  type="button"
                  className="cap-hit"
                  onClick={() => onSelectDoc(hit.docId, hit)}
                >
                  <span className="cap-list-title">
                    <StatusBadge tone={statusTone(hit.status as KnowledgeDocStatus)} size="sm">
                      {t(`cap.doc.status.${hit.status}` as "cap.doc.status.indexed")}
                    </StatusBadge>
                    <span className="cap-ellipsis">{hit.title}</span>
                    <span className="kb-hit-rank">{searchMatchLabel(t, hit.rank)}</span>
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
                  action={
                    <button type="button" className="btn sm" onClick={onClearSearch}>
                      {t("cap.kb.search.clear")}
                    </button>
                  }
                />
              ) : null}
              {searchError ? (
                <p className="cap-warning" role="alert">
                  {t("cap.kb.search.moreError")}: {searchError}
                </p>
              ) : null}
              {searchResult.hasMore ? (
                <button
                  type="button"
                  className="btn xs kb-load-more"
                  onClick={onLoadMoreSearch}
                  disabled={searchMoreBusy}
                >
                  {searchMoreBusy ? t("cap.kb.loading") : t("cap.kb.more")}
                </button>
              ) : null}
            </>
          ) : null}
        </div>
      ) : (
        <div className="cap-list">
          {docsLoading && docs.length === 0 ? (
            <EmptyState role="status" title={t("cap.kb.loading")} />
          ) : null}

          {!docsLoading && docsError && docs.length === 0 ? (
            <EmptyState
              role="alert"
              title={t("cap.kb.docsLoadError")}
              hint={docsError}
              action={
                <button type="button" className="btn sm" onClick={onRetryDocs}>
                  {t("common.retry")}
                </button>
              }
            />
          ) : null}

          {docs.map((doc) => (
            <button
              key={doc.id}
              type="button"
              className={`cap-list-item${doc.id === activeDocId ? " active" : ""}`}
              aria-pressed={doc.id === activeDocId}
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
                {sourceLabel(t, doc.sourceKind)} · {modeLabel(t, doc.sourceMode)} ·{" "}
                {doc.chunkCount} {t("cap.doc.chunksUnit")} · {formatCapabilityTime(doc.updatedAt)}
              </span>
              {doc.error ? <span className="cap-muted cap-danger">{doc.error}</span> : null}
            </button>
          ))}

          {!docsLoading && !docsError && docs.length === 0 ? (
            filtersActive ? (
              <EmptyState
                title={t("cap.kb.filter.empty")}
                hint={t("cap.kb.filter.emptyHint")}
                action={
                  <button type="button" className="btn sm" onClick={onClearFilters}>
                    {t("cap.kb.filter.clear")}
                  </button>
                }
              />
            ) : (
              <div className="kb-main-empty kb-doc-empty">
                <div className="kb-empty-icon" aria-hidden="true">
                  <FileText size={26} />
                </div>
                <h3>{t("cap.kb.emptyKb.title", { name: base.name })}</h3>
                <span className="kb-empty-count">
                  {t("cap.kb.emptyKb.count", { count: total })}
                </span>
                <p className="cap-muted">{t("cap.kb.emptyKb.hint")}</p>
                <div className="kb-empty-sources" role="group" aria-label={t("cap.kb.group.import")}>
                  {importActions.map((action) => (
                    <button
                      key={action.kind}
                      type="button"
                      className="kb-source-card"
                      onClick={() => onImport(action.kind)}
                    >
                      <action.icon size={16} aria-hidden="true" />
                      <span className="kb-source-label">{action.label}</span>
                      <span className="kb-source-hint">{importHint[action.kind]}</span>
                    </button>
                  ))}
                </div>
              </div>
            )
          ) : null}

          {docs.length > 0 && docsError ? (
            <p className="cap-warning" role="alert">
              {t("cap.kb.moreError")}: {docsError}
            </p>
          ) : null}

          {hasMore ? (
            <button
              type="button"
              className="btn xs kb-load-more"
              onClick={onLoadMore}
              disabled={docsLoading || docsMoreBusy}
            >
              {docsMoreBusy ? t("cap.kb.loading") : t("cap.kb.more")}
            </button>
          ) : null}
        </div>
      )}
    </div>
  );
}
