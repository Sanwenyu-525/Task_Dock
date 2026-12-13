//! 知识库专业工作台（第三轮作用域专项，2026-12-04）。
//!
//! 三栏业务结构：
//! - 通栏：作用域切换与新建；左栏：库导航与库内统计；
//! - 中栏：普通文档列表（分页、status/sourceKind 过滤）或全文检索结果；
//! - 右栏：文档工作区（内容预览 / 索引诊断 / 关联资源），仅选中文档时存在。
//!
//! 异步边界：所有读取从同一个作用域快照获取参数与身份，并校验各自代次及当前选择。
//! 迟到响应不得覆盖新状态；旧 KB 的重建/重索引结果不得把用户拉回旧文档。
//! 检索草稿与已提交查询分离，输入不会触发普通列表请求。
//!
//! 反馈边界：成功/失败/删除/重建/外链错误统一走全局 Toast；知识库 Grid 只允许
//! 通栏和 nav/docs/detail 槽位，通知与弹窗不得参与主 Grid 排版。
//!
//! 安全边界：引用模式只索引原文件；导入模式由知识库托管副本；删除文档不删除用户原文件。

import { useCallback, useEffect, useMemo, useLayoutEffect, useRef, useState } from "react";
import {
  capabilityDocumentDelete,
  capabilityDocumentGet,
  capabilityDocumentList,
  capabilityDocumentReindex,
  capabilityKbCreate,
  capabilityKbDelete,
  capabilityKbRebuild,
  capabilityKbSetFavorite,
  capabilityKbUpdate,
  capabilityKnowledgeLinkAdd,
  capabilityKnowledgeLinkRemove,
  capabilityKnowledgeSearch,
  workspaceProjectList,
  type KnowledgeBase,
  type KnowledgeDocStatus,
  type KnowledgeDocument,
  type KnowledgeDocumentDetail,
  type KnowledgeImportReport,
  type KnowledgeLink,
  type KnowledgeListScope,
  type KnowledgeSearchHit,
  type KnowledgeSearchPage,
  type KnowledgeSourceKind,
  type KnowledgeStats,
} from "../../lib/bridge";
import { errorMessage } from "../../lib/errors";
import { useGlobalSearchStore } from "../../store/useGlobalSearchStore";
import { useUiStore } from "../../store/useUiStore";
import { useLocale } from "../../hooks/useLocale";
import { ConfirmDialog } from "../ui";
import { useOptionalProjectContext } from "../../workbench/ProjectContext";
import KbNavColumn from "./knowledge/KbNavColumn";
import KnowledgeWorkspaceFrame, { type KnowledgeMobilePane } from "./knowledge/KnowledgeWorkspaceFrame";
import KnowledgeScopeStatus from "./knowledge/KnowledgeScopeStatus";
import DocListColumn from "./knowledge/DocListColumn";
import DocDetailColumn from "./knowledge/DocDetailColumn";
import ImportDialog from "./knowledge/ImportDialog";
import KbEditDialog, { type KbEditPayload } from "./knowledge/KbEditDialog";
import useKnowledgeSource, { type SourceOrigin } from "./knowledge/useKnowledgeSource";
import SourceUpdateDialog from "./knowledge/SourceUpdateDialog";
import type { ImportKind } from "./knowledge/shared";
import { isSharedScopeSwitch, makeScopeContext, readScopeLists, requestProjectId, sameScope, type ScopeContext } from "./knowledge/scope";
import "./knowledge/knowledge.css";
import "./knowledge/knowledge-presentation.css";

const DOC_PAGE_LIMIT = 50;
const SEARCH_PAGE_LIMIT = 50;

type ToastKind = "info" | "success" | "warning" | "error";

function notify(message: string, kind: ToastKind = "success") {
  useUiStore.getState().showToast(message, { kind });
}

function notifyError(error: unknown) {
  notify(errorMessage(error), "error");
}

export default function KnowledgeSection({ active = true }: { active?: boolean } = {}) {
  const { t } = useLocale();
  const projectCtx = useOptionalProjectContext();
  const activeProjectId = projectCtx?.projectId ?? null;

  // ── 作用域与列表状态 ──
  const [scopeContext, setScopeContext] = useState(() =>
    makeScopeContext(activeProjectId ? "project" : "all", activeProjectId),
  );
  const scopeContextRef = useRef(scopeContext);
  const scope = scopeContext.scope;
  const [stats, setStats] = useState<KnowledgeStats | null>(null);
  const [bases, setBases] = useState<KnowledgeBase[]>([]);
  const visibleBasesRef = useRef<KnowledgeBase[]>([]);
  const [listsError, setListsError] = useState<string | null>(null);
  const [listsLoading, setListsLoading] = useState(true);
  const [selectedKbId, setSelectedKbId] = useState<string | null>(null);

  // ── 普通文档列表状态 ──
  const [docs, setDocs] = useState<KnowledgeDocument[]>([]);
  const [docTotal, setDocTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [docsLoading, setDocsLoading] = useState(false);
  const [docsMoreBusy, setDocsMoreBusy] = useState(false);
  const [docsError, setDocsError] = useState<string | null>(null);
  const [docStatus, setDocStatus] = useState<"" | KnowledgeDocStatus>("");
  const [docSourceKind, setDocSourceKind] = useState<"" | KnowledgeSourceKind>("");
  /** 已加载文档数（下一页 offset）；用 ref 避免过期闭包导致重复页。 */
  const docOffsetRef = useRef(0);

  // ── 全文检索状态：草稿与已提交查询分离 ──
  const [searchDraft, setSearchDraft] = useState("");
  const [activeSearchQuery, setActiveSearchQuery] = useState<string | null>(null);
  const [searchResult, setSearchResult] = useState<KnowledgeSearchPage | null>(null);
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchMoreBusy, setSearchMoreBusy] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  // ── 文档详情状态 ──
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [selectedDoc, setSelectedDoc] = useState<KnowledgeDocumentDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [lastHitOffset, setLastHitOffset] = useState<number | null>(null);
  const [sourceDiagnosticsRequest, setSourceDiagnosticsRequest] = useState(0);

  // ── 操作状态：按 KB / 文档 / 重建 / 关联 / 列表 / 检索 / 详情分开，互不覆盖 ──
  const [kbBusy, setKbBusy] = useState(false);
  const [docBusy, setDocBusy] = useState(false);
  const [rebuildBusy, setRebuildBusy] = useState(false);
  const [linkBusy, setLinkBusy] = useState(false);
  const [projects, setProjects] = useState<Array<{ id: string; name: string }>>([]);

  // ── 侧栏折叠与窄屏分步 ──
  const allScopesButton = useRef<HTMLButtonElement>(null);
  const [mobilePane, setMobilePane] = useState<KnowledgeMobilePane>("nav");

  // ── 对话框 ──
  const [kbDialog, setKbDialog] = useState<{
    mode: "create" | "edit";
    base: KnowledgeBase | null;
    context: ScopeContext;
  } | null>(null);
  const [importTarget, setImportTarget] = useState<{
    kind: ImportKind;
    kbId: string;
    context: ScopeContext;
    sessionId: number;
  } | null>(null);
  const importSessionRef = useRef(0);
  const [deleteKbOpen, setDeleteKbOpen] = useState(false);
  const [deleteDocOpen, setDeleteDocOpen] = useState(false);

  // ── 异步代次隔离：旧响应不得覆盖新作用域/新选择 ──
  const listGenRef = useRef(0);
  const activeListRead = useRef<{ context: ScopeContext; promise: Promise<KnowledgeBase[] | null> } | null>(null);
  const docsGenRef = useRef(0);
  const activeDocsRead = useRef<{
    context: ScopeContext; kbId: string; promise: Promise<void>;
  } | null>(null);
  const detailGenRef = useRef(0);
  const searchGenRef = useRef(0);
  const mountedRef = useRef(true);

  // ── 同步引用：请求发出后仍能核对“当前”选择，而不是闭包里的旧值 ──
  const selectedKbIdRef = useRef<string | null>(null);
  const selectedDocIdRef = useRef<string | null>(null);
  const activeSearchQueryRef = useRef<string | null>(null);
  const docStatusRef = useRef<"" | KnowledgeDocStatus>("");
  const docSourceKindRef = useRef<"" | KnowledgeSourceKind>("");
  const searchOffsetRef = useRef(0);
  const searchMoreLockRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      activeListRead.current = null;
      activeDocsRead.current = null;
      listGenRef.current += 1;
      docsGenRef.current += 1;
    };
  }, []);

  const docProjectId = requestProjectId(scopeContext);
  selectedKbIdRef.current = selectedKbId;
  selectedDocIdRef.current = selectedDocId;
  activeSearchQueryRef.current = activeSearchQuery;
  docStatusRef.current = docStatus;
  docSourceKindRef.current = docSourceKind;

  const selectedBase = useMemo(
    () => bases.find((item) => item.id === selectedKbId) ?? null,
    [bases, selectedKbId],
  );

  /** 当前视图统计：由本作用域返回的知识库列表聚合，口径与当前作用域一致。 */
  const viewStats = useMemo(
    () => ({
      docs: bases.reduce((sum, base) => sum + base.docCount, 0),
      indexed: bases.reduce((sum, base) => sum + base.indexedCount, 0),
      failed: bases.reduce((sum, base) => sum + base.failedCount, 0),
    }),
    [bases],
  );

  const resetDocsView = useCallback(() => {
    docsGenRef.current += 1;
    setDocs([]);
    setDocTotal(0);
    docOffsetRef.current = 0;
    setHasMore(false);
    setDocsLoading(false);
    setDocsMoreBusy(false);
    setDocsError(null);
  }, []);

  const resetSearchView = useCallback(() => {
    searchGenRef.current += 1;
    searchOffsetRef.current = 0;
    searchMoreLockRef.current = false;
    setSearchDraft("");
    setActiveSearchQuery(null);
    activeSearchQueryRef.current = null;
    setSearchResult(null);
    setSearchBusy(false);
    setSearchMoreBusy(false);
    setSearchError(null);
  }, []);

  const resetDetailView = useCallback(() => {
    detailGenRef.current += 1;
    selectedDocIdRef.current = null;
    setSelectedDocId(null);
    setSelectedDoc(null);
    setDetailLoading(false);
    setDetailError(null);
    setLastHitOffset(null);
    setSourceDiagnosticsRequest(0);
  }, []);

  const closeScopeDialogs = useCallback(() => {
    setKbDialog(null);
    setImportTarget(null);
    setDeleteKbOpen(false);
    setDeleteDocOpen(false);
  }, []);

  const resetForScopeChange = useCallback(() => {
    listGenRef.current += 1;
    selectedKbIdRef.current = null;
    setSelectedKbId(null);
    resetDocsView();
    resetDetailView();
    resetSearchView();
    visibleBasesRef.current = [];
    setBases([]);
    setListsError(null);
    setListsLoading(true);
    closeScopeDialogs();
    setMobilePane("nav");
  }, [closeScopeDialogs, resetDetailView, resetDocsView, resetSearchView]);

  /**
   * 统一选择知识库：清详情、清检索（含草稿与结果）、重置两套分页。
   * pane="keep" 用于列表自动选中首个库，避免把窄屏用户从 nav 拉到 list。
   */
  const selectKnowledgeBase = useCallback(
    (id: string | null, pane: KnowledgeMobilePane | "keep" = "list") => {
      if (id === selectedKbIdRef.current) {
        if (pane !== "keep") setMobilePane(pane);
        return;
      }
      selectedKbIdRef.current = id;
      setSelectedKbId(id);
      resetDocsView();
      resetDetailView();
      resetSearchView();
      if (pane !== "keep") setMobilePane(pane);
    },
    [resetDetailView, resetDocsView, resetSearchView],
  );

  // ── 知识库列表 ──
  const loadLists = useCallback((
    keepSelection = true,
    requested = scopeContextRef.current,
    switchOnResult = false,
  ): Promise<KnowledgeBase[] | null> => {
    if (!mountedRef.current || (!switchOnResult && !sameScope(scopeContextRef.current, requested))) return Promise.resolve(null);
    const pending = activeListRead.current;
    if (pending?.context === requested || (switchOnResult && pending?.context.scopeKey === requested.scopeKey)) return pending.promise;
    const gen = ++listGenRef.current;
    const current = () => mountedRef.current && listGenRef.current === gen;
    const publishScope = () => {
      scopeContextRef.current = requested;
      setScopeContext(requested);
    };
    if (!switchOnResult) {
      setListsLoading(true);
      setListsError(null);
    }
    const promise = (async () => {
      try {
        const [nextStats, nextBases] = await readScopeLists(requested);
        if (!current()) return null;
        if (switchOnResult) {
          publishScope();
          closeScopeDialogs();
          resetSearchView();
        }
        setStats(nextStats);
        setListsError(null);
        visibleBasesRef.current = nextBases;
        setBases(nextBases);
        const currentKbId = selectedKbIdRef.current;
        const keep = keepSelection && currentKbId && nextBases.some((item) => item.id === currentKbId);
        const nextKbId = keep ? currentKbId : (nextBases[0]?.id ?? null);
        if (nextKbId !== currentKbId) {
          selectKnowledgeBase(nextKbId, switchOnResult ? "nav" : "keep");
        }
        return nextBases;
      } catch (e) {
        if (current()) {
          if (switchOnResult) {
            publishScope();
            resetForScopeChange();
            setListsLoading(false);
          }
          setListsError(errorMessage(e));
        }
        return null;
      } finally {
        if (current()) setListsLoading(false);
      }
    })();
    activeListRead.current = { context: requested, promise };
    void promise.then(() => {
      if (activeListRead.current?.promise === promise) activeListRead.current = null;
    });
    return promise;
  }, [closeScopeDialogs, resetForScopeChange, resetSearchView, selectKnowledgeBase]);

  const applyScope = useCallback((next: KnowledgeListScope, projectId: string | null) => {
    const context = makeScopeContext(next, projectId);
    const previous = scopeContextRef.current;
    if (previous.scopeKey === context.scopeKey) {
      const pending = activeListRead.current;
      if (pending && pending.context !== previous) {
        listGenRef.current += 1;
        activeListRead.current = null;
        setListsLoading(false);
      }
      return;
    }
    if (active && selectedKbIdRef.current && isSharedScopeSwitch(previous, context)) {
      void loadLists(true, context, true);
      return;
    }
    scopeContextRef.current = context;
    resetForScopeChange();
    setScopeContext(context);
    if (active) void loadLists(false, context);
  }, [active, loadLists, resetForScopeChange]);

  const selectScope = (next: KnowledgeListScope) => applyScope(next, activeProjectId);

  const refreshLatestLists = useCallback(async () => {
    // Do not replace a new scope's initial read with a completion from an old mutation.
    while (activeListRead.current) await activeListRead.current.promise;
    return loadLists();
  }, [loadLists]);

  useLayoutEffect(() => {
    // 初始口径只在挂载时选定。之后仅有项目视图依赖当前项目。
    if (scopeContextRef.current.scope === "project") {
      applyScope(activeProjectId ? "project" : "all", activeProjectId);
    }
  }, [activeProjectId, applyScope]);

  useEffect(() => {
    if (active && !activeListRead.current) void loadLists();
  }, [active, loadLists]);

  useEffect(() => {
    void workspaceProjectList()
      .then((response) =>
        setProjects(response.projects.map((project) => ({ id: project.id, name: project.name }))),
      )
      .catch(() => {
        // 项目列表只用于绑定选择；失败不影响知识库浏览。
      });
  }, []);

  // ── 普通文档列表加载（过滤值走 ref，请求稳定，不因输入抖动而重发） ──
  const loadDocsSnapshot = useCallback(async (kbId: string, append: boolean, context: ScopeContext) => {
    if (!mountedRef.current || !sameScope(scopeContextRef.current, context) || selectedKbIdRef.current !== kbId) return;
    const gen = ++docsGenRef.current;
    const status = docStatusRef.current;
    const sourceKind = docSourceKindRef.current;
    const projectId = requestProjectId(context);
    const offset = append ? docOffsetRef.current : 0;
    const current = () =>
      mountedRef.current &&
      docsGenRef.current === gen &&
      requestProjectId(scopeContextRef.current) === projectId &&
      selectedKbIdRef.current === kbId;
    if (append) {
      setDocsMoreBusy(true);
    } else {
      setDocsLoading(true);
      setDocsError(null);
    }
    try {
      const page = await capabilityDocumentList(kbId, {
        status: status || undefined,
        sourceKind: sourceKind || undefined,
        offset,
        limit: DOC_PAGE_LIMIT,
        projectId,
      });
      if (!current()) return;
      setDocs((previous) => {
        if (!append) return page.documents;
        const seen = new Set(previous.map((doc) => doc.id));
        return [...previous, ...page.documents.filter((doc) => !seen.has(doc.id))];
      });
      setDocTotal(page.total);
      docOffsetRef.current = offset + page.documents.length;
      setHasMore(page.hasMore);
      setDocsError(null);
    } catch (e) {
      if (!current()) return;
      // 加载更多失败保留已加载页面，只提示区域错误；首屏失败不伪装成空列表。
      if (!append) {
        setDocs([]);
        setDocTotal(0);
        docOffsetRef.current = 0;
        setHasMore(false);
      }
      setDocsError(errorMessage(e));
    } finally {
      if (current()) {
        setDocsLoading(false);
        setDocsMoreBusy(false);
      }
    }
  }, []);

  const loadDocs = useCallback((kbId: string, append: boolean) => {
    const context = scopeContextRef.current;
    const promise = loadDocsSnapshot(kbId, append, context);
    activeDocsRead.current = { context, kbId, promise };
    void promise.then(() => {
      if (activeDocsRead.current?.promise === promise) activeDocsRead.current = null;
    });
    return promise;
  }, [loadDocsSnapshot]);

  const refreshAffectedDocs = useCallback(async (kbId: string) => {
    const context = scopeContextRef.current;
    if (selectedKbIdRef.current !== kbId) return;
    const pending = activeDocsRead.current;
    if (pending?.context === context && pending.kbId === kbId) await pending.promise;
    if (mountedRef.current && sameScope(scopeContextRef.current, context) && selectedKbIdRef.current === kbId) {
      await loadDocs(kbId, false);
    }
  }, [loadDocs]);

  // 选中的知识库变化时加载第一页；过滤变化由事件处理器显式重载。
  useEffect(() => {
    if (!active) return;
    if (!selectedKbId) {
      resetDocsView();
      return;
    }
    void loadDocs(selectedKbId, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, selectedKbId]);

  // ── 文档详情：docId + scopeKey + generation 三重校验 ──
  const selectDoc = useCallback(async (id: string, hit?: KnowledgeSearchHit) => {
    setSourceDiagnosticsRequest(0);
    const gen = ++detailGenRef.current;
    const projectId = requestProjectId(scopeContextRef.current);
    selectedDocIdRef.current = id;
    setSelectedDocId(id);
    // 先清空旧正文，避免旧文档内容在新文档加载期间闪现。
    setSelectedDoc(null);
    setDetailLoading(true);
    setDetailError(null);
    setLastHitOffset(hit ? hit.chunkOffset : null);
    setMobilePane("detail");
    const current = () =>
      mountedRef.current &&
      detailGenRef.current === gen &&
      requestProjectId(scopeContextRef.current) === projectId &&
      selectedDocIdRef.current === id;
    try {
      const detail = await capabilityDocumentGet(id, projectId);
      if (!current()) return;
      setSelectedDoc(detail);
    } catch (e) {
      if (!current()) return;
      setDetailError(errorMessage(e));
    } finally {
      if (current()) setDetailLoading(false);
    }
  }, []);

  /** 关闭详情：使旧请求失效，窄屏回列表。 */
  const closeDocDetail = useCallback(() => {
    resetDetailView();
    setMobilePane("list");
  }, [resetDetailView]);

  // 全局搜索「知识」结果定位：一次性落到对应知识库与文档。
  const pendingLocate = useGlobalSearchStore((s) => s.pendingLocate);
  const consumeLocate = useGlobalSearchStore((s) => s.consumeLocate);
  useEffect(() => {
    if (!pendingLocate || pendingLocate.category !== "knowledge") return;
    const docId = pendingLocate.id;
    const kbId = pendingLocate.parentId ?? null;
    consumeLocate();
    if (kbId) {
      selectKnowledgeBase(kbId);
    } else {
      setMobilePane("list");
    }
    void selectDoc(docId);
  }, [pendingLocate, consumeLocate, selectDoc, selectKnowledgeBase]);

  // ── 全文检索：新查询使旧分页失效；分页 offset 只认后端返回值 ──
  const clearSearch = useCallback(() => {
    resetSearchView();
    const kbId = selectedKbIdRef.current;
    if (kbId) {
      resetDocsView();
      void loadDocs(kbId, false);
    }
  }, [loadDocs, resetDocsView, resetSearchView]);

  const executeSearch = useCallback(
    async (query: string, sourceKindOverride?: KnowledgeSourceKind | "") => {
    const trimmed = query.trim();
    if (!trimmed) {
      resetSearchView();
      return;
    }
    const gen = ++searchGenRef.current;
    const context = scopeContextRef.current;
    const projectId = requestProjectId(context);
    const kbId = selectedKbIdRef.current;
    const sourceKind = sourceKindOverride ?? docSourceKindRef.current;
    activeSearchQueryRef.current = trimmed;
    searchOffsetRef.current = 0;
    searchMoreLockRef.current = false;
    setActiveSearchQuery(trimmed);
    setSearchResult(null);
    setSearchError(null);
    setSearchBusy(true);
    setSearchMoreBusy(false);
    const current = () =>
      mountedRef.current &&
      searchGenRef.current === gen &&
      sameScope(scopeContextRef.current, context) &&
      activeSearchQueryRef.current === trimmed;
    try {
      const page = await capabilityKnowledgeSearch(trimmed, {
        scope: context.scope,
        kbIds: kbId ? [kbId] : undefined,
        sourceKind: sourceKind || undefined,
        projectId,
        limit: SEARCH_PAGE_LIMIT,
        offset: 0,
      });
      if (!current()) return;
      setSearchResult(page);
      searchOffsetRef.current = page.offset + page.hits.length;
    } catch (e) {
      if (!current()) return;
      setSearchError(errorMessage(e));
    } finally {
      if (current()) setSearchBusy(false);
    }
  }, [resetSearchView]);

  const runSearch = useCallback(async () => {
    const query = searchDraft.trim();
    if (!query) {
      clearSearch();
      return;
    }
    await executeSearch(query);
  }, [clearSearch, executeSearch, searchDraft]);

  const loadMoreSearch = useCallback(async () => {
    const query = activeSearchQueryRef.current;
    if (!query || !searchResult || !searchResult.hasMore) return;
    if (searchBusy || searchMoreLockRef.current) return;
    const gen = searchGenRef.current;
    const context = scopeContextRef.current;
    const projectId = requestProjectId(context);
    const kbId = selectedKbIdRef.current;
    const sourceKind = docSourceKindRef.current;
    const offset = searchOffsetRef.current;
    if (offset <= searchResult.offset) return;
    searchMoreLockRef.current = true;
    setSearchMoreBusy(true);
    setSearchError(null);
    const current = () =>
      mountedRef.current &&
      searchGenRef.current === gen &&
      sameScope(scopeContextRef.current, context) &&
      activeSearchQueryRef.current === query;
    try {
      const page = await capabilityKnowledgeSearch(query, {
        scope: context.scope,
        kbIds: kbId ? [kbId] : undefined,
        sourceKind: sourceKind || undefined,
        projectId,
        limit: SEARCH_PAGE_LIMIT,
        offset,
      });
      if (!current()) return;
      setSearchResult((previous) => {
        if (!previous) return page;
        // 后端契约是一篇文档一条命中，前端按 docId 去重，避免重复页造成重复条目。
        const seen = new Set(previous.hits.map((hit) => hit.docId));
        const hits = [...previous.hits, ...page.hits.filter((hit) => !seen.has(hit.docId))];
        return {
          ...page,
          hits,
          offset: previous.offset,
          limit: previous.limit,
          total: page.total,
        };
      });
      searchOffsetRef.current = page.offset + page.hits.length;
    } catch (e) {
      if (!current()) return;
      // 失败保留已加载结果。
      setSearchError(errorMessage(e));
    } finally {
      if (current()) {
        setSearchMoreBusy(false);
        searchMoreLockRef.current = false;
      }
    }
  }, [searchBusy, searchResult]);

  const reloadDocsFirstPage = useCallback(
    (kbId: string) => {
      resetDocsView();
      void loadDocs(kbId, false);
    },
    [loadDocs, resetDocsView],
  );

  const clearFilters = useCallback(() => {
    setDocStatus("");
    docStatusRef.current = "";
    setDocSourceKind("");
    docSourceKindRef.current = "";
    const kbId = selectedKbIdRef.current;
    if (kbId) reloadDocsFirstPage(kbId);
  }, [reloadDocsFirstPage]);

  const handleStatusChange = useCallback(
    (next: "" | KnowledgeDocStatus) => {
      setDocStatus(next);
      docStatusRef.current = next;
      const query = activeSearchQueryRef.current;
      const kbId = selectedKbIdRef.current;
      if (query) {
        // status 不作用于检索，保持已提交查询不重发。
        return;
      }
      if (kbId) reloadDocsFirstPage(kbId);
    },
    [reloadDocsFirstPage],
  );

  const handleSourceKindChange = useCallback(
    (next: "" | KnowledgeSourceKind) => {
      setDocSourceKind(next);
      docSourceKindRef.current = next;
      const query = activeSearchQueryRef.current;
      if (query) {
        void executeSearch(query, next);
        return;
      }
      const kbId = selectedKbIdRef.current;
      if (kbId) reloadDocsFirstPage(kbId);
    },
    [executeSearch, reloadDocsFirstPage],
  );

  const inScope = (context: ScopeContext) =>
    mountedRef.current && sameScope(scopeContextRef.current, context);
  const currentSelection = (context: ScopeContext, kbId: string) =>
    inScope(context) && selectedKbIdRef.current === kbId;

  // ── 知识库新建 / 编辑 / 归属 ──
  function openCreateKb() {
    setKbDialog({ mode: "create", base: null, context: scopeContextRef.current });
  }

  function openEditKb() {
    if (!selectedBase) return;
    setKbDialog({ mode: "edit", base: selectedBase, context: scopeContextRef.current });
  }

  async function submitKb(payload: KbEditPayload): Promise<boolean> {
    const target = kbDialog;
    if (kbBusy || !target || !inScope(target.context)) return false;
    const selection = selectedKbIdRef.current;
    setKbBusy(true);
    try {
      const edit = target.mode === "edit" && target.base;
      const result = edit
        ? await capabilityKbUpdate(edit.id, payload)
        : await capabilityKbCreate(payload);
      if (inScope(target.context)) setKbDialog((dialog) => dialog === target ? null : dialog);
      const refreshed = await refreshLatestLists();
      if (
        !edit && inScope(target.context)
        && selectedKbIdRef.current === selection
        && refreshed?.some((base) => base.id === result.id)
      ) selectKnowledgeBase(result.id);
      if (mountedRef.current) notify(t(edit ? "cap.kb.updated" : "cap.kb.created"), "success");
      return true;
    } catch (e) {
      if (mountedRef.current) notifyError(e);
      return false;
    } finally {
      if (mountedRef.current) setKbBusy(false);
    }
  }

  async function toggleFavorite(base: KnowledgeBase) {
    if (kbBusy) return;
    const origin = { context: scopeContextRef.current, kbId: base.id, favorite: !base.favorite };
    setKbBusy(true);
    try {
      await capabilityKbSetFavorite(origin.kbId, origin.favorite);
      if (mountedRef.current) notify(
        origin.favorite ? t("cap.kb.favorite.added") : t("cap.kb.favorite.removed"), "success",
      );
      // Favorite has no direct page patch, even in its origin; always refresh from the live scope.
      await refreshLatestLists();
    } catch (e) {
      if (mountedRef.current) notifyError(e);
    } finally {
      if (mountedRef.current) setKbBusy(false);
    }
  }

  async function recoverBase(base: KnowledgeBase, target: "global" | "project") {
    if (kbBusy) return;
    const kbId = base.id;
    // 业务目标取点击时的当前项目，不取未归属列表的查询身份。
    const projectId = target === "project" ? activeProjectId : null;
    if (target === "project" && !projectId) {
      notify(t("cap.kb.owner.noProject"), "warning");
      return;
    }
    setKbBusy(true);
    try {
      await capabilityKbUpdate(kbId, {
        name: base.name,
        description: base.description,
        kind: target === "project" ? "project" : "personal",
        projectId,
        workspaceId: null,
      });
      if (mountedRef.current) notify(t("cap.kb.owner.recovered"), "success");
      await refreshLatestLists();
    } catch (e) {
      if (mountedRef.current) notifyError(e);
    } finally {
      if (mountedRef.current) setKbBusy(false);
    }
  }

  function openImport(kind: ImportKind) {
    if (!selectedBase) return;
    setImportTarget({
      kind,
      kbId: selectedBase.id,
      context: scopeContextRef.current,
      sessionId: ++importSessionRef.current,
    });
  }

  // Dialog calls this with the original import session closure, even after it is unmounted.
  async function refreshAfterImport(report: KnowledgeImportReport, origin: NonNullable<typeof importTarget>) {
    // 等首读确定目标库的可见性，再决定是否刷新最新作用域。
    while (activeListRead.current) await activeListRead.current.promise;
    const current = scopeContextRef.current;
    if (inScope(current) && (
      sameScope(current, origin.context) || visibleBasesRef.current.some((base) => base.id === origin.kbId)
    )) {
      await loadLists(true, current);
      if (visibleBasesRef.current.some((base) => base.id === origin.kbId)) await refreshAffectedDocs(origin.kbId);
    }
    if (mountedRef.current) notify(
      t("cap.kb.import.toast", {
        imported: report.imported,
        failed: report.failed,
        duplicates: report.duplicates,
        skipped: report.skipped,
      }),
      report.failed > 0 ? "warning" : "success",
    );
  }

  // ── 删除 / 重建 ──
  async function deleteKb() {
    if (!selectedBase || kbBusy) return;
    const context = scopeContextRef.current;
    const { id: kbId, name: kbName } = selectedBase;
    setKbBusy(true);
    try {
      const result = await capabilityKbDelete(kbId);
      if (mountedRef.current) notify(
        t("cap.kb.deleteReport", { name: kbName, docs: result.deletedDocs, copies: result.deletedCopies }),
        "success",
      );
      if (currentSelection(context, kbId)) {
        setDeleteKbOpen(false);
        selectKnowledgeBase(null, "list");
      }
      await refreshLatestLists();
    } catch (e) {
      if (mountedRef.current) notifyError(e);
    } finally {
      if (mountedRef.current) setKbBusy(false);
    }
  }

  function currentDocument(context: ScopeContext, kbId: string, docId: string, gen: number) {
    return mountedRef.current && selectedKbIdRef.current === kbId && selectedDocIdRef.current === docId
      && detailGenRef.current === gen && requestProjectId(scopeContextRef.current) === requestProjectId(context);
  }

  async function refreshCurrentDocument(origin: SourceOrigin) {
    const stillCurrent = (target: SourceOrigin) => sameScope(scopeContextRef.current, target.context)
      && currentDocument(target.context, target.kbId, target.docId, target.generation);
    if (!stillCurrent(origin)) return null;
    // 回读拥有新代次，阻止操作前已发出的详情读取随后覆盖实际索引状态。
    const refreshed = { ...origin, generation: ++detailGenRef.current };
    try {
      const detail = await capabilityDocumentGet(refreshed.docId, requestProjectId(refreshed.context));
      if (stillCurrent(refreshed)) {
        setSelectedDoc(detail);
        setDetailError(null);
        setDetailLoading(false);
      }
    } catch (error) {
      if (stillCurrent(refreshed)) {
        setDetailError(errorMessage(error));
        setDetailLoading(false);
        notifyError(error);
      }
    }
    return stillCurrent(refreshed) ? refreshed : null;
  }

  const source = useKnowledgeSource({
    doc: selectedDoc,
    context: scopeContext,
    generation: detailGenRef.current,
    enabled: active && !!selectedDoc && !detailLoading && !detailError,
    mutating: docBusy || rebuildBusy,
    isCurrent: (origin) => sameScope(scopeContextRef.current, origin.context)
      && currentDocument(origin.context, origin.kbId, origin.docId, origin.generation),
    onError: (message) => notify(message, "error"),
    onUpdated: async (_document, origin) => {
      notify(t("cap.kb.sourceHealth.updated"));
      await refreshLatestLists();
      const refreshed = await refreshCurrentDocument(origin);
      await refreshAffectedDocs(origin.kbId);
      if (refreshed && sameScope(scopeContextRef.current, refreshed.context)
        && currentDocument(refreshed.context, refreshed.kbId, refreshed.docId, refreshed.generation)
        && activeSearchQueryRef.current !== null) {
        await executeSearch(activeSearchQueryRef.current);
      }
    },
  });

  async function deleteDoc() {
    const doc = selectedDoc;
    if (!doc || doc.id !== selectedDocIdRef.current || detailLoading || detailError || docBusy) return;
    const context = scopeContextRef.current;
    const gen = detailGenRef.current;
    setDocBusy(true);
    try {
      const result = await capabilityDocumentDelete(doc.id);
      if (mountedRef.current) notify(
        result.deletedCopy ? t("cap.doc.deletedWithCopy") : t("cap.doc.deletedIndexOnly"),
        "success",
      );
      if (currentDocument(context, doc.kbId, doc.id, gen)) {
        setDeleteDocOpen(false);
        closeDocDetail();
      }
      await refreshLatestLists();
      await refreshAffectedDocs(doc.kbId);
    } catch (e) {
      if (mountedRef.current) notifyError(e);
    } finally {
      if (mountedRef.current) setDocBusy(false);
    }
  }

  async function reindexDoc() {
    const doc = selectedDoc;
    if (!doc || doc.id !== selectedDocIdRef.current || detailLoading || detailError || docBusy || source.updating) return;
    if (source.sourceCheck?.status === "changed") {
      setSourceDiagnosticsRequest((previous) => previous + 1);
      return;
    }
    const { id: docId, kbId } = doc;
    const context = scopeContextRef.current;
    const detailGenAtStart = detailGenRef.current;
    const origin = { context, kbId, docId, generation: detailGenAtStart };
    setDocBusy(true);
    try {
      await capabilityDocumentReindex(docId);
      if (mountedRef.current) notify(t("cap.doc.reindexed"), "success");
    } catch (e) {
      if (mountedRef.current) notifyError(e);
      if (errorMessage(e).includes("[source_changed]") && sameScope(scopeContextRef.current, context)
        && currentDocument(context, kbId, docId, detailGenAtStart)) {
        setSourceDiagnosticsRequest((previous) => previous + 1);
      }
    } finally {
      // 来源错误可能已使后端标记 failed 并清空分块，失败也必须回读。
      await refreshLatestLists();
      await refreshCurrentDocument(origin);
      await refreshAffectedDocs(kbId);
      if (mountedRef.current) setDocBusy(false);
    }
  }

  async function rebuildKb() {
    const kbId = selectedKbIdRef.current;
    if (!kbId || rebuildBusy || source.updating) return;
    const origin = { kbId, context: scopeContextRef.current };
    const documentOrigin = selectedDocIdRef.current ? {
      ...origin, docId: selectedDocIdRef.current, generation: detailGenRef.current,
    } : null;
    setRebuildBusy(true);
    try {
      const result = await capabilityKbRebuild(origin.kbId);
      if (mountedRef.current) notify(
        t("cap.kb.rebuildReport", {
          indexed: result.indexed,
          failed: result.failed,
          skipped: result.skipped,
        }),
        result.failed > 0 ? "warning" : "success",
      );
    } catch (e) {
      if (mountedRef.current) notifyError(e);
    } finally {
      await refreshLatestLists();
      if (documentOrigin) await refreshCurrentDocument(documentOrigin);
      await refreshAffectedDocs(origin.kbId);
      if (mountedRef.current) setRebuildBusy(false);
    }
  }

  // ── 关联：docId + detail generation 校验，迟到响应不得写入新文档 ──
  async function addLink(
    kind: KnowledgeLink["targetKind"],
    targetId: string,
    label: string,
  ): Promise<boolean> {
    if (!selectedDoc || linkBusy) return false;
    const { id: docId, kbId } = selectedDoc;
    const gen = detailGenRef.current;
    const context = scopeContextRef.current;
    setLinkBusy(true);
    try {
      const links = await capabilityKnowledgeLinkAdd(
        docId,
        kind,
        targetId,
        label,
        requestProjectId(context),
      );
      if (currentDocument(context, kbId, docId, gen)) {
        setSelectedDoc((previous) =>
          previous && previous.id === docId ? { ...previous, links } : previous,
        );
        notify(t("cap.kb.link.added"), "success");
      }
      return true;
    } catch (e) {
      notifyError(e);
      return false;
    } finally {
      if (mountedRef.current) setLinkBusy(false);
    }
  }

  async function removeLink(linkIdValue: string) {
    if (!selectedDoc || linkBusy) return;
    const { id: docId, kbId } = selectedDoc;
    const gen = detailGenRef.current;
    const context = scopeContextRef.current;
    setLinkBusy(true);
    try {
      const links = await capabilityKnowledgeLinkRemove(
        docId,
        linkIdValue,
        requestProjectId(context),
      );
      if (currentDocument(context, kbId, docId, gen)) {
        setSelectedDoc((previous) =>
          previous && previous.id === docId ? { ...previous, links } : previous,
        );
        notify(t("cap.kb.link.removed"), "success");
      }
    } catch (e) {
      // 删除失败保留原关联。
      notifyError(e);
    } finally {
      if (mountedRef.current) setLinkBusy(false);
    }
  }

  const withDetail = selectedDocId !== null;

  return (
    <KnowledgeWorkspaceFrame
      t={t}
      scope={scope}
      activeProjectId={activeProjectId}
      mobilePane={mobilePane}
      hasSelectedBase={selectedBase !== null}
      hasDetail={withDetail}
      allScopesButton={allScopesButton}
      onScopeChange={selectScope}
      onCreate={openCreateKb}
      navigation={bases.length > 0 ? (
        <KbNavColumn
          t={t}
          bases={bases}
          projects={projects}
          selectedId={selectedKbId}
          onSelect={selectKnowledgeBase}
          viewStats={viewStats}
          globalStats={stats}
          loading={listsLoading}
          error={listsError}
          onRetry={() => void loadLists(true)}
          busy={kbBusy}
          activeProjectId={activeProjectId}
          onToggleFavorite={toggleFavorite}
          onRecover={recoverBase}
        />
      ) : null}
    >
      <div className={`kb-docs-slot${selectedBase ? "" : " is-scope-status"}`}>
        {selectedBase ? (
          <DocListColumn
            sourceChecks={source.sourceChecks}
            t={t}
            base={selectedBase}
            docs={docs}
            total={docTotal}
            hasMore={hasMore}
            docsLoading={docsLoading}
            docsMoreBusy={docsMoreBusy}
            docsError={docsError}
            onLoadDocs={loadDocs}
            activeDocId={selectedDocId}
            searchDraft={searchDraft}
            onSearchDraftChange={setSearchDraft}
            activeSearchQuery={activeSearchQuery}
            searchResult={searchResult}
            searchBusy={searchBusy}
            searchMoreBusy={searchMoreBusy}
            searchError={searchError}
            onSearch={() => void runSearch()}
            onClearSearch={clearSearch}
            onLoadMoreSearch={() => void loadMoreSearch()}
            status={docStatus}
            onStatusChange={handleStatusChange}
            sourceKind={docSourceKind}
            onSourceKindChange={handleSourceKindChange}
            onClearFilters={clearFilters}
            onSelectDoc={(id, hit) => void selectDoc(id, hit)}
            onImport={openImport}
            onRebuild={() => void rebuildKb()}
            rebuildBusy={rebuildBusy || source.updating}
            kbBusy={kbBusy}
            onEditKb={openEditKb}
            onDeleteKb={() => setDeleteKbOpen(true)}
            onBackToNav={() => setMobilePane("nav")}
          />
        ) : (
          <KnowledgeScopeStatus
            t={t}
            scope={scope}
            projectId={scopeContext.projectId}
            projects={projects}
            otherScopesHaveBases={scope !== "all" && (stats?.kbCount ?? 0) > 0}
            loading={listsLoading}
            error={listsError}
            onShowAll={() => {
              allScopesButton.current?.focus();
              selectScope("all");
            }}
            onRetry={() => void loadLists(true)}
          />
        )}
      </div>

      {withDetail ? (
        <div className="kb-detail-slot">
          <DocDetailColumn
            t={t}
            doc={selectedDoc}
            loading={detailLoading}
            error={detailError}
            base={selectedBase}
            projectId={docProjectId ?? null}
            projects={projects}
            docBusy={docBusy || source.updating || rebuildBusy}
            linksBusy={linkBusy}
            lastHitOffset={lastHitOffset}
            onClose={closeDocDetail}
            onBackToList={closeDocDetail}
            onRetry={() => {
              if (selectedDocId) void selectDoc(selectedDocId);
            }}
            onReindex={() => void reindexDoc()}
            onDelete={() => {
              if (!selectedDoc || detailLoading || detailError) return;
              setDeleteDocOpen(true);
            }}
            onRemoveLink={(linkId) => void removeLink(linkId)}
            onAddLink={addLink}
            onNotice={(message) => notify(message, "error")}
            diagnosticsRequest={sourceDiagnosticsRequest}
            source={{
              check: source.sourceCheck,
              checking: source.checking,
              error: source.checkError,
              onCheck: () => void source.check(),
              onViewChanges: () => void source.viewChanges(),
            }}
          />
        </div>
      ) : null}

      <KbEditDialog
        t={t}
        open={kbDialog !== null}
        mode={kbDialog?.mode ?? "create"}
        base={kbDialog?.base ?? null}
        projects={projects}
        activeProjectId={activeProjectId}
        defaultProjectId={kbDialog?.context.projectId ?? null}
        busy={kbBusy}
        onClose={() => setKbDialog(null)}
        onSubmit={submitKb}
      />

      <SourceUpdateDialog
        t={t}
        review={source.review}
        busy={source.updating}
        onConfirm={() => void source.update()}
        onCancel={source.cancelReview}
      />

      {importTarget ? (
        <ImportDialog
          key={importTarget.sessionId}
          t={t}
          open
          kind={importTarget.kind}
          kbId={importTarget.kbId}
          onClose={() => setImportTarget((current) => current === importTarget ? null : current)}
          onSubmitted={(report) => void refreshAfterImport(report, importTarget)}
          onOpenDocument={selectDoc}
          canOpenDocument={() => currentSelection(importTarget.context, importTarget.kbId)}
        />
      ) : null}

      <ConfirmDialog
        open={deleteKbOpen}
        title={t("cap.kb.deleteTitle", { name: selectedBase?.name ?? "" })}
        detail={t("cap.kb.deleteDetail")}
        danger
        busy={kbBusy}
        confirmLabel={t("cap.delete")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => void deleteKb()}
        onCancel={() => setDeleteKbOpen(false)}
      />

      <ConfirmDialog
        open={deleteDocOpen}
        title={t("cap.doc.deleteTitle", { name: selectedDoc?.title ?? "" })}
        detail={
          selectedDoc?.sourceMode === "imported"
            ? t("cap.doc.deleteImportedDetail")
            : t("cap.doc.deleteReferenceDetail")
        }
        danger
        busy={docBusy}
        confirmLabel={t("cap.delete")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => void deleteDoc()}
        onCancel={() => setDeleteDocOpen(false)}
      />
    </KnowledgeWorkspaceFrame>
  );
}
