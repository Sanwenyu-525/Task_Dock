import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { errorMessage } from "../../../../lib/errors";
import { Code2, ExternalLink, Trash2 } from "lucide-react";
import Select from "../../../../components/ui/Select";
import {
  gameContentImplementationCreate,
  gameContentImplementationDelete,
  gameContentImplementationList,
  gameContentImplementationOpen,
} from "../ipc";
import {
  GAME_CONTENT_IMPLEMENTATION_KINDS,
  assetKindLabel,
  gameContentImplementationKindLabel,
  type GameAsset,
  type GameContentDetail,
  type GameContentImplementationKind,
  type GameContentImplementationRef,
  type GameContentLink,
} from "../types";
import { implementationStatusText } from "./contentLabels";

const EMPTY_IMPLEMENTATION_REFS: GameContentImplementationRef[] = [];

export default function ContentImplementation({
  detail,
  readonly,
  assets,
  links,
  targetsLoading: linkTargetsLoading,
  targetsError,
  onChanged,
  onBusyChange,
}: {
  detail: GameContentDetail;
  readonly: boolean;
  assets: GameAsset[];
  links: GameContentLink[];
  targetsLoading: boolean;
  targetsError: string | null;
  onChanged: () => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const projectId = detail.object.projectId;
  const canWriteLinks =
    !readonly && detail.object.lifecycleStatus !== "archived";
  const [actionError, setActionError] = useState<string | null>(null);
  const [implementationToken, setImplementationToken] = useState(0);
  const objectId = detail.object.id;
  const implementationRequest = useMemo(() => ({ projectId, objectId, implementationToken }),
    [projectId, objectId, implementationToken]);
  const [implementationRead, setImplementationRead] = useState<
    { request: typeof implementationRequest; refs: GameContentImplementationRef[]; total: number; error: string | null } | null
  >(null);
  const currentRead = implementationRead?.request === implementationRequest ? implementationRead : null;
  const implementationLoading = currentRead === null;
  const implementationError = currentRead?.error ?? null;
  const implementationRefs = currentRead?.refs ?? EMPTY_IMPLEMENTATION_REFS;
  const implementationTotal = currentRead?.total ?? 0;
  const [implementationKind, setImplementationKind] =
    useState<GameContentImplementationKind>("source");
  const [implementationAsset, setImplementationAsset] = useState("");
  const [implementationRole, setImplementationRole] = useState("");
  const [implementationBusy, setImplementationBusy] = useState(false);
  const [implementationNotice, setImplementationNotice] = useState<
    string | null
  >(null);

  const refreshImplementation = useCallback(
    () => setImplementationToken((n) => n + 1),
    [],
  );
  useEffect(() => {
    const { projectId, objectId } = implementationRequest;
    if (!objectId) return;
    let cancelled = false;
    gameContentImplementationList({ projectId, objectId, limit: 100 })
      .then((res) => {
        if (!cancelled) {
          setImplementationRead({ request: implementationRequest, refs: res.refs, total: res.total, error: null });
        }
      })
      .catch((cause) => {
        if (!cancelled) {
          setImplementationRead({ request: implementationRequest, refs: [], total: 0, error: errorMessage(cause) });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [implementationRequest]);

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

  const implementationPickerBlocked = implementationLoading || implementationError !== null
    || linkTargetsLoading || Boolean(targetsError);
  const canCreateImplementation = canWriteLinks && !implementationBusy && !implementationPickerBlocked
    && implementationAssetOptions.some((option) => option.value === implementationAsset && !option.disabled);

  async function handleCreateImplementation() {
    if (!canCreateImplementation) return;
    setImplementationBusy(true);
    onBusyChange(true);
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
      setImplementationNotice(
        "已添加工程实现引用；只引用资源，不复制文件路径。",
      );
      refreshImplementation();
      onChanged();
    } catch (cause) {
      setActionError(errorMessage(cause));
    } finally {
      setImplementationBusy(false);
      onBusyChange(false);
    }
  }

  async function handleDeleteImplementation(id: string) {
    if (implementationBusy) return;
    setImplementationBusy(true);
    onBusyChange(true);
    setActionError(null);
    setImplementationNotice(null);
    try {
      await gameContentImplementationDelete(id);
      setImplementationNotice("已移除工程实现引用；资源登记与外部文件未删除。");
      refreshImplementation();
      onChanged();
    } catch (cause) {
      setActionError(errorMessage(cause));
    } finally {
      setImplementationBusy(false);
      onBusyChange(false);
    }
  }

  async function handleOpenImplementation(id: string) {
    if (implementationBusy) return;
    setImplementationBusy(true);
    onBusyChange(true);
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
      onBusyChange(false);
    }
  }

  function handleRefreshImplementation() {
    setImplementationNotice("正在重新检查文件状态…");
    refreshImplementation();
  }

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
        引用已登记资源，不复制文件路径；设计版本快照记录当时的字段与参数，但实现引用仍不绑定具体版本。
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
        <p className="gc-muted" role="status">
          正在检查工程实现引用…
        </p>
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
                    onClick={() =>
                      void handleDeleteImplementation(reference.id)
                    }
                    disabled={implementationBusy}
                  >
                    <Trash2 size={13} />
                  </button>
                </>
              ) : null}
              <span className="gc-muted gc-impl-path">
                {reference.targetPath || "未登记路径"}
              </span>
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
              disabled={implementationPickerBlocked}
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
              disabled={!canCreateImplementation}
            >
              添加实现引用
            </button>
          </div>
          {linkTargetsLoading ? (
            <p className="gc-muted" role="status">
              正在加载可引用资源…
            </p>
          ) : !targetsError && implementationAssetOptions.length === 0 ? (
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

  return (
    <>
      {actionError && (
        <p className="gc-alert" role="alert">
          {actionError}
        </p>
      )}
      {implementationSection}
    </>
  );
}
