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
  Code2,
  ExternalLink,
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
import type { WorkspaceItem } from "../../../lib/bridge";
import {
  gameAssetList,
  gameContentGet,
  gameContentImplementationCreate,
  gameContentImplementationDelete,
  gameContentImplementationList,
  gameContentImplementationOpen,
  gameContentLinkCreate,
  gameContentLinkDelete,
  gameContentLinkList,
  gameContentList,
  gameContentRelationCreate,
  gameContentRelationDelete,
  gameContentSave,
  gameContentSetLifecycle,
  workspaceItemList,
} from "./ipc";
import {
  GAME_CONTENT_DESIGN_STATUSES,
  GAME_CONTENT_FIELD_GROUPS,
  GAME_CONTENT_IMPLEMENTATION_KINDS,
  GAME_CONTENT_IMPLEMENTATION_STATUSES,
  GAME_CONTENT_LIFECYCLES,
  GAME_CONTENT_LINK_KINDS,
  GAME_CONTENT_PARAMETER_TYPES,
  GAME_CONTENT_RELATIONS,
  GAME_CONTENT_TYPES,
  GAME_CONTENT_VERIFICATION_STATUSES,
  assetKindLabel,
  gameContentDesignStatusLabel,
  gameContentImplementationStatusLabel,
  gameContentImplementationKindLabel,
  gameContentLifecycleLabel,
  gameContentParameterTypeLabel,
  gameContentRelationLabel,
  gameContentTypeLabel,
  gameContentVerificationStatusLabel,
  validateGameContentParameterRows,
  type GameAsset,
  type GameContentDesignStatus,
  type GameContentDetail,
  type GameContentFields,
  type GameContentImplementationKind,
  type GameContentImplementationRef,
  type GameContentImplementationStatus,
  type GameContentLifecycle,
  type GameContentLink,
  type GameContentLinkTargetKind,
  type GameContentObject,
  type GameContentObjectType,
  type GameContentParameterDraft,
  type GameContentRelationType,
  type GameContentVerificationStatus,
} from "./types";
import { itemStatusLabel } from "./common";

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
  designStatus: GameContentDesignStatus;
  implementationStatus: GameContentImplementationStatus;
  verificationStatus: GameContentVerificationStatus;
  sortOrder: string;
  revision?: number;
  fields: Partial<GameContentFields>;
  parameterRows: GameContentParameterDraft[];
}

function emptyParameterRow(): GameContentParameterDraft {
  return {
    key: "",
    displayName: "",
    valueType: "number",
    unit: "",
    defaultValue: "",
    minValue: "",
    maxValue: "",
    formula: "",
    designReason: "",
    verificationCriteria: "",
  };
}

function defaultUnitForParameterType(
  valueType: GameContentParameterDraft["valueType"],
): string {
  if (valueType === "seconds") return "s";
  if (valueType === "frames") return "frame";
  if (valueType === "percent") return "%";
  if (valueType === "boolean" || valueType === "text") return "";
  return "";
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
    designStatus: "draft",
    implementationStatus: "not_started",
    verificationStatus: "not_tested",
    sortOrder: "0",
    fields: {},
    parameterRows: [],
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

function formFromObject(
  object: GameContentObject,
  parameters: GameContentDetail["parameters"] = [],
): ContentForm {
  return {
    mode: "edit",
    id: object.id,
    objectType: object.objectType,
    name: object.name,
    slug: object.slug,
    summary: object.summary,
    parentObjectId: object.parentObjectId ?? "",
    lifecycleStatus: object.lifecycleStatus,
    designStatus: object.designStatus,
    implementationStatus: object.implementationStatus,
    verificationStatus: object.verificationStatus,
    sortOrder: String(object.sortOrder),
    revision: object.revision,
    fields: { ...object.fields },
    parameterRows: parameters.map((row) => ({
      key: row.key,
      displayName: row.displayName,
      valueType: row.valueType,
      unit: row.unit,
      defaultValue: row.defaultValue,
      minValue: row.minValue,
      maxValue: row.maxValue,
      formula: row.formula,
      designReason: row.designReason,
      verificationCriteria: row.verificationCriteria,
    })),
  };
}

function linkStatusText(link: GameContentLink): string {
  if (link.targetKind === "item") return itemStatusLabel(link.targetStatus);
  if (link.targetStatus === "available") return "文件存在";
  if (link.targetStatus === "missing") return "文件缺失";
  return "文件状态未知";
}

function implementationStatusText(targetStatus: string): string {
  if (targetStatus === "available") return "文件存在";
  if (targetStatus === "missing") return "文件缺失";
  return "文件状态未知";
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

  // W1：关联目标数据来自既有事项与资源服务；不复制第二套事实。
  const [items, setItems] = useState<WorkspaceItem[]>([]);
  const [assets, setAssets] = useState<GameAsset[]>([]);
  const [linkTargetsLoading, setLinkTargetsLoading] = useState(false);
  const [linkTargetsError, setLinkTargetsError] = useState<string | null>(null);
  const [links, setLinks] = useState<GameContentLink[]>([]);
  const [linkTotal, setLinkTotal] = useState(0);
  const [linksLoading, setLinksLoading] = useState(false);
  const [linksError, setLinksError] = useState<string | null>(null);
  const [linkToken, setLinkToken] = useState(0);
  const [linkKind, setLinkKind] = useState<GameContentLinkTargetKind>("item");
  const [linkTarget, setLinkTarget] = useState("");
  const [linkRole, setLinkRole] = useState("");
  const [linkBusy, setLinkBusy] = useState(false);

  // W3：工程实现引用复用已登记资源；I0 手工登记、I1 系统默认程序打开。
  const [implementationRefs, setImplementationRefs] = useState<
    GameContentImplementationRef[]
  >([]);
  const [implementationTotal, setImplementationTotal] = useState(0);
  const [implementationLoading, setImplementationLoading] = useState(false);
  const [implementationError, setImplementationError] = useState<string | null>(
    null,
  );
  const [implementationToken, setImplementationToken] = useState(0);
  const [implementationKind, setImplementationKind] =
    useState<GameContentImplementationKind>("source");
  const [implementationAsset, setImplementationAsset] = useState("");
  const [implementationRole, setImplementationRole] = useState("");
  const [implementationBusy, setImplementationBusy] = useState(false);
  const [implementationNotice, setImplementationNotice] = useState<string | null>(
    null,
  );

  const refreshList = useCallback(() => setListToken((n) => n + 1), []);
  const refreshDetail = useCallback(() => setDetailToken((n) => n + 1), []);
  const refreshLinks = useCallback(() => setLinkToken((n) => n + 1), []);
  const refreshImplementation = useCallback(
    () => setImplementationToken((n) => n + 1),
    [],
  );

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
      setItems([]);
      setAssets([]);
      setLinkTargetsError(null);
      setLinks([]);
      setLinkTotal(0);
      setLinksError(null);
      setLinkKind("item");
      setLinkTarget("");
      setLinkRole("");
      setImplementationRefs([]);
      setImplementationTotal(0);
      setImplementationError(null);
      setImplementationKind("source");
      setImplementationAsset("");
      setImplementationRole("");
      setImplementationNotice(null);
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

  // 关联目标直接读既有事项与资源登记；资源路径存在性由资源服务返回，不在前端猜测。
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLinkTargetsLoading(true);
    setLinkTargetsError(null);
    Promise.all([workspaceItemList(projectId), gameAssetList(projectId)])
      .then(([itemRes, assetRes]) => {
        if (cancelled) return;
        setItems(itemRes.items);
        setAssets(assetRes.assets);
      })
      .catch((cause) => {
        if (cancelled) return;
        setItems([]);
        setAssets([]);
        setLinkTargetsError(errorMessage(cause));
      })
      .finally(() => {
        if (!cancelled) setLinkTargetsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, projectId]);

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

  useEffect(() => {
    if (!open || !selectedId) {
      setLinks([]);
      setLinkTotal(0);
      setLinksError(null);
      return;
    }
    let cancelled = false;
    setLinksLoading(true);
    setLinksError(null);
    gameContentLinkList({ projectId, objectId: selectedId, limit: 100 })
      .then((res) => {
        if (cancelled) return;
        setLinks(res.links);
        setLinkTotal(res.total);
      })
      .catch((cause) => {
        if (cancelled) return;
        setLinks([]);
        setLinkTotal(0);
        setLinksError(errorMessage(cause));
      })
      .finally(() => {
        if (!cancelled) setLinksLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, projectId, selectedId, linkToken]);

  useEffect(() => {
    if (!open || !selectedId) {
      setImplementationRefs([]);
      setImplementationTotal(0);
      setImplementationError(null);
      return;
    }
    let cancelled = false;
    setImplementationLoading(true);
    setImplementationError(null);
    gameContentImplementationList({ projectId, objectId: selectedId, limit: 100 })
      .then((res) => {
        if (cancelled) return;
        setImplementationRefs(res.refs);
        setImplementationTotal(res.total);
      })
      .catch((cause) => {
        if (cancelled) return;
        setImplementationRefs([]);
        setImplementationTotal(0);
        setImplementationError(errorMessage(cause));
      })
      .finally(() => {
        if (!cancelled) setImplementationLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, projectId, selectedId, implementationToken]);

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

  const linkTargetOptions = useMemo(() => {
    const linked = new Set(
      links.filter((row) => row.targetKind === linkKind).map((row) => row.targetId),
    );
    if (linkKind === "item") {
      return items.map((item) => ({
        value: item.id,
        label: `${item.title}${item.stage ? ` · ${item.stage}` : ""}`,
        hint: itemStatusLabel(item.status),
        disabled: linked.has(item.id),
      }));
    }
    return assets.map((asset) => ({
      value: asset.id,
      label: `${asset.name}（${assetKindLabel(asset.kind)}）`,
      hint: asset.pathExists ? "文件存在" : "文件缺失",
      disabled: linked.has(asset.id),
    }));
  }, [assets, items, linkKind, links]);

  const implementationAssetOptions = useMemo(() => {
    const occupied = new Set([
      ...links
        .filter((row) => row.targetKind === "asset")
        .map((row) => row.targetId),
      ...implementationRefs.map((row) => row.assetId),
    ]);
    return assets.map((asset) => ({
      value: asset.id,
      label: `${asset.name}（${assetKindLabel(asset.kind)}）`,
      hint: occupied.has(asset.id)
        ? "已被此对象关联"
        : asset.pathExists
          ? "文件存在"
          : "文件缺失",
      disabled: occupied.has(asset.id),
    }));
  }, [assets, implementationRefs, links]);

  async function handleSave() {
    if (!form) return;
    const name = form.name.trim();
    if (!name) {
      setActionError("对象名称不能为空");
      return;
    }
    if (form.objectType === "mechanic") {
      const parameterError = validateGameContentParameterRows(form.parameterRows);
      if (parameterError) {
        setActionError(parameterError);
        return;
      }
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
        designStatus: form.designStatus,
        implementationStatus: form.implementationStatus,
        verificationStatus: form.verificationStatus,
        sortOrder: Number(form.sortOrder) || 0,
        expectedRevision: form.mode === "edit" ? form.revision ?? null : null,
        fields: pickTypeFields(form),
        parameterRows: form.objectType === "mechanic" ? form.parameterRows : [],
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

  async function handleCreateLink() {
    if (!detail || !linkTarget) {
      setActionError("请选择要关联的事项或资源");
      return;
    }
    setLinkBusy(true);
    setActionError(null);
    try {
      await gameContentLinkCreate({
        projectId,
        objectId: detail.object.id,
        targetKind: linkKind,
        targetId: linkTarget,
        role: linkRole.trim() || null,
      });
      // 成功后清空目标；失败时保留输入，便于修正后重试。
      setLinkTarget("");
      setLinkRole("");
      refreshLinks();
    } catch (cause) {
      setActionError(errorMessage(cause));
    } finally {
      setLinkBusy(false);
    }
  }

  async function handleDeleteLink(id: string) {
    setLinkBusy(true);
    setActionError(null);
    try {
      await gameContentLinkDelete(id);
      refreshLinks();
    } catch (cause) {
      setActionError(errorMessage(cause));
    } finally {
      setLinkBusy(false);
    }
  }

  async function handleCreateImplementation() {
    if (!detail || !implementationAsset) {
      setActionError("请选择要声明为实现引用的已登记资源");
      return;
    }
    setImplementationBusy(true);
    setActionError(null);
    setImplementationNotice(null);
    try {
      await gameContentImplementationCreate({
        projectId,
        objectId: detail.object.id,
        kind: implementationKind,
        assetId: implementationAsset,
        role: implementationRole.trim() || null,
      });
      setImplementationAsset("");
      setImplementationRole("");
      setImplementationNotice("已添加工程实现引用；只引用资源，不复制文件路径。");
      refreshImplementation();
    } catch (cause) {
      setActionError(errorMessage(cause));
    } finally {
      setImplementationBusy(false);
    }
  }

  async function handleDeleteImplementation(id: string) {
    setImplementationBusy(true);
    setActionError(null);
    setImplementationNotice(null);
    try {
      await gameContentImplementationDelete(id);
      setImplementationNotice("已移除工程实现引用；资源登记与外部文件未删除。");
      refreshImplementation();
    } catch (cause) {
      setActionError(errorMessage(cause));
    } finally {
      setImplementationBusy(false);
    }
  }

  async function handleOpenImplementation(id: string) {
    setImplementationBusy(true);
    setActionError(null);
    setImplementationNotice(null);
    try {
      const result = await gameContentImplementationOpen(id);
      setImplementationNotice(
        `已提交系统默认程序打开（${result.provider}）；返回后仍停留在当前对象。`,
      );
      refreshImplementation();
    } catch (cause) {
      setActionError(errorMessage(cause));
    } finally {
      setImplementationBusy(false);
    }
  }

  function handleRefreshImplementation() {
    setImplementationNotice("正在重新检查文件状态…");
    refreshImplementation();
  }

  function openDetail(objectId: string) {
    setSelectedId(objectId);
    setForm(null);
    setActionError(null);
    setLinkKind("item");
    setLinkTarget("");
    setLinkRole("");
  }

  function openCreate() {
    setSelectedId(null);
    setDetail(null);
    setActionError(null);
    setForm(emptyForm());
  }

  function openEdit(object: GameContentObject, parameters?: GameContentDetail["parameters"]) {
    setActionError(null);
    setForm(formFromObject(object, parameters));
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
                onClick={() => openDetail(row.id)}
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
      <div className="gc-form-title">
        <h3>{gameContentTypeLabel(form.objectType)}设计</h3>
        <p className="gc-muted">
          {form.objectType === "system"
            ? "写清系统目标、玩家体验、规则与依赖；参数化数值请落到机制参数表。"
            : form.objectType === "mechanic"
              ? "写清触发、前置、状态规则与失败分支；所有数值必须带单位与范围。"
              : "写清关卡目标、流程、入口出口、门禁与奖励；实现与验证状态分开记录。"}
        </p>
      </div>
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

      <section className="gc-status-editor" aria-label="研发状态">
        <h4>
          研发状态
          <span className="gc-muted">三态独立：设计定稿、实现完成、验证通过互不替代</span>
        </h4>
        <div className="gc-status-grid">
          <label>
            <span>设计</span>
            <Select
              ariaLabel="设计状态"
              value={form.designStatus}
              options={GAME_CONTENT_DESIGN_STATUSES.map((item) => ({
                value: item.value,
                label: item.label,
              }))}
              onChange={(value) =>
                setForm((prev) =>
                  prev ? { ...prev, designStatus: value as GameContentDesignStatus } : prev,
                )
              }
              size="sm"
            />
          </label>
          <label>
            <span>实现</span>
            <Select
              ariaLabel="实现状态"
              value={form.implementationStatus}
              options={GAME_CONTENT_IMPLEMENTATION_STATUSES.map((item) => ({
                value: item.value,
                label: item.label,
              }))}
              onChange={(value) =>
                setForm((prev) =>
                  prev
                    ? {
                        ...prev,
                        implementationStatus: value as GameContentImplementationStatus,
                      }
                    : prev,
                )
              }
              size="sm"
            />
          </label>
          <label>
            <span>验证</span>
            <Select
              ariaLabel="验证状态"
              value={form.verificationStatus}
              options={GAME_CONTENT_VERIFICATION_STATUSES.map((item) => ({
                value: item.value,
                label: item.label,
              }))}
              onChange={(value) =>
                setForm((prev) =>
                  prev ? { ...prev, verificationStatus: value as GameContentVerificationStatus } : prev,
                )
              }
              size="sm"
            />
          </label>
        </div>
      </section>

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

      {form.objectType === "mechanic" ? (
        <section className="gc-parameter-editor" aria-label="机制参数表">
          <div className="gc-parameter-head">
            <h4>
              机制参数表
              <span className="gc-muted">
                设计值 + 单位 + 范围；参数只描述设计，不采集运行观察值
              </span>
            </h4>
            <button
              type="button"
              className="ws-btn"
              onClick={() =>
                setForm((prev) =>
                  prev
                    ? { ...prev, parameterRows: [...prev.parameterRows, emptyParameterRow()] }
                    : prev,
                )
              }
              disabled={saving}
            >
              <Plus size={13} /> 添加参数
            </button>
          </div>

          {form.parameterRows.length === 0 ? (
            <p className="gc-muted">还没有结构化参数；可先添加冷却、伤害、耐力等设计值。</p>
          ) : (
            <div className="gc-parameter-list">
              {form.parameterRows.map((row, index) => {
                const rowLabel = `第 ${index + 1} 行`;
                return (
                  <div className="gc-parameter-row" key={`parameter-${index}`}>
                    <div className="gc-parameter-grid">
                      <label>
                        <span>key</span>
                        <input
                          value={row.key}
                          maxLength={64}
                          placeholder="cooldown"
                          aria-label={`参数 key ${rowLabel}`}
                          onChange={(event) =>
                            setForm((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    parameterRows: prev.parameterRows.map((item, i) =>
                                      i === index ? { ...item, key: event.target.value } : item,
                                    ),
                                  }
                                : prev,
                            )
                          }
                        />
                      </label>
                      <label>
                        <span>显示名</span>
                        <input
                          value={row.displayName}
                          maxLength={160}
                          placeholder="闪避冷却"
                          aria-label={`参数显示名 ${rowLabel}`}
                          onChange={(event) =>
                            setForm((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    parameterRows: prev.parameterRows.map((item, i) =>
                                      i === index
                                        ? { ...item, displayName: event.target.value }
                                        : item,
                                    ),
                                  }
                                : prev,
                            )
                          }
                        />
                      </label>
                      <label>
                        <span>类型</span>
                        <Select
                          ariaLabel={`参数类型 ${rowLabel}`}
                          value={row.valueType}
                          options={GAME_CONTENT_PARAMETER_TYPES.map((item) => ({
                            value: item.value,
                            label: item.label,
                          }))}
                          onChange={(value) =>
                            setForm((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    parameterRows: prev.parameterRows.map((item, i) =>
                                      i === index
                                        ? {
                                            ...item,
                                            valueType: value as GameContentParameterDraft["valueType"],
                                            unit: defaultUnitForParameterType(
                                              value as GameContentParameterDraft["valueType"],
                                            ),
                                            ...(value === "boolean" || value === "text"
                                              ? { minValue: "", maxValue: "" }
                                              : {}),
                                          }
                                        : item,
                                    ),
                                  }
                                : prev,
                            )
                          }
                          size="sm"
                        />
                      </label>
                      <label>
                        <span>单位</span>
                        <input
                          value={row.unit}
                          maxLength={16}
                          placeholder={
                            GAME_CONTENT_PARAMETER_TYPES.find((item) => item.value === row.valueType)
                              ?.unitHint ?? "单位"
                          }
                          aria-label={`参数单位 ${rowLabel}`}
                          onChange={(event) =>
                            setForm((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    parameterRows: prev.parameterRows.map((item, i) =>
                                      i === index ? { ...item, unit: event.target.value } : item,
                                    ),
                                  }
                                : prev,
                            )
                          }
                        />
                      </label>
                      <label>
                        <span>默认值</span>
                        <input
                          value={row.defaultValue}
                          aria-label={`参数默认值 ${rowLabel}`}
                          onChange={(event) =>
                            setForm((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    parameterRows: prev.parameterRows.map((item, i) =>
                                      i === index
                                        ? { ...item, defaultValue: event.target.value }
                                        : item,
                                    ),
                                  }
                                : prev,
                            )
                          }
                        />
                      </label>
                      <label>
                        <span>最小值</span>
                        <input
                          value={row.minValue}
                          aria-label={`参数最小值 ${rowLabel}`}
                          onChange={(event) =>
                            setForm((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    parameterRows: prev.parameterRows.map((item, i) =>
                                      i === index ? { ...item, minValue: event.target.value } : item,
                                    ),
                                  }
                                : prev,
                            )
                          }
                        />
                      </label>
                      <label>
                        <span>最大值</span>
                        <input
                          value={row.maxValue}
                          aria-label={`参数最大值 ${rowLabel}`}
                          onChange={(event) =>
                            setForm((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    parameterRows: prev.parameterRows.map((item, i) =>
                                      i === index ? { ...item, maxValue: event.target.value } : item,
                                    ),
                                  }
                                : prev,
                            )
                          }
                        />
                      </label>
                      <button
                        type="button"
                        className="ws-btn ws-btn-quiet gc-parameter-remove"
                        aria-label={`删除参数 ${rowLabel}`}
                        onClick={() =>
                          setForm((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  parameterRows: prev.parameterRows.filter((_, i) => i !== index),
                                }
                              : prev,
                          )
                        }
                        disabled={saving}
                      >
                        <Trash2 size={13} /> 删除
                      </button>
                    </div>
                    <label className="gc-form-full">
                      <span>公式 / 取值说明</span>
                      <textarea
                        value={row.formula}
                        rows={2}
                        maxLength={4000}
                        aria-label={`参数公式 ${rowLabel}`}
                        onChange={(event) =>
                          setForm((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  parameterRows: prev.parameterRows.map((item, i) =>
                                    i === index ? { ...item, formula: event.target.value } : item,
                                  ),
                                }
                              : prev,
                          )
                        }
                      />
                    </label>
                    <div className="gc-parameter-notes">
                      <label>
                        <span>设计理由</span>
                        <textarea
                          value={row.designReason}
                          rows={2}
                          maxLength={4000}
                          aria-label={`参数设计理由 ${rowLabel}`}
                          onChange={(event) =>
                            setForm((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    parameterRows: prev.parameterRows.map((item, i) =>
                                      i === index
                                        ? { ...item, designReason: event.target.value }
                                        : item,
                                    ),
                                  }
                                : prev,
                            )
                          }
                        />
                      </label>
                      <label>
                        <span>验证标准</span>
                        <textarea
                          value={row.verificationCriteria}
                          rows={2}
                          maxLength={4000}
                          aria-label={`参数验证标准 ${rowLabel}`}
                          onChange={(event) =>
                            setForm((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    parameterRows: prev.parameterRows.map((item, i) =>
                                      i === index
                                        ? {
                                            ...item,
                                            verificationCriteria: event.target.value,
                                          }
                                        : item,
                                    ),
                                  }
                                : prev,
                            )
                          }
                        />
                      </label>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      ) : null}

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

  const canWriteLinks =
    !readonly && detail !== null && detail.object.lifecycleStatus !== "archived";

  const implementationSection = detail ? (
    <section className="gc-section" aria-label="工程实现引用">
      <h4>
        <Code2 size={14} /> 工程实现
        <span className="gc-muted">共 {implementationTotal} 项</span>
        <button
          type="button"
          className="ws-btn ws-btn-quiet"
          aria-label="刷新工程实现文件状态"
          onClick={handleRefreshImplementation}
          disabled={implementationLoading || implementationBusy}
        >
          <RefreshCw size={13} /> 刷新
        </button>
      </h4>
      <p className="gc-muted">
        引用已登记资源，不复制文件路径；设计版本尚未落地，当前只记录文件与实现角色。
      </p>

      {implementationError ? (
        <div className="gc-alert" role="alert">
          <AlertTriangle size={14} />
          <span>{implementationError}</span>
          <button
            type="button"
            className="ws-btn ws-btn-quiet"
            onClick={refreshImplementation}
          >
            <RefreshCw size={13} /> 重试
          </button>
        </div>
      ) : implementationLoading ? (
        <p className="gc-muted" role="status">正在检查工程实现引用…</p>
      ) : implementationRefs.length === 0 ? (
        <p className="gc-muted">
          还没有工程实现引用；先登记真实文件，再在这里声明源码、配置、场景或资产文件。
        </p>
      ) : (
        <ul className="gc-implementations" aria-label="工程实现引用列表">
          {implementationRefs.map((reference) => (
            <li
              key={reference.id}
              data-testid="game-content-implementation-ref"
              data-status={reference.targetStatus}
            >
              <span className="gc-type">
                {gameContentImplementationKindLabel(reference.kind)}
              </span>
              <span className="gc-impl-main">
                <strong>{reference.targetTitle}</strong>
                <span className="gc-muted">
                  {[
                    assetKindLabel(reference.assetKind),
                    reference.targetPath || "未登记路径",
                    implementationStatusText(reference.targetStatus),
                    reference.role || "未填写角色",
                    "未绑定设计版本",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </span>
              <span
                className="gc-badge gc-impl-status"
                data-status={reference.targetStatus}
              >
                {implementationStatusText(reference.targetStatus)}
              </span>
              {canWriteLinks ? (
                <>
                  <button
                    type="button"
                    className="ws-btn ws-btn-quiet"
                    aria-label="打开工程实现文件"
                    onClick={() => void handleOpenImplementation(reference.id)}
                    disabled={
                      implementationBusy ||
                      reference.targetStatus !== "available"
                    }
                  >
                    <ExternalLink size={13} /> 打开
                  </button>
                  <button
                    type="button"
                    className="ws-btn ws-btn-quiet"
                    aria-label="移除工程实现引用"
                    onClick={() => void handleDeleteImplementation(reference.id)}
                    disabled={implementationBusy}
                  >
                    <Trash2 size={13} />
                  </button>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {implementationNotice ? (
        <p
          className="gc-muted"
          role="status"
          data-testid="implementation-notice"
        >
          {implementationNotice}
        </p>
      ) : null}

      {canWriteLinks ? (
        <>
          <div className="gc-implementation-form">
            <Select
              ariaLabel="实现类型"
              value={implementationKind}
              options={GAME_CONTENT_IMPLEMENTATION_KINDS.map((item) => ({
                value: item.value,
                label: item.label,
              }))}
              onChange={(value) =>
                setImplementationKind(value as GameContentImplementationKind)
              }
              size="sm"
            />
            <Select
              ariaLabel="实现资源"
              value={implementationAsset || null}
              options={implementationAssetOptions}
              placeholder="选择已登记资源"
              onChange={setImplementationAsset}
              size="sm"
            />
            <input
              className="gc-link-role"
              value={implementationRole}
              maxLength={80}
              aria-label="实现角色"
              placeholder="实现角色（可选，如：闪避状态机）"
              onChange={(event) => setImplementationRole(event.target.value)}
            />
            <button
              type="button"
              className="ws-btn"
              onClick={() => void handleCreateImplementation()}
              disabled={implementationBusy || !implementationAsset}
            >
              添加实现引用
            </button>
          </div>
          {linkTargetsLoading ? (
            <p className="gc-muted" role="status">正在加载可引用资源…</p>
          ) : implementationAssetOptions.length === 0 ? (
            <p className="gc-muted">
              暂无可引用资源；先在「游戏资源」模块登记真实文件。
            </p>
          ) : null}
        </>
      ) : (
        <p className="gc-muted">
          {readonly
            ? "项目已归档，工程实现引用只读。"
            : "对象已归档，恢复为草稿后才能修改工程实现引用。"}
        </p>
      )}
    </section>
  ) : null;

  const linkSection = detail ? (
    <section className="gc-section" aria-label="关联事项与文件">
      <h4>
        <Link2 size={14} /> 关联事项与文件
        <span className="gc-muted">共 {linkTotal} 条</span>
      </h4>

      {linkTargetsError ? (
        <div className="gc-alert" role="alert">
          <AlertTriangle size={14} />
          <span>关联候选加载失败：{linkTargetsError}</span>
        </div>
      ) : null}

      {linksLoading ? (
        <p className="gc-muted" role="status">正在加载关联…</p>
      ) : linksError ? (
        <div className="gc-alert" role="alert">
          <AlertTriangle size={14} />
          <span>{linksError}</span>
          <button type="button" className="ws-btn ws-btn-quiet" onClick={refreshLinks}>
            <RefreshCw size={13} /> 重试
          </button>
        </div>
      ) : links.length === 0 ? (
        <p className="gc-muted">还没有关联事项或资源；关联后可从对象反查公共事项与真实文件。</p>
      ) : (
        <ul className="gc-links" aria-label="关联事项与文件列表">
          {links.map((link) => (
            <li key={link.id} data-testid="game-content-link">
              <span className="gc-type">
                {link.targetKind === "item" ? "事项" : "资源"}
              </span>
              <span className="gc-link-main">
                <strong>{link.targetTitle}</strong>
                <span className="gc-muted">
                  {link.targetKind === "item"
                    ? [link.targetSubtitle, linkStatusText(link)].filter(Boolean).join(" · ")
                    : [
                        assetKindLabel(link.targetSubtitle),
                        link.targetPath || "未登记路径",
                        linkStatusText(link),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                </span>
              </span>
              {link.role ? <span className="gc-badge">{link.role}</span> : null}
              {canWriteLinks ? (
                <button
                  type="button"
                  className="ws-btn ws-btn-quiet"
                  aria-label="解除关联"
                  onClick={() => void handleDeleteLink(link.id)}
                  disabled={linkBusy}
                >
                  <Trash2 size={13} />
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {canWriteLinks ? (
        <>
          <div className="gc-link-form">
            <Select
              ariaLabel="关联类型"
              value={linkKind}
              options={GAME_CONTENT_LINK_KINDS.map((item) => ({
                value: item.value,
                label: item.label,
              }))}
              onChange={(value) => {
                setLinkKind(value as GameContentLinkTargetKind);
                setLinkTarget("");
              }}
              size="sm"
            />
            <Select
              ariaLabel="关联目标"
              value={linkTarget || null}
              options={linkTargetOptions}
              placeholder={linkKind === "item" ? "选择制作事项" : "选择已登记资源"}
              onChange={setLinkTarget}
              size="sm"
            />
            <input
              className="gc-link-role"
              value={linkRole}
              maxLength={80}
              aria-label="关联角色"
              placeholder="关联角色（可选）"
              onChange={(event) => setLinkRole(event.target.value)}
            />
            <button
              type="button"
              className="ws-btn"
              onClick={() => void handleCreateLink()}
              disabled={linkBusy || !linkTarget}
            >
              添加关联
            </button>
          </div>
          {linkTargetsLoading ? (
            <p className="gc-muted" role="status">正在加载可关联事项与资源…</p>
          ) : linkTargetOptions.length === 0 ? (
            <p className="gc-muted">
              {linkKind === "item"
                ? "暂无可关联的制作事项；事项在「制作事项」模块维护。"
                : "暂无可关联的资源；先在「游戏资源」模块登记真实文件。"}
            </p>
          ) : null}
        </>
      ) : (
        <p className="gc-muted">
          {readonly
            ? "项目已归档，关联只读。"
            : "对象已归档，恢复为草稿后才能修改关联。"}
        </p>
      )}
    </section>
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
            onClick={() => openEdit(detail.object, detail.parameters)}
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
      <div className="gc-status-summary" aria-label="研发状态" data-testid="game-content-statuses">
        <span className="gc-status-chip gc-status-chip--design">
          设计：{gameContentDesignStatusLabel(detail.object.designStatus)}
        </span>
        <span className="gc-status-chip gc-status-chip--implementation">
          实现：{gameContentImplementationStatusLabel(detail.object.implementationStatus)}
        </span>
        <span className="gc-status-chip gc-status-chip--verification">
          验证：{gameContentVerificationStatusLabel(detail.object.verificationStatus)}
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

      {detail.object.objectType === "mechanic" ? (
        <section className="gc-section" aria-label="机制参数表">
          <h4>
            机制参数
            <span className="gc-muted">共 {detail.parameters.length} 项设计值</span>
          </h4>
          {detail.parameters.length === 0 ? (
            <p className="gc-muted">
              还没有结构化参数；编辑对象可添加冷却、伤害、耐力等单位化设计值。
            </p>
          ) : (
            <ul className="gc-parameter-view" data-testid="game-content-parameters">
              {detail.parameters.map((parameter) => (
                <li key={parameter.id}>
                  <div className="gc-parameter-view-head">
                    <span>
                      <strong>{parameter.displayName}</strong>
                      <span className="gc-muted"> · {parameter.key}</span>
                    </span>
                    <span className="gc-badge">
                      {gameContentParameterTypeLabel(parameter.valueType)}
                      {parameter.unit && parameter.unit !== "%" ? ` · ${parameter.unit}` : ""}
                    </span>
                  </div>
                  <div className="gc-parameter-view-meta">
                    默认 {parameter.defaultValue}
                    {parameter.unit === "%"
                      ? "%"
                      : parameter.unit
                        ? ` ${parameter.unit}`
                        : ""}
                    {parameter.minValue || parameter.maxValue
                      ? ` · 范围 ${parameter.minValue || "−∞"}–${parameter.maxValue || "+∞"}${parameter.unit === "%" ? "%" : parameter.unit ? ` ${parameter.unit}` : ""}`
                      : ""}
                  </div>
                  {parameter.formula ? (
                    <p className="gc-muted">公式：{parameter.formula}</p>
                  ) : null}
                  {parameter.designReason ? (
                    <p className="gc-muted">设计理由：{parameter.designReason}</p>
                  ) : null}
                  {parameter.verificationCriteria ? (
                    <p className="gc-muted">验证标准：{parameter.verificationCriteria}</p>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      {detail.children.length > 0 ? (
        <section className="gc-section" aria-label="子对象">
          <h4>包含的机制</h4>
          <ul className="gc-children">
            {detail.children.map((child) => (
              <li key={child.id}>
                <button
                  type="button"
                  className="gc-link"
                  onClick={() => openDetail(child.id)}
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

      {implementationSection}

      {linkSection}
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
