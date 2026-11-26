//! 游戏内容对象目录（M0，2026-11-26）：概览内嵌入口打开的受控对话框。
//!
//! 边界（docs/game-workspace/13、17、19）：
//! - 只管理 `system` / `mechanic` / `level` 三类内容对象与 `uses_mechanic` / `depends_on` 关系；
//! - 内容对象不是制作事项：这里不创建、不移动、不删除 `workspace_items`；
//! - 项目归档后全部只读（按钮不渲染，不靠后端拒绝）；
//! - 保存后以服务端返回为准刷新，冲突时保留本地输入并提示刷新；
//! - 不渲染任何未实现能力（关系图、画布、引擎跳转、自动执行）。

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Archive,
  ChevronLeft,
  Layers,
  Link2,
  Plus,
  RefreshCw,
  Trash2,
  Undo2,
} from "lucide-react";

import { Dialog } from "../../../components/ui/Dialog";
import EmptyState from "../../../components/ui/EmptyState";
import Select from "../../../components/ui/Select";
import "./game-content.css";
import { errorMessage } from "../../../lib/errors";
import {
  gameContentGet,
  gameContentList,
  gameContentRelationCreate,
  gameContentRelationDelete,
  gameContentSave,
  gameContentSetLifecycle,
} from "./ipc";
import {
  GAME_CONTENT_FIELD_GROUPS,
  GAME_CONTENT_LIFECYCLES,
  GAME_CONTENT_RELATIONS,
  GAME_CONTENT_TYPES,
  gameContentLifecycleLabel,
  gameContentRelationLabel,
  gameContentTypeLabel,
  type GameContentDetail,
  type GameContentFields,
  type GameContentLifecycle,
  type GameContentObject,
  type GameContentObjectType,
  type GameContentRelationType,
} from "./types";

export interface GameContentDialogProps {
  open: boolean;
  onClose: () => void;
  projectId: string;
  /** 项目已归档：所有写入口不渲染。 */
  archived: boolean;
}

interface ContentForm {
  mode: "create" | "edit";
  id?: string;
  objectType: GameContentObjectType;
  name: string;
  slug: string;
  summary: string;
  parentObjectId: string;
  lifecycleStatus: GameContentLifecycle;
  sortOrder: string;
  revision?: number;
  fields: Partial<GameContentFields>;
}

function emptyForm(objectType: GameContentObjectType = "system"): ContentForm {
  return {
    mode: "create",
    objectType,
    name: "",
    slug: "",
    summary: "",
    parentObjectId: "",
    lifecycleStatus: "draft",
    sortOrder: "0",
    fields: {},
  };
}

/** 保存只提交本类型的字段：后端按类型白名单校验，详情接口会带出全部字段（含空串）。 */
function pickTypeFields(form: ContentForm): Partial<GameContentFields> {
  const allowed = new Set(
    GAME_CONTENT_FIELD_GROUPS[form.objectType].map((group) => group.key),
  );
  const picked: Partial<GameContentFields> = {};
  for (const [key, value] of Object.entries(form.fields)) {
    if (!allowed.has(key as keyof GameContentFields)) continue;
    picked[key as keyof GameContentFields] = value ?? "";
  }
  return picked;
}

function formFromObject(object: GameContentObject): ContentForm {
  return {
    mode: "edit",
    id: object.id,
    objectType: object.objectType,
    name: object.name,
    slug: object.slug,
    summary: object.summary,
    parentObjectId: object.parentObjectId ?? "",
    lifecycleStatus: object.lifecycleStatus,
    sortOrder: String(object.sortOrder),
    revision: object.revision,
    fields: { ...object.fields },
  };
}

export default function GameContentDialog({
  open,
  onClose,
  projectId,
  archived,
}: GameContentDialogProps) {
  const readonly = archived;

  const [objects, setObjects] = useState<GameContentObject[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState<GameContentObjectType | "">("");
  const [keyword, setKeyword] = useState("");
  const [query, setQuery] = useState("");
  const [listToken, setListToken] = useState(0);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<GameContentDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailToken, setDetailToken] = useState(0);

  const [form, setForm] = useState<ContentForm | null>(null);
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const [relationType, setRelationType] =
    useState<GameContentRelationType>("uses_mechanic");
  const [relationTarget, setRelationTarget] = useState("");
  const [pendingArchive, setPendingArchive] = useState<GameContentObject | null>(null);

  const refreshList = useCallback(() => setListToken((n) => n + 1), []);
  const refreshDetail = useCallback(() => setDetailToken((n) => n + 1), []);

  useEffect(() => {
    if (!open) {
      setObjects([]);
      setTotal(0);
      setError(null);
      setSelectedId(null);
      setDetail(null);
      setForm(null);
      setActionError(null);
      setKeyword("");
      setQuery("");
      setTypeFilter("");
      return;
    }
  }, [open]);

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
        if (cancelled) return;
        setObjects(res.objects);
        setTotal(res.total);
      })
      .catch((cause) => {
        if (cancelled) return;
        setObjects([]);
        setTotal(0);
        setError(errorMessage(cause));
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
      setDetail(null);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    setDetailError(null);
    gameContentGet(selectedId)
      .then((res) => {
        if (cancelled) return;
        setDetail(res);
      })
      .catch((cause) => {
        if (cancelled) return;
        setDetail(null);
        setDetailError(errorMessage(cause));
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, selectedId, detailToken]);

  const parentOptions = useMemo(() => {
    // M0 只有「系统包含机制」一种父子组合，父级候选只列系统对象。
    return objects
      .filter((row) => row.objectType === "system" && row.id !== selectedId)
      .map((row) => ({ value: row.id, label: row.name }));
  }, [objects, selectedId]);

  const relationTargetOptions = useMemo(() => {
    const selfId = detail?.object.id ?? selectedId;
    return objects
      .filter((row) => row.id !== selfId)
      .map((row) => ({
        value: row.id,
        label: `${row.name}（${gameContentTypeLabel(row.objectType)}）`,
      }));
  }, [objects, detail, selectedId]);

  async function handleSave() {
    if (!form) return;
    const name = form.name.trim();
    if (!name) {
      setActionError("对象名称不能为空");
      return;
    }
    setSaving(true);
    setActionError(null);
    try {
      const saved = await gameContentSave({
        projectId,
        id: form.mode === "edit" ? form.id ?? null : null,
        objectType: form.objectType,
        name,
        slug: form.slug.trim() || null,
        summary: form.summary.trim() || null,
        parentObjectId: form.parentObjectId || null,
        lifecycleStatus: form.lifecycleStatus,
        sortOrder: Number(form.sortOrder) || 0,
        expectedRevision: form.mode === "edit" ? form.revision ?? null : null,
        fields: pickTypeFields(form),
      });
      setForm(null);
      setSelectedId(saved.id);
      refreshList();
      refreshDetail();
    } catch (cause) {
      setActionError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  async function handleArchive(object: GameContentObject) {
    setPendingArchive(null);
    setSaving(true);
    setActionError(null);
    try {
      await gameContentSetLifecycle({
        id: object.id,
        archived: true,
        expectedRevision: object.revision,
      });
      refreshList();
      refreshDetail();
    } catch (cause) {
      setActionError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  async function handleRestore(object: GameContentObject) {
    setSaving(true);
    setActionError(null);
    try {
      await gameContentSetLifecycle({
        id: object.id,
        archived: false,
        expectedRevision: object.revision,
      });
      refreshList();
      refreshDetail();
    } catch (cause) {
      setActionError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  async function handleCreateRelation() {
    if (!detail || !relationTarget) {
      setActionError("请选择关系目标对象");
      return;
    }
    setSaving(true);
    setActionError(null);
    try {
      await gameContentRelationCreate({
        projectId,
        sourceObjectId: detail.object.id,
        targetObjectId: relationTarget,
        relationType,
      });
      setRelationTarget("");
      refreshDetail();
    } catch (cause) {
      setActionError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteRelation(id: string) {
    setSaving(true);
    setActionError(null);
    try {
      await gameContentRelationDelete(id);
      refreshDetail();
    } catch (cause) {
      setActionError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  function openCreate() {
    setSelectedId(null);
    setDetail(null);
    setActionError(null);
    setForm(emptyForm());
  }

  function openEdit(object: GameContentObject) {
    setActionError(null);
    setForm(formFromObject(object));
  }

  const currentType = form?.objectType ?? "system";
  const fieldGroups = GAME_CONTENT_FIELD_GROUPS[currentType];

  const listBody = (
    <>
      <div className="gc-toolbar">
        <Select
          ariaLabel="按类型筛选"
          value={typeFilter || null}
          options={[
            { value: "", label: "全部类型" },
            ...GAME_CONTENT_TYPES.map((type) => ({ value: type.value, label: type.label })),
          ]}
          onChange={(value) => setTypeFilter((value as GameContentObjectType) || "")}
          size="sm"
        />
        <input
          className="gc-search"
          type="search"
          value={keyword}
          placeholder="搜索名称、定位名或摘要"
          aria-label="搜索内容对象"
          onChange={(event) => setKeyword(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") setQuery(keyword.trim());
          }}
        />
        <button type="button" className="ws-btn" onClick={() => setQuery(keyword.trim())}>
          搜索
        </button>
        {!readonly ? (
          <button type="button" className="ws-btn ws-btn-primary" onClick={openCreate}>
            <Plus size={14} /> 新建对象
          </button>
        ) : null}
      </div>

      {loading ? (
        <p className="gc-muted" role="status">正在加载内容对象…</p>
      ) : error ? (
        <div className="gc-alert" role="alert">
          <AlertTriangle size={14} />
          <span>{error}</span>
          <button type="button" className="ws-btn ws-btn-quiet" onClick={refreshList}>
            <RefreshCw size={13} /> 重试
          </button>
        </div>
      ) : objects.length === 0 ? (
        <EmptyState
          title="还没有内容对象"
          hint={
            readonly
              ? "项目已归档，不能新增内容对象。"
              : "先创建系统、机制或关卡，再建立使用与依赖关系；制作事项仍由制作事模块管理。"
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
                onClick={() => {
                  setSelectedId(row.id);
                  setForm(null);
                  setActionError(null);
                }}
              >
                <span className={`gc-type gc-type--${row.objectType}`}>
                  {gameContentTypeLabel(row.objectType)}
                </span>
                <span className="gc-row-main">
                  <strong>{row.name}</strong>
                  <span className="gc-muted">{row.summary || "无摘要"}</span>
                </span>
                <span className={`gc-lifecycle gc-lifecycle--${row.lifecycleStatus}`}>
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

  const formBody = form ? (
    <div className="gc-form" aria-label="内容对象表单">
      <div className="gc-form-grid">
        <label>
          <span>类型</span>
          <Select
            ariaLabel="对象类型"
            value={form.objectType}
            disabled={form.mode === "edit"}
            options={GAME_CONTENT_TYPES.map((type) => ({
              value: type.value,
              label: type.label,
            }))}
            onChange={(value) =>
              setForm((prev) =>
                prev
                  ? {
                      ...prev,
                      objectType: value as GameContentObjectType,
                      fields: {},
                      parentObjectId: "",
                    }
                  : prev,
              )
            }
            size="sm"
          />
        </label>
        <label>
          <span>名称</span>
          <input
            value={form.name}
            maxLength={240}
            aria-label="对象名称"
            onChange={(event) =>
              setForm((prev) => (prev ? { ...prev, name: event.target.value } : prev))
            }
          />
        </label>
        <label>
          <span>定位名（可选）</span>
          <input
            value={form.slug}
            maxLength={120}
            placeholder="小写字母、数字、- 和 _"
            aria-label="对象定位名"
            onChange={(event) =>
              setForm((prev) => (prev ? { ...prev, slug: event.target.value } : prev))
            }
          />
        </label>
        <label>
          <span>生命周期</span>
          <Select
            ariaLabel="生命周期状态"
            value={form.lifecycleStatus}
            options={GAME_CONTENT_LIFECYCLES.filter(
              (item) => item.value !== "archived",
            ).map((item) => ({ value: item.value, label: item.label }))}
            onChange={(value) =>
              setForm((prev) =>
                prev ? { ...prev, lifecycleStatus: value as GameContentLifecycle } : prev,
              )
            }
            size="sm"
          />
        </label>
        {form.objectType === "mechanic" ? (
          <label>
            <span>所属系统（可选）</span>
            <Select
              ariaLabel="所属系统"
              value={form.parentObjectId || null}
              options={[{ value: "", label: "不指定" }, ...parentOptions]}
              onChange={(value) =>
                setForm((prev) => (prev ? { ...prev, parentObjectId: value } : prev))
              }
              size="sm"
            />
          </label>
        ) : null}
        <label>
          <span>排序</span>
          <input
            type="number"
            value={form.sortOrder}
            aria-label="排序"
            onChange={(event) =>
              setForm((prev) => (prev ? { ...prev, sortOrder: event.target.value } : prev))
            }
          />
        </label>
      </div>

      <label className="gc-form-full">
        <span>摘要</span>
        <textarea
          value={form.summary}
          maxLength={1000}
          rows={2}
          aria-label="对象摘要"
          onChange={(event) =>
            setForm((prev) => (prev ? { ...prev, summary: event.target.value } : prev))
          }
        />
      </label>

      {fieldGroups.map((group) => (
        <label key={group.key} className="gc-form-full">
          <span>{group.label}</span>
          <textarea
            value={(form.fields[group.key] as string) ?? ""}
            rows={group.multiline ? 3 : 1}
            maxLength={4000}
            aria-label={group.label}
            onChange={(event) =>
              setForm((prev) =>
                prev
                  ? {
                      ...prev,
                      fields: { ...prev.fields, [group.key]: event.target.value },
                    }
                  : prev,
              )
            }
          />
        </label>
      ))}

      <div className="gc-form-actions">
        <button
          type="button"
          className="ws-btn ws-btn-primary"
          onClick={handleSave}
          disabled={saving}
        >
          {saving ? "保存中…" : form.mode === "create" ? "创建对象" : "保存修改"}
        </button>
        <button type="button" className="ws-btn" onClick={() => setForm(null)} disabled={saving}>
          取消
        </button>
      </div>
    </div>
  ) : null;

  const detailBody = detail ? (
    <div className="gc-detail" aria-label="内容对象详情">
      <div className="gc-detail-head">
        <button
          type="button"
          className="ws-btn ws-btn-quiet"
          onClick={() => {
            setSelectedId(null);
            setForm(null);
            setActionError(null);
          }}
        >
          <ChevronLeft size={14} /> 返回目录
        </button>
        {!readonly && detail.object.lifecycleStatus !== "archived" ? (
          <button
            type="button"
            className="ws-btn"
            onClick={() => openEdit(detail.object)}
            disabled={saving}
          >
            编辑
          </button>
        ) : null}
        {!readonly &&
          (detail.object.lifecycleStatus === "archived" ? (
            <button
              type="button"
              className="ws-btn"
              onClick={() => handleRestore(detail.object)}
              disabled={saving}
            >
              <Undo2 size={14} /> 恢复为草稿
            </button>
          ) : (
            <button
              type="button"
              className="ws-btn ws-btn-danger"
              onClick={() => setPendingArchive(detail.object)}
              disabled={saving}
            >
              <Archive size={14} /> 归档
            </button>
          ))}
      </div>

      <div className="gc-detail-title">
        <span className={`gc-type gc-type--${detail.object.objectType}`}>
          {gameContentTypeLabel(detail.object.objectType)}
        </span>
        <h3>{detail.object.name}</h3>
        <span className="gc-muted">revision {detail.object.revision}</span>
        <span className={`gc-lifecycle gc-lifecycle--${detail.object.lifecycleStatus}`}>
          {gameContentLifecycleLabel(detail.object.lifecycleStatus)}
        </span>
      </div>
      {detail.object.summary ? <p>{detail.object.summary}</p> : null}
      {detail.object.lifecycleStatus === "archived" ? (
        <p className="gc-muted">对象已归档：只读，恢复为草稿后才能编辑。</p>
      ) : null}

      <section className="gc-section" aria-label="对象字段">
        {GAME_CONTENT_FIELD_GROUPS[detail.object.objectType].map((group) => {
          const value = detail.object.fields[group.key] as string;
          if (!value) return null;
          return (
            <div key={group.key} className="gc-field">
              <strong>{group.label}</strong>
              <p>{value}</p>
            </div>
          );
        })}
        {GAME_CONTENT_FIELD_GROUPS[detail.object.objectType].every(
          (group) => !(detail.object.fields[group.key] as string),
        ) ? (
          <p className="gc-muted">还没有填写本类型的结构化字段。</p>
        ) : null}
      </section>

      {detail.children.length > 0 ? (
        <section className="gc-section" aria-label="子对象">
          <h4>包含的机制</h4>
          <ul className="gc-children">
            {detail.children.map((child) => (
              <li key={child.id}>
                <button
                  type="button"
                  className="gc-link"
                  onClick={() => {
                    setSelectedId(child.id);
                    setForm(null);
                  }}
                >
                  {child.name}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="gc-section" aria-label="语义关系">
        <h4>
          <Link2 size={14} /> 关系
        </h4>
        {detail.relations.length === 0 ? (
          <p className="gc-muted">还没有关系；M0 只开放「使用机制」和「依赖」。</p>
        ) : (
          <ul className="gc-relations">
            {detail.relations.map((edge) => {
              const outgoing = edge.sourceObjectId === detail.object.id;
              const other = objects.find((row) =>
                row.id === (outgoing ? edge.targetObjectId : edge.sourceObjectId),
              );
              return (
                <li key={edge.id} data-testid="game-content-relation">
                  <span className="gc-relation-label">
                    {gameContentRelationLabel(edge.relationType)}
                  </span>
                  <span>
                    {outgoing ? "→" : "←"}{" "}
                    {other ? other.name : outgoing ? edge.targetObjectId : edge.sourceObjectId}
                  </span>
                  {!readonly ? (
                    <button
                      type="button"
                      className="ws-btn ws-btn-quiet"
                      aria-label="删除关系"
                      onClick={() => handleDeleteRelation(edge.id)}
                      disabled={saving}
                    >
                      <Trash2 size={13} />
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}

        {!readonly && detail.object.lifecycleStatus !== "archived" ? (
          <div className="gc-relation-form">
            <Select
              ariaLabel="关系类型"
              value={relationType}
              options={GAME_CONTENT_RELATIONS.map((item) => ({
                value: item.value,
                label: item.label,
              }))}
              onChange={(value) => setRelationType(value as GameContentRelationType)}
              size="sm"
            />
            <Select
              ariaLabel="关系目标对象"
              value={relationTarget || null}
              options={relationTargetOptions}
              placeholder="选择目标对象"
              onChange={setRelationTarget}
              size="sm"
            />
            <button
              type="button"
              className="ws-btn"
              onClick={handleCreateRelation}
              disabled={saving || !relationTarget}
            >
              添加关系
            </button>
          </div>
        ) : null}
      </section>
    </div>
  ) : null;

  const detailPlaceholder = detailLoading ? (
    <p className="gc-muted" role="status">正在加载对象详情…</p>
  ) : detailError ? (
    <div className="gc-alert" role="alert">
      <AlertTriangle size={14} />
      <span>{detailError}</span>
      <button type="button" className="ws-btn ws-btn-quiet" onClick={refreshDetail}>
        重试
      </button>
    </div>
  ) : null;

  const actionAlert = actionError ? (
    <div className="gc-alert" role="alert" data-testid="game-content-action-error">
      <AlertTriangle size={14} />
      <span>{actionError}</span>
    </div>
  ) : null;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={
        <>
          <Layers size={16} /> 游戏内容对象
          {readonly ? <span className="gc-muted">（项目已归档，只读）</span> : null}
        </>
      }
      size="lg"
      ariaLabel="游戏内容对象"
    >
      {actionAlert}
      {formBody ?? detailBody ?? listBody}
      {formBody ? null : detailPlaceholder}

      {pendingArchive ? (
        <div className="gc-confirm" role="alertdialog" aria-label="确认归档">
          <p>归档「{pendingArchive.name}」后对象只读；不会删除关联关系与文件。</p>
          <div className="gc-form-actions">
            <button
              type="button"
              className="ws-btn ws-btn-danger"
              onClick={() => handleArchive(pendingArchive)}
              disabled={saving}
            >
              确认归档
            </button>
            <button
              type="button"
              className="ws-btn"
              onClick={() => setPendingArchive(null)}
              disabled={saving}
            >
              取消
            </button>
          </div>
        </div>
      ) : null}
    </Dialog>
  );
}
