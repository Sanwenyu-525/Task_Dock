//! 知识库专业工作台（v118 整改 / D1）。
//!
//! 三栏业务结构：
//! - 左栏：作用域导航（全部 / 全局 / 当前项目 / 未归属）+ 每库文档/已索引/失败统计；
//! - 中栏：文档列表（分页、query/status/sourceKind 过滤）与真实检索结果；
//! - 右栏：正文阅读、元信息、索引诊断、关联来源追踪。
//!
//! 边界：引用模式只索引原文件；导入模式由知识库托管副本；删除文档不删除用户原文件。
//! 导入报告按 imported/skipped/duplicates/failed 与每条 item reason 如实展示。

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
  type KnowledgeLink,
  type KnowledgeListScope,
  type KnowledgeSearchHit,
  type KnowledgeSearchPage,
  type KnowledgeSourceKind,
  type KnowledgeStats,
} from "../../lib/bridge";
import { errorMessage } from "../../lib/errors";
import { useGlobalSearchStore } from "../../store/useGlobalSearchStore";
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

export default function KnowledgeSection() {
  const { t } = useLocale();
  const projectCtx = useOptionalProjectContext();
  const activeProjectId = projectCtx?.projectId ?? null;

  // ── 作用域与列表状态 ──
  const [scope, setScopeState] = useState<KnowledgeListScope>("all");
  const scopeTouchedRef = useRef(false);
  const [stats, setStats] = useState<KnowledgeStats | null>(null);
  const [bases, setBases] = useState<KnowledgeBase[]>([]);
  const [selectedKbId, setSelectedKbId] = useState<string | null>(null);

  // ── 文档 / 检索状态 ──
  const [docs, setDocs] = useState<KnowledgeDocument[]>([]);
  const [docTotal, setDocTotal] = useState(0);
  const [docOffset, setDocOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [docQuery, setDocQuery] = useState("");
  const [docStatus, setDocStatus] = useState<"" | KnowledgeDocStatus>("");
  const [docSourceKind, setDocSourceKind] = useState<"" | KnowledgeSourceKind>("");
  const [searchResult, setSearchResult] = useState<KnowledgeSearchPage | null>(null);
  const [searchBusy, setSearchBusy] = useState(false);
  const [selectedDoc, setSelectedDoc] = useState<KnowledgeDocumentDetail | null>(null);
  const [lastHitOffset, setLastHitOffset] = useState<number | null>(null);

  // ── 通用状态 ──
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [projects, setProjects] = useState<Array<{ id: string; name: string }>>([]);

  // ── 侧栏折叠 ──
  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [rightCollapsed, setRightCollapsed] = useState(false);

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

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  /** 项目视图下的文档作用域；管理视图保持全量管理权限。 */
  const docProjectId = scope === "project" ? (activeProjectId ?? undefined) : undefined;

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

  const selectScope = useCallback((next: KnowledgeListScope) => {
    scopeTouchedRef.current = true;
    setScopeState(next);
  }, []);

  // ── 知识库列表 ──
  const loadLists = useCallback(
    async (keepSelection = true) => {
      const gen = ++listGenRef.current;
      const current = () => mountedRef.current && listGenRef.current === gen;
      setLoading(true);
      setError(null);
      try {
        const [nextStats, nextBases] = await Promise.all([
          capabilityKnowledgeStats(),
          capabilityKbList(
            undefined,
            undefined,
            scope,
            scope === "project" ? activeProjectId ?? undefined : undefined,
          ),
        ]);
        if (!current()) return;
        setStats(nextStats);
        setBases(nextBases);
        setSelectedKbId((previous) => {
          if (keepSelection && previous && nextBases.some((item) => item.id === previous)) {
            return previous;
          }
          return nextBases[0]?.id ?? null;
        });
      } catch (e) {
        if (!current()) return;
        setError(errorMessage(e));
        setStats(null);
        setBases([]);
        setSelectedKbId(null);
      } finally {
        if (current()) setLoading(false);
      }
    },
    [scope, activeProjectId],
  );

  // 无项目上下文时禁止停留在项目作用域；用户显式切过作用域后尊重其选择。
  useEffect(() => {
    if (scopeTouchedRef.current) {
      if (scope === "project" && !activeProjectId) setScopeState("all");
      return;
    }
    const next: KnowledgeListScope = activeProjectId ? "project" : "all";
    if (next !== scope) setScopeState(next);
  }, [activeProjectId, scope]);

  // 作用域切换：清除不属于新作用域的文档、详情与检索结果。
  const docScopeKey = `${scope}:${docProjectId ?? ""}`;
  useEffect(() => {
    docsGenRef.current += 1;
    detailGenRef.current += 1;
    searchGenRef.current += 1;
    setDocs([]);
    setDocTotal(0);
    setDocOffset(0);
    setHasMore(false);
    setSelectedDoc(null);
    setLastHitOffset(null);
    setSearchResult(null);
    setSearchBusy(false);
    setSelectedKbId(null);
  }, [docScopeKey]);

  // ── 文档列表 ──
  const loadDocs = useCallback(
    async (kbId: string, append: boolean) => {
      const gen = ++docsGenRef.current;
      const current = () => mountedRef.current && docsGenRef.current === gen;
      const offset = append ? docOffset : 0;
      try {
        const page = await capabilityDocumentList(kbId, {
          query: docQuery.trim() || undefined,
          status: docStatus || undefined,
          sourceKind: docSourceKind || undefined,
          offset,
          limit: DOC_PAGE_LIMIT,
          projectId: docProjectId,
        });
        if (!current()) return;
        setDocs((previous) => (append ? [...previous, ...page.documents] : page.documents));
        setDocTotal(page.total);
        setDocOffset(offset + page.documents.length);
        setHasMore(page.hasMore);
      } catch (e) {
        if (!current()) return;
        setError(errorMessage(e));
        setDocs([]);
        setDocTotal(0);
        setHasMore(false);
      }
    },
    [docQuery, docStatus, docSourceKind, docProjectId, docOffset],
  );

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

  useEffect(() => {
    if (!selectedKbId) {
      setDocs([]);
      setDocTotal(0);
      setHasMore(false);
      return;
    }
    searchGenRef.current += 1;
    setSearchBusy(false);
    setSearchResult(null);
    void loadDocs(selectedKbId, false);
  }, [selectedKbId, docQuery, docStatus, docSourceKind, loadDocs]);

  // ── 文档详情 ──
  const selectDoc = useCallback(
    async (id: string, hit?: KnowledgeSearchHit) => {
      const gen = ++detailGenRef.current;
      const current = () => mountedRef.current && detailGenRef.current === gen;
      setLastHitOffset(hit ? hit.chunkOffset : null);
      try {
        const detail = await capabilityDocumentGet(id, docProjectId);
        if (!current()) return;
        setSelectedDoc(detail);
      } catch (e) {
        if (!current()) return;
        setError(errorMessage(e));
        setSelectedDoc(null);
      }
    },
    [docProjectId],
  );

  // 全局搜索「知识」结果定位：一次性落到对应知识库与文档。
  const pendingLocate = useGlobalSearchStore((s) => s.pendingLocate);
  const consumeLocate = useGlobalSearchStore((s) => s.consumeLocate);
  useEffect(() => {
    if (!pendingLocate || pendingLocate.category !== "knowledge") return;
    const docId = pendingLocate.id;
    const kbId = pendingLocate.parentId ?? null;
    consumeLocate();
    if (kbId) setSelectedKbId(kbId);
    void selectDoc(docId);
  }, [pendingLocate, consumeLocate, selectDoc]);

  // ── 检索 ──
  const runSearch = useCallback(async () => {
    const query = docQuery.trim();
    if (!query) {
      setSearchResult(null);
      if (selectedKbId) void loadDocs(selectedKbId, false);
      return;
    }
    const gen = ++searchGenRef.current;
    const current = () => mountedRef.current && searchGenRef.current === gen;
    setSearchBusy(true);
    setError(null);
    try {
      const page = await capabilityKnowledgeSearch(query, {
        kbIds: selectedKbId ? [selectedKbId] : undefined,
        projectId: docProjectId,
        limit: 50,
      });
      if (!current()) return;
      setSearchResult(page);
    } catch (e) {
      if (!current()) return;
      setError(errorMessage(e));
      setSearchResult(null);
    } finally {
      if (current()) setSearchBusy(false);
    }
  }, [docQuery, selectedKbId, docProjectId, loadDocs]);

  // ── 知识库新建 / 编辑 / 归属 ──
  function openCreateKb() {
    setKbDialog({ mode: "create" });
  }

  function openEditKb() {
    if (!selectedBase) return;
    setKbDialog({ mode: "edit" });
  }

  async function submitKb(payload: KbEditPayload) {
    if (!payload.name) {
      setError(t("cap.kb.nameRequired"));
      return;
    }
    if (payload.kind === "project" && !payload.projectId) {
      setError(t("cap.kb.projectRequired"));
      return;
    }
    if (payload.kind === "workspace" && !payload.workspaceId) {
      setError(t("cap.kb.workspaceRequired"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (kbDialog?.mode === "edit" && selectedBase) {
        await capabilityKbUpdate(selectedBase.id, payload);
        setNotice(t("cap.kb.updated"));
      } else {
        const created = await capabilityKbCreate(payload);
        setNotice(t("cap.kb.created"));
        setSelectedKbId(created.id);
      }
      setKbDialog(null);
      await loadLists(true);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function toggleFavorite(base: KnowledgeBase) {
    try {
      await capabilityKbSetFavorite(base.id, !base.favorite);
      await loadLists(true);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function recoverBase(base: KnowledgeBase, target: "global" | "project") {
    const projectId = target === "project" ? activeProjectId : null;
    if (target === "project" && !projectId) {
      setError(t("cap.kb.owner.noProject"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await capabilityKbUpdate(base.id, {
        name: base.name,
        description: base.description,
        kind: target === "project" ? "project" : "personal",
        projectId,
        workspaceId: null,
      });
      setNotice(t("cap.kb.owner.recovered"));
      await loadLists(true);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  // ── 导入完成后刷新列表与文档 ──
  async function refreshAfterImport() {
    await loadLists(true);
    if (selectedKbId) await loadDocs(selectedKbId, false);
  }

  // ── 删除 / 重建 ──
  async function deleteKb() {
    if (!selectedBase) return;
    setBusy(true);
    try {
      const result = await capabilityKbDelete(selectedBase.id);
      setNotice(t("cap.kb.deleteReport", { docs: result.deletedDocs, copies: result.deletedCopies }));
      setDeleteKbOpen(false);
      setSelectedKbId(null);
      setSelectedDoc(null);
      await loadLists(false);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function deleteDoc() {
    if (!selectedDoc) return;
    setBusy(true);
    try {
      const result = await capabilityDocumentDelete(selectedDoc.id);
      setNotice(result.deletedCopy ? t("cap.doc.deletedWithCopy") : t("cap.doc.deletedIndexOnly"));
      setDeleteDocOpen(false);
      setSelectedDoc(null);
      await loadLists(true);
      if (selectedKbId) await loadDocs(selectedKbId, false);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function reindexDoc() {
    if (!selectedDoc) return;
    setBusy(true);
    try {
      await capabilityDocumentReindex(selectedDoc.id);
      await selectDoc(selectedDoc.id);
      setNotice(t("cap.doc.reindexed"));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function rebuildKb() {
    if (!selectedKbId) return;
    setBusy(true);
    try {
      const result = await capabilityKbRebuild(selectedKbId);
      setNotice(t("cap.kb.rebuildReport", { indexed: result.indexed, failed: result.failed }));
      await loadLists(true);
      await loadDocs(selectedKbId, false);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  // ── 关联 ──
  async function addLink(kind: KnowledgeLink["targetKind"], targetId: string, label: string) {
    if (!selectedDoc) return;
    setBusy(true);
    try {
      const links = await capabilityKnowledgeLinkAdd(selectedDoc.id, kind, targetId, label, docProjectId);
      setSelectedDoc((previous) => (previous ? { ...previous, links } : previous));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function removeLink(linkIdValue: string) {
    if (!selectedDoc) return;
    setBusy(true);
    try {
      const links = await capabilityKnowledgeLinkRemove(selectedDoc.id, linkIdValue, docProjectId);
      setSelectedDoc((previous) => (previous ? { ...previous, links } : previous));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="cap-section knowledge-section">
      <KbNavColumn
        t={t}
        scope={scope}
        onScopeChange={selectScope}
        bases={bases}
        projects={projects}
        selectedId={selectedKbId}
        onSelect={setSelectedKbId}
        viewStats={viewStats}
        globalStats={stats}
        loading={loading}
        busy={busy}
        collapsed={leftCollapsed}
        onToggleCollapse={() => setLeftCollapsed((value) => !value)}
        activeProjectId={activeProjectId}
        onToggleFavorite={toggleFavorite}
        onRecover={recoverBase}
        onNewKb={openCreateKb}
      />

      <DocListColumn
        t={t}
        base={selectedBase}
        docs={docs}
        total={docTotal}
        hasMore={hasMore}
        loading={loading}
        activeDocId={selectedDoc?.id ?? null}
        searchResult={searchResult}
        searchBusy={searchBusy}
        query={docQuery}
        onQueryChange={setDocQuery}
        onSearch={() => void runSearch()}
        onClearSearch={() => {
          setDocQuery("");
          setSearchResult(null);
        }}
        status={docStatus}
        onStatusChange={setDocStatus}
        sourceKind={docSourceKind}
        onSourceKindChange={setDocSourceKind}
        onSelectDoc={(id, hit) => void selectDoc(id, hit)}
        onImport={setImportKind}
        onRebuild={() => void rebuildKb()}
        onEditKb={openEditKb}
        onDeleteKb={() => setDeleteKbOpen(true)}
        busy={busy}
        onLoadMore={() => void loadDocs(selectedKbId ?? "", true)}
      />

      <DocDetailColumn
        t={t}
        doc={selectedDoc}
        base={selectedBase}
        projectId={docProjectId ?? null}
        busy={busy}
        lastHitOffset={lastHitOffset}
        collapsed={rightCollapsed}
        onToggleCollapse={() => setRightCollapsed((value) => !value)}
        onClose={() => setSelectedDoc(null)}
        onReindex={() => void reindexDoc()}
        onDelete={() => setDeleteDocOpen(true)}
        onRemoveLink={(linkId) => void removeLink(linkId)}
        onAddLink={(kind, targetId, label) => void addLink(kind, targetId, label)}
      />

      {error ? (
        <div className="cap-warning" role="alert">
          <span>{error}</span>
          <button type="button" className="btn xs" onClick={() => setError(null)}>
            {t("common.close")}
          </button>
        </div>
      ) : null}
      {notice ? <div className="cap-muted kb-notice">{notice}</div> : null}

      <KbEditDialog
        t={t}
        open={kbDialog !== null}
        mode={kbDialog?.mode ?? "create"}
        base={selectedBase}
        projects={projects}
        busy={busy}
        error={error}
        onClose={() => setKbDialog(null)}
        onSubmit={(payload) => void submitKb(payload)}
      />

      <ImportDialog
        t={t}
        open={importKind !== null}
        kind={importKind ?? "file"}
        kbId={selectedKbId}
        busy={busy}
        onClose={() => setImportKind(null)}
        onSubmitted={() => void refreshAfterImport()}
      />

      <ConfirmDialog
        open={deleteKbOpen}
        title={t("cap.kb.deleteTitle", { name: selectedBase?.name ?? "" })}
        detail={t("cap.kb.deleteDetail")}
        danger
        busy={busy}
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
        busy={busy}
        confirmLabel={t("cap.delete")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => void deleteDoc()}
        onCancel={() => setDeleteDocOpen(false)}
      />
    </div>
  );
}
