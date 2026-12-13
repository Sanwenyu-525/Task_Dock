//! 游戏内容对象入口：目录与对象导航；对象工作流和草稿分别由 content/ 的业务组件拥有。
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Layers, Plus, RefreshCw } from "lucide-react";
import {
  ConfirmDialog,
  Dialog,
  EmptyState,
  Select,
} from "../../../components/ui";
import { errorMessage } from "../../../lib/errors";
import useImeComposition from "../../../hooks/useImeComposition";
import {
  gameContentGet,
  gameContentList,
  gameContentSetLifecycle,
} from "./ipc";
import {
  GAME_CONTENT_TYPES,
  gameContentLifecycleLabel,
  gameContentTypeLabel,
  type GameContentDetail,
  type GameContentObject,
  type GameContentObjectType,
} from "./types";
import type { ObjectView } from "./GameObjectWorkbench";
import ContentEditor from "./content/ContentEditor";
import ContentObjectWorkspace from "./content/ContentObjectWorkspace";
import "./game-content.css";

export interface GameContentDialogProps {
  initialView?: ObjectView;
  initialObjectId?: string;
  open: boolean;
  onClose: () => void;
  projectId: string;
  archived: boolean;
}

export default function GameContentDialog(props: GameContentDialogProps) {
  return (
    <ProjectGameContentDialog
      key={`${props.projectId}:${props.open}`}
      {...props}
    />
  );
}

function ProjectGameContentDialog({
  open,
  onClose,
  projectId,
  archived: readonly,
  initialView = "design",
  initialObjectId,
}: GameContentDialogProps) {
  const [objects, setObjects] = useState<GameContentObject[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(open);
  const [error, setError] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState<GameContentObjectType | "">("");
  const [keyword, setKeyword] = useState("");
  const [query, setQuery] = useState("");
  const searchIme = useImeComposition();
  const [listToken, setListToken] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(
    initialObjectId ?? null,
  );
  const [detailSnapshot, setDetail] = useState<GameContentDetail | null>(null);
  const detail =
    detailSnapshot?.object.id === selectedId &&
    detailSnapshot.object.projectId === projectId
      ? detailSnapshot
      : null;
  const [detailLoading, setDetailLoading] = useState(Boolean(initialObjectId));
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailToken, setDetailToken] = useState(0);
  const [editor, setEditor] = useState<{
    object?: GameContentObject;
    parameters?: GameContentDetail["parameters"];
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [objectBusy, setObjectBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pendingArchive, setPendingArchive] =
    useState<GameContentObject | null>(null);
  const navigationBusy = saving || objectBusy;
  const appliedInitialObject = useRef(initialObjectId);
  const activeObject = useRef(selectedId);
  activeObject.current = selectedId;
  const refreshList = useCallback(() => setListToken((n) => n + 1), []);
  const refreshDetail = useCallback(() => setDetailToken((n) => n + 1), []);

  const openDetail = useCallback(
    (id: string) => {
      if (navigationBusy || activeObject.current === id) return;
      setSelectedId(id);
      setDetail(null);
      setDetailError(null);
      setDetailLoading(true);
      setEditor(null);
      setActionError(null);
    },
    [navigationBusy],
  );
  function openCreate() {
    setSelectedId(null);
    setDetail(null);
    setActionError(null);
    setEditor({});
  }
  function backToList() {
    if (!navigationBusy) {
      setSelectedId(null);
      setDetail(null);
      setDetailError(null);
      setActionError(null);
    }
  }
  useEffect(() => {
    if (navigationBusy || appliedInitialObject.current === initialObjectId)
      return;
    appliedInitialObject.current = initialObjectId;
    if (initialObjectId) openDetail(initialObjectId);
  }, [initialObjectId, navigationBusy, openDetail]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    gameContentList({
      projectId,
      objectType: typeFilter || null,
      keyword: query || null,
      limit: 100,
    })
      .then((res) => {
        if (!cancelled) {
          setObjects(res.objects);
          setTotal(res.total);
        }
      })
      .catch((cause) => {
        if (!cancelled) {
          setObjects([]);
          setTotal(0);
          setError(errorMessage(cause));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, projectId, typeFilter, query, listToken]);

  useEffect(() => {
    if (!open || !selectedId) {
      setDetailLoading(false);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    setDetailError(null);
    gameContentGet(selectedId)
      .then((res) => {
        if (cancelled) return;
        if (res.object.id !== selectedId || res.object.projectId !== projectId)
          throw new Error("对象详情与当前项目或对象不匹配");
        setDetail(res);
      })
      .catch((cause) => {
        if (!cancelled) {
          setDetail(null);
          setDetailError(errorMessage(cause));
        }
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, projectId, selectedId, detailToken]);

  async function setLifecycle(object: GameContentObject, archived: boolean) {
    if (navigationBusy) return;
    setSaving(true);
    setActionError(null);
    try {
      await gameContentSetLifecycle({
        id: object.id,
        archived,
        expectedRevision: object.revision,
      });
      setPendingArchive(null);
      refreshList();
      refreshDetail();
    } catch (cause) {
      setActionError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  }
  const editing =
    editor !== null &&
    !readonly &&
    (!editor.object || detail?.object.lifecycleStatus !== "archived");
  const listBody = (
    <>
      <div className="gc-toolbar">
        <Select
          ariaLabel="按类型筛选"
          value={typeFilter || null}
          options={[
            { value: "", label: "全部类型" },
            ...GAME_CONTENT_TYPES.map((type) => ({
              value: type.value,
              label: type.label,
            })),
          ]}
          onChange={(value) =>
            setTypeFilter((value as GameContentObjectType) || "")
          }
          size="sm"
        />
        <input
          className="gc-search"
          type="search"
          value={keyword}
          placeholder="搜索名称、定位名或摘要"
          aria-label="搜索内容对象"
          onChange={(event) => setKeyword(event.target.value)}
          onCompositionStart={searchIme.onCompositionStart}
          onCompositionEnd={searchIme.onCompositionEnd}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || searchIme.isComposing(event)) return;
            setQuery(keyword.trim());
          }}
        />
        <button
          type="button"
          className="ws-btn"
          onClick={() => setQuery(keyword.trim())}
        >
          搜索
        </button>
        {!readonly ? (
          <button
            type="button"
            className="ws-btn ws-btn-primary"
            onClick={openCreate}
          >
            <Plus size={14} /> 新建对象
          </button>
        ) : null}
      </div>

      {loading ? (
        <p className="gc-muted" role="status">
          正在加载内容对象…
        </p>
      ) : error ? (
        <div className="gc-alert" role="alert">
          <AlertTriangle size={14} />
          <span>{error}</span>
          <button
            type="button"
            className="ws-btn ws-btn-quiet"
            onClick={refreshList}
          >
            <RefreshCw size={13} /> 重试
          </button>
        </div>
      ) : objects.length === 0 ? (
        <EmptyState
          title="还没有内容对象"
          hint={
            readonly
              ? "项目已归档，不能新增内容对象。"
              : "先创建系统、机制、关卡或角色，再建立使用与依赖关系；制作事项仍由制作事模块管理。"
          }
          icon={<Layers size={18} />}
        />
      ) : (
        <ul className="gc-list" aria-label="内容对象列表">
          {objects.map((row) => (
            <li key={row.id}>
              <button
                type="button"
                className="gc-row"
                data-testid="game-content-row"
                onClick={() => openDetail(row.id)}
              >
                <span className={`gc-type gc-type--${row.objectType}`}>
                  {gameContentTypeLabel(row.objectType)}
                </span>
                <span className="gc-row-main">
                  <strong>{row.name}</strong>
                  <span className="gc-muted">{row.summary || "无摘要"}</span>
                </span>
                <span
                  className={`gc-lifecycle gc-lifecycle--${row.lifecycleStatus}`}
                >
                  {gameContentLifecycleLabel(row.lifecycleStatus)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {!loading && !error ? (
        <p className="gc-muted" data-testid="game-content-total">
          共 {total} 个对象
        </p>
      ) : null}
    </>
  );

  return (
    <Dialog
      open={open}
      onClose={() => {
        if (!navigationBusy) onClose();
      }}
      title={
        <>
          <Layers size={16} /> 游戏内容对象{" "}
          {readonly && <span className="gc-muted">（项目已归档，只读）</span>}
        </>
      }
      size="lg"
      ariaLabel="游戏内容对象"
    >
      {actionError && !pendingArchive && (
        <div
          className="gc-alert"
          role="alert"
          data-testid="game-content-action-error"
        >
          <AlertTriangle size={14} />
          <span>{actionError}</span>
        </div>
      )}
      {navigationBusy && (
        <p className="gc-muted" role="status">
          操作处理中，完成后可切换对象或关闭。
        </p>
      )}
      {editor && editing ? (
        <ContentEditor
          key={editor.object?.id ?? "new"}
          projectId={projectId}
          object={editor.object}
          parameters={editor.parameters}
          objects={objects}
          onBusyChange={setSaving}
          onCancel={() => setEditor(null)}
          onSaved={(saved) => {
            setEditor(null);
            setDetailLoading(true);
            setDetailError(null);
            setSelectedId(saved.id);
            refreshList();
            refreshDetail();
          }}
        />
      ) : null}
      {selectedId ? (
        <div hidden={editing}>
          {detail ? (
            <ContentObjectWorkspace
              key={detail.object.id}
              detail={detail}
              objects={objects}
              readonly={readonly}
              initialView={initialView}
              parentBusy={saving}
              onBusyChange={setObjectBusy}
              onBack={backToList}
              onEdit={() =>
                setEditor({
                  object: detail.object,
                  parameters: detail.parameters,
                })
              }
              onArchive={() => setPendingArchive(detail.object)}
              onRestore={() => void setLifecycle(detail.object, false)}
              onOpenObject={openDetail}
              onDetailChanged={() => {
                if (activeObject.current === detail.object.id) {
                  refreshDetail();
                  refreshList();
                }
              }}
            />
          ) : detailLoading ? (
            <p className="gc-muted" role="status">
              正在加载对象详情…
            </p>
          ) : detailError ? (
            <div className="gc-alert" role="alert">
              <AlertTriangle size={14} />
              <span>{detailError}</span>
              <button
                type="button"
                className="ws-btn ws-btn-quiet"
                onClick={refreshDetail}
              >
                重试
              </button>
              <button
                type="button"
                className="ws-btn ws-btn-quiet"
                onClick={backToList}
              >
                返回目录
              </button>
            </div>
          ) : null}
        </div>
      ) : !editing ? (
        listBody
      ) : null}
      <ConfirmDialog
        open={pendingArchive !== null}
        title="确认归档"
        danger
        busy={saving}
        confirmLabel="确认归档"
        detail={
          <>
            {pendingArchive &&
              `归档「${pendingArchive.name}」后对象只读；不会删除关联关系与文件。`}
            {actionError && <span role="alert">{actionError}</span>}
          </>
        }
        onConfirm={() => {
          if (pendingArchive) void setLifecycle(pendingArchive, true);
        }}
        onCancel={() => {
          if (!saving) {
            setPendingArchive(null);
            setActionError(null);
          }
        }}
      />
    </Dialog>
  );
}
