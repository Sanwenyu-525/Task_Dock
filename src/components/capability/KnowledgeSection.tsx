//! 知识库专业工作台（v118 第一轮 + 第二轮专项整改，2026-12-01）。
//!
//! 三栏业务结构：
//! - 左栏：作用域导航（全部 / 全局 / 当前项目 / 未归属）+ 每库文档/已索引/失败统计；
//! - 中栏：普通文档列表（分页、status/sourceKind 过滤）或全文检索结果；
//! - 右栏：文档工作区（内容预览 / 索引诊断 / 关联资源），仅选中文档时存在。
//!
//! 异步边界：列表、文档、详情、检索各自持有 generation，并额外校验作用域键
//! `scopeKeyRef`（scope + projectId）；切换作用域/知识库/文档或关闭详情都会使旧请求失效。
//! 迟到响应不得覆盖新状态；旧 KB 的重建/重索引结果不得把用户拉回旧文档。
//! 检索草稿与已提交查询分离，输入不会触发普通列表请求。
//!
//! 反馈边界：成功/失败/删除/重建/外链错误统一走全局 Toast；知识库 Grid 只允许
//! nav/docs/detail 三个槽位，通知与弹窗不得参与主 Grid 排版。
//!
//! 安全边界：引用模式只索引原文件；导入模式由知识库托管副本；删除文档不删除用户原文件。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  capabilityDocumentDelete,
  capabilityDocumentGet,
  capabilityDocumentList,
  capabilityDocumentReindex,
  capabilityKbCreate,
  capabilityKbDelete,
  capabilityKbList,
  capabilityKbRebuild,
  capabilityKbSetFavorite,
  capabilityKbUpdate,
  capabilityKnowledgeLinkAdd,
  capabilityKnowledgeLinkRemove,
  capabilityKnowledgeSearch,
  capabilityKnowledgeStats,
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
import DocListColumn from "./knowledge/DocListColumn";
import DocDetailColumn from "./knowledge/DocDetailColumn";
import ImportDialog from "./knowledge/ImportDialog";
import KbEditDialog, { type KbEditPayload } from "./knowledge/KbEditDialog";
import type { ImportKind } from "./knowledge/shared";
import "./knowledge/knowledge.css";

const DOC_PAGE_LIMIT = 50;
const SEARCH_PAGE_LIMIT = 50;

/** 窄窗口步骤式导航：知识库导航 / 文档列表 / 文档详情。 */
export type KnowledgeMobilePane = "nav" | "list" | "detail";

type ToastKind = "info" | "success" | "warning" | "error";

function notify(message: string, kind: ToastKind = "success") {
  useUiStore.getState().showToast(message, { kind });
}

function notifyError(error: unknown) {
  notify(errorMessage(error), "error");
}

export default function KnowledgeSection() {
  const { t } = useLocale();
  const projectCtx = useOptionalProjectContext();
  const activeProjectId = projectCtx?.projectId ?? null;

  // ── 作用域与列表状态 ──
  const [scope, setScopeState] = useState<KnowledgeListScope>(() =>
    activeProjectId ? "project" : "all",
  );
  const scopeTouchedRef = useRef(false);
  const [stats, setStats] = useState<KnowledgeStats | null>(null);
  const [bases, setBases] = useState<KnowledgeBase[]>([]);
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

  // ── 操作状态：按 KB / 文档 / 重建 / 关联 / 列表 / 检索 / 详情分开，互不覆盖 ──
  const [kbBusy, setKbBusy] = useState(false);
  const [docBusy, setDocBusy] = useState(false);
  const [rebuildBusy, setRebuildBusy] = useState(false);
  const [linkBusy, setLinkBusy] = useState(false);
  const [projects, setProjects] = useState<Array<{ id: string; name: string }>>([]);

  // ── 侧栏折叠与窄屏分步 ──
  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [mobilePane, setMobilePane] = useState<KnowledgeMobilePane>("nav");

  // ── 对话框 ──
  const [kbDialog, setKbDialog] = useState<{ mode: "create" | "edit" } | null>(null);
  const [importKind, setImportKind] = useState<ImportKind | null>(null);
  const [deleteKbOpen, setDeleteKbOpen] = useState(false);
  const [deleteDocOpen, setDeleteDocOpen] = useState(false);

  // ── 异步代次隔离：旧响应不得覆盖新作用域/新选择 ──
  const listGenRef = useRef(0);
  const docsGenRef = useRef(0);
  const detailGenRef = useRef(0);
  const searchGenRef = useRef(0);
  const mountedRef = useRef(true);

  // ── 同步引用：请求发出后仍能核对“当前”选择，而不是闭包里的旧值 ──
  const selectedKbIdRef = useRef<string | null>(null);
  const selectedDocIdRef = useRef<string | null>(null);
  const activeSearchQueryRef = useRef<string | null>(null);
  const docStatusRef = useRef<"" | KnowledgeDocStatus>("");
  const docSourceKindRef = useRef<"" | KnowledgeSourceKind>("");
  const docProjectIdRef = useRef<string | undefined>(undefined);
  const searchOffsetRef = useRef(0);
  const searchMoreLockRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  /** 项目视图下的文档作用域；管理视图保持全量管理权限。 */
  const docProjectId = scope === "project" ? (activeProjectId ?? undefined) : undefined;
  const docScopeKey = `${scope}:${docProjectId ?? ""}`;
  const scopeKeyRef = useRef(docScopeKey);
  scopeKeyRef.current = docScopeKey;
  docProjectIdRef.current = docProjectId;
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
  }, []);

  /** 作用域切换的同步失效：列表、选中 KB、文档、检索与分页全部立即清空。 */
  const resetForScopeChange = useCallback(() => {
    listGenRef.current += 1;
    selectedKbIdRef.current = null;
    setSelectedKbId(null);
    resetDocsView();
    resetDetailView();
    resetSearchView();
    setBases([]);
    setListsError(null);
    setListsLoading(true);
    setMobilePane("nav");
  }, [resetDetailView, resetDocsView, resetSearchView]);

  const applyScope = useCallback(
    (next: KnowledgeListScope, markTouched: boolean) => {
      if (markTouched) scopeTouchedRef.current = true;
      const nextProjectId = next === "project" ? (activeProjectId ?? undefined) : undefined;
      // 先更新同步键，再改 React 状态；任何旧请求都会在响应时被 scopeKey 校验拦下。
      scopeKeyRef.current = `${next}:${nextProjectId ?? ""}`;
      docProjectIdRef.current = nextProjectId;
      resetForScopeChange();
      setScopeState(next);
    },
    [activeProjectId, resetForScopeChange],
  );

  const selectScope = useCallback(
    (next: KnowledgeListScope) => {
      if (next === scope) return;
      applyScope(next, true);
    },
    [applyScope, scope],
  );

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
  const loadLists = useCallback(
    async (keepSelection = true) => {
      const gen = ++listGenRef.current;
      const scopeKey = scopeKeyRef.current;
      const requestScope = scope;
      const requestProjectId = scope === "project" ? (activeProjectId ?? undefined) : undefined;
      const current = () =>
        mountedRef.current && listGenRef.current === gen && scopeKeyRef.current === scopeKey;
      setListsLoading(true);
      setListsError(null);
      try {
        const [nextStats, nextBases] = await Promise.all([
          capabilityKnowledgeStats(),
          capabilityKbList(undefined, undefined, requestScope, requestProjectId),
        ]);
        if (!current()) return;
        setStats(nextStats);
        setBases(nextBases);
        const currentKbId = selectedKbIdRef.current;
        const keep = keepSelection && currentKbId && nextBases.some((item) => item.id === currentKbId);
        const nextKbId = keep ? currentKbId : (nextBases[0]?.id ?? null);
        if (nextKbId !== currentKbId) {
          selectKnowledgeBase(nextKbId, "keep");
        }
      } catch (e) {
        if (!current()) return;
        // 错误不能伪装成空列表：保留已有列表与统计，由左栏显示错误/刷新态。
        setListsError(errorMessage(e));
      } finally {
        if (current()) setListsLoading(false);
      }
    },
    [activeProjectId, scope, selectKnowledgeBase],
  );

  // 无项目上下文时禁止停留在项目作用域；用户显式切过作用域后尊重其选择。
  useEffect(() => {
    if (!scopeTouchedRef.current) {
      const next: KnowledgeListScope = activeProjectId ? "project" : "all";
      if (next !== scope) applyScope(next, false);
      return;
    }
    if (scope === "project" && !activeProjectId) applyScope("all", false);
  }, [activeProjectId, scope, applyScope]);

  // 作用域键变化（含项目上下文变化）时再次兜底重置，防止任何入口漏清。
  useEffect(() => {
    resetForScopeChange();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docScopeKey]);

  useEffect(() => {
    void loadLists(false);
  }, [loadLists]);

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
  const loadDocs = useCallback(async (kbId: string, append: boolean) => {
    const gen = ++docsGenRef.current;
    const scopeKey = scopeKeyRef.current;
    const status = docStatusRef.current;
    const sourceKind = docSourceKindRef.current;
    const projectId = docProjectIdRef.current;
    const offset = append ? docOffsetRef.current : 0;
    const current = () =>
      mountedRef.current &&
      docsGenRef.current === gen &&
      scopeKeyRef.current === scopeKey &&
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

  // 选中的知识库变化时加载第一页；过滤变化由事件处理器显式重载。
  useEffect(() => {
    if (!selectedKbId) {
      resetDocsView();
      return;
    }
    void loadDocs(selectedKbId, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedKbId]);

  // ── 文档详情：docId + scopeKey + generation 三重校验 ──
  const selectDoc = useCallback(async (id: string, hit?: KnowledgeSearchHit) => {
    const gen = ++detailGenRef.current;
    const scopeKey = scopeKeyRef.current;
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
      scopeKeyRef.current === scopeKey &&
      selectedDocIdRef.current === id;
    try {
      const detail = await capabilityDocumentGet(id, docProjectIdRef.current);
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
    const scopeKey = scopeKeyRef.current;
    const projectId = docProjectIdRef.current;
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
      scopeKeyRef.current === scopeKey &&
      activeSearchQueryRef.current === trimmed;
    try {
      const page = await capabilityKnowledgeSearch(trimmed, {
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
    const scopeKey = scopeKeyRef.current;
    const projectId = docProjectIdRef.current;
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
      scopeKeyRef.current === scopeKey &&
      activeSearchQueryRef.current === query;
    try {
      const page = await capabilityKnowledgeSearch(query, {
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

  // ── 知识库新建 / 编辑 / 归属 ──
  function openCreateKb() {
    setKbDialog({ mode: "create" });
  }

  function openEditKb() {
    if (!selectedBase) return;
    setKbDialog({ mode: "edit" });
  }

  async function submitKb(payload: KbEditPayload): Promise<boolean> {
    if (kbBusy) return false;
    // 表单校验（名称/项目/工作区必填）由 KbEditDialog 本地展示，父组件不写页面级错误。
    setKbBusy(true);
    try {
      if (kbDialog?.mode === "edit" && selectedBase) {
        await capabilityKbUpdate(selectedBase.id, payload);
        notify(t("cap.kb.updated"), "success");
        setKbDialog(null);
        await loadLists(true);
      } else {
        const created = await capabilityKbCreate(payload);
        setKbDialog(null);
        await loadLists(true);
        selectKnowledgeBase(created.id);
        notify(t("cap.kb.created"), "success");
      }
      return true;
    } catch (e) {
      notifyError(e);
      return false;
    } finally {
      setKbBusy(false);
    }
  }

  async function toggleFavorite(base: KnowledgeBase) {
    if (kbBusy) return;
    setKbBusy(true);
    try {
      await capabilityKbSetFavorite(base.id, !base.favorite);
      notify(
        base.favorite ? t("cap.kb.favorite.removed") : t("cap.kb.favorite.added"),
        "success",
      );
      await loadLists(true);
    } catch (e) {
      notifyError(e);
    } finally {
      setKbBusy(false);
    }
  }

  async function recoverBase(base: KnowledgeBase, target: "global" | "project") {
    if (kbBusy) return;
    const projectId = target === "project" ? activeProjectId : null;
    if (target === "project" && !projectId) {
      notify(t("cap.kb.owner.noProject"), "warning");
      return;
    }
    setKbBusy(true);
    try {
      await capabilityKbUpdate(base.id, {
        name: base.name,
        description: base.description,
        kind: target === "project" ? "project" : "personal",
        projectId,
        workspaceId: null,
      });
      notify(t("cap.kb.owner.recovered"), "success");
      await loadLists(true);
    } catch (e) {
      notifyError(e);
    } finally {
      setKbBusy(false);
    }
  }

  // ── 导入完成后刷新列表与文档；报告在弹窗内展示，Toast 只做页面级摘要 ──
  async function refreshAfterImport(report: KnowledgeImportReport) {
    await loadLists(true);
    const kbId = selectedKbIdRef.current;
    if (kbId) await loadDocs(kbId, false);
    notify(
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
    const kbId = selectedBase.id;
    const kbName = selectedBase.name;
    setKbBusy(true);
    try {
      const result = await capabilityKbDelete(kbId);
      notify(
        t("cap.kb.deleteReport", { name: kbName, docs: result.deletedDocs, copies: result.deletedCopies }),
        "success",
      );
      setDeleteKbOpen(false);
      if (selectedKbIdRef.current === kbId) selectKnowledgeBase(null, "list");
      await loadLists(true);
    } catch (e) {
      notifyError(e);
    } finally {
      setKbBusy(false);
    }
  }

  async function deleteDoc() {
    const docId = selectedDocIdRef.current;
    if (!docId || !selectedDoc || docBusy) return;
    setDocBusy(true);
    try {
      const result = await capabilityDocumentDelete(docId);
      notify(
        result.deletedCopy ? t("cap.doc.deletedWithCopy") : t("cap.doc.deletedIndexOnly"),
        "success",
      );
      setDeleteDocOpen(false);
      if (selectedDocIdRef.current === docId) closeDocDetail();
      await loadLists(true);
      const kbId = selectedKbIdRef.current;
      if (kbId) await loadDocs(kbId, false);
    } catch (e) {
      notifyError(e);
    } finally {
      setDocBusy(false);
    }
  }

  async function reindexDoc() {
    const doc = selectedDoc;
    if (!doc || detailLoading || detailError || docBusy) return;
    const docId = doc.id;
    const kbId = doc.kbId;
    const scopeKey = scopeKeyRef.current;
    const detailGenAtStart = detailGenRef.current;
    setDocBusy(true);
    try {
      await capabilityDocumentReindex(docId);
      notify(t("cap.doc.reindexed"), "success");
      await loadLists(true);
      const stillCurrent = () =>
        mountedRef.current &&
        selectedDocIdRef.current === docId &&
        scopeKeyRef.current === scopeKey &&
        detailGenRef.current === detailGenAtStart;
      if (stillCurrent()) {
        try {
          const detail = await capabilityDocumentGet(docId, docProjectIdRef.current);
          if (stillCurrent()) setSelectedDoc(detail);
        } catch (e) {
          notifyError(e);
        }
      }
      // 只在仍停留在该文档所属 KB 时刷新列表；切库后不得用旧 KB 覆盖新列表。
      if (
        mountedRef.current &&
        scopeKeyRef.current === scopeKey &&
        selectedKbIdRef.current === kbId
      ) {
        await loadDocs(kbId, false);
      }
    } catch (e) {
      notifyError(e);
    } finally {
      setDocBusy(false);
    }
  }

  async function rebuildKb() {
    const kbId = selectedKbIdRef.current;
    if (!kbId || rebuildBusy) return;
    const scopeKey = scopeKeyRef.current;
    setRebuildBusy(true);
    try {
      const result = await capabilityKbRebuild(kbId);
      notify(
        t("cap.kb.rebuildReport", {
          indexed: result.indexed,
          failed: result.failed,
          skipped: result.skipped,
        }),
        result.failed > 0 ? "warning" : "success",
      );
      await loadLists(true);
      // 重建期间用户可能已切库/切作用域：仅当前仍匹配时才刷新文档列表。
      if (
        mountedRef.current &&
        scopeKeyRef.current === scopeKey &&
        selectedKbIdRef.current === kbId
      ) {
        await loadDocs(kbId, false);
      }
    } catch (e) {
      notifyError(e);
    } finally {
      setRebuildBusy(false);
    }
  }

  // ── 关联：docId + detail generation 校验，迟到响应不得写入新文档 ──
  async function addLink(
    kind: KnowledgeLink["targetKind"],
    targetId: string,
    label: string,
  ): Promise<boolean> {
    if (!selectedDoc || linkBusy) return false;
    const docId = selectedDoc.id;
    const gen = detailGenRef.current;
    const scopeKey = scopeKeyRef.current;
    setLinkBusy(true);
    try {
      const links = await capabilityKnowledgeLinkAdd(
        docId,
        kind,
        targetId,
        label,
        docProjectIdRef.current,
      );
      if (
        mountedRef.current &&
        selectedDocIdRef.current === docId &&
        detailGenRef.current === gen &&
        scopeKeyRef.current === scopeKey
      ) {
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
    const docId = selectedDoc.id;
    const gen = detailGenRef.current;
    const scopeKey = scopeKeyRef.current;
    setLinkBusy(true);
    try {
      const links = await capabilityKnowledgeLinkRemove(
        docId,
        linkIdValue,
        docProjectIdRef.current,
      );
      if (
        mountedRef.current &&
        selectedDocIdRef.current === docId &&
        detailGenRef.current === gen &&
        scopeKeyRef.current === scopeKey
      ) {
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
    <div
      className={`cap-section knowledge-section${leftCollapsed ? " nav-collapsed" : ""}${
        withDetail ? " has-detail" : ""
      }`}
      data-pane={mobilePane}
    >
      <div className={`kb-nav-slot${leftCollapsed ? " is-collapsed" : ""}`}>
        <KbNavColumn
          t={t}
          scope={scope}
          onScopeChange={selectScope}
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
          collapsed={leftCollapsed}
          onToggleCollapse={() => setLeftCollapsed((value) => !value)}
          activeProjectId={activeProjectId}
          onToggleFavorite={toggleFavorite}
          onRecover={recoverBase}
          onNewKb={openCreateKb}
        />
        {leftCollapsed ? (
          <button
            type="button"
            className="kb-collapse-rail"
            aria-label={t("cap.kb.expand")}
            title={t("cap.kb.expand")}
            onClick={() => setLeftCollapsed(false)}
          >
            ›
          </button>
        ) : null}
      </div>

      <div className="kb-docs-slot">
        <DocListColumn
          t={t}
          base={selectedBase}
          docs={docs}
          total={docTotal}
          hasMore={hasMore}
          docsLoading={docsLoading}
          docsMoreBusy={docsMoreBusy}
          docsError={docsError}
          listsLoading={listsLoading}
          listsError={listsError}
          globalKbCount={stats?.kbCount ?? null}
          onRetryLists={() => void loadLists(true)}
          onNewKb={openCreateKb}
          onRetryDocs={() => {
            if (selectedKbId) void loadDocs(selectedKbId, false);
          }}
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
          onImport={setImportKind}
          onRebuild={() => void rebuildKb()}
          rebuildBusy={rebuildBusy}
          kbBusy={kbBusy}
          onEditKb={openEditKb}
          onDeleteKb={() => setDeleteKbOpen(true)}
          onLoadMore={() => {
            if (selectedKbId) void loadDocs(selectedKbId, true);
          }}
          onBackToNav={() => setMobilePane("nav")}
        />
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
            docBusy={docBusy}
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
          />
        </div>
      ) : null}

      <KbEditDialog
        t={t}
        open={kbDialog !== null}
        mode={kbDialog?.mode ?? "create"}
        base={selectedBase}
        projects={projects}
        busy={kbBusy}
        onClose={() => setKbDialog(null)}
        onSubmit={submitKb}
      />

      <ImportDialog
        t={t}
        open={importKind !== null}
        kind={importKind ?? "file"}
        kbId={selectedKbId}
        onClose={() => setImportKind(null)}
        onSubmitted={(report) => void refreshAfterImport(report)}
      />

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
    </div>
  );
}
