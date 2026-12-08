import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { errorMessage } from "../../../../lib/errors";
import { Link2, Trash2 } from "lucide-react";
import Select from "../../../../components/ui/Select";
import {
  gameContentLinkCreate,
  gameContentLinkDelete,
  gameContentLinkList,
} from "../ipc";
import {
  GAME_CONTENT_LINK_KINDS,
  assetKindLabel,
  type GameContentDetail,
  type GameContentLink,
  type GameContentLinkTargetKind,
} from "../types";
import { itemStatusLabel } from "../common";
import { linkStatusText } from "./contentLabels";
import ContentImplementation from "./ContentImplementation";
import type { ObjectResources } from "./useObjectResources";

export default function ContentLinks({
  detail,
  readonly,
  resources,
  onChanged,
  onBusyChange,
  onImplementationBusyChange,
}: {
  detail: GameContentDetail;
  readonly: boolean;
  resources: ObjectResources;
  onChanged: () => void;
  onBusyChange: (busy: boolean) => void;
  onImplementationBusyChange: (busy: boolean) => void;
}) {
  const projectId = detail.object.projectId;
  const canWriteLinks =
    !readonly && detail.object.lifecycleStatus !== "archived";
  const {
    items,
    assets,
    loading: linkTargetsLoading,
    error: linkTargetsError,
  } = resources;
  const [actionError, setActionError] = useState<string | null>(null);
  const [links, setLinks] = useState<GameContentLink[]>([]);
  const [linkTotal, setLinkTotal] = useState(0);
  const [linksLoading, setLinksLoading] = useState(true);
  const [linksError, setLinksError] = useState<string | null>(null);
  const [linkToken, setLinkToken] = useState(0);
  const [linkKind, setLinkKind] = useState<GameContentLinkTargetKind>("item");
  const [linkTarget, setLinkTarget] = useState("");
  const [linkRole, setLinkRole] = useState("");
  const [linkBusy, setLinkBusy] = useState(false);

  const refreshLinks = useCallback(() => setLinkToken((n) => n + 1), []);
  useEffect(() => {
    if (!detail.object.id) {
      setLinks([]);
      setLinkTotal(0);
      setLinksError(null);
      return;
    }
    let cancelled = false;
    setLinksLoading(true);
    setLinksError(null);
    gameContentLinkList({ projectId, objectId: detail.object.id, limit: 100 })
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
  }, [projectId, detail.object.id, linkToken]);

  const linkTargetOptions = useMemo(() => {
    const linked = new Set(
      links
        .filter((row) => row.targetKind === linkKind)
        .map((row) => row.targetId),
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

  async function handleCreateLink() {
    if (!linkTarget) {
      setActionError("请选择要关联的事项或资源");
      return;
    }
    if (linkBusy) return;
    setLinkBusy(true);
    onBusyChange(true);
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
      onChanged();
    } catch (cause) {
      setActionError(errorMessage(cause));
    } finally {
      setLinkBusy(false);
      onBusyChange(false);
    }
  }

  async function handleDeleteLink(id: string) {
    if (linkBusy) return;
    setLinkBusy(true);
    onBusyChange(true);
    setActionError(null);
    try {
      await gameContentLinkDelete(id);
      refreshLinks();
      onChanged();
    } catch (cause) {
      setActionError(errorMessage(cause));
    } finally {
      setLinkBusy(false);
      onBusyChange(false);
    }
  }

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
          <button
            type="button"
            className="ws-btn ws-btn-quiet"
            onClick={resources.refresh}
          >
            重试
          </button>
        </div>
      ) : null}

      {linksLoading ? (
        <p className="gc-muted" role="status">
          正在加载关联…
        </p>
      ) : linksError ? (
        <div className="gc-alert" role="alert">
          <AlertTriangle size={14} />
          <span>{linksError}</span>
          <button
            type="button"
            className="ws-btn ws-btn-quiet"
            onClick={refreshLinks}
          >
            <RefreshCw size={13} /> 重试
          </button>
        </div>
      ) : links.length === 0 ? (
        <p className="gc-muted">
          还没有关联事项或资源；关联后可从对象反查公共事项与真实文件。
        </p>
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
                    ? [link.targetSubtitle, linkStatusText(link)]
                        .filter(Boolean)
                        .join(" · ")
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
              disabled={linkTargetsLoading || Boolean(linkTargetsError)}
              value={linkTarget || null}
              options={linkTargetOptions}
              placeholder={
                linkKind === "item" ? "选择制作事项" : "选择已登记资源"
              }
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
              disabled={
                linkBusy ||
                !linkTarget ||
                linkTargetsLoading ||
                Boolean(linkTargetsError)
              }
            >
              添加关联
            </button>
          </div>
          {linkTargetsLoading ? (
            <p className="gc-muted" role="status">
              正在加载可关联事项与资源…
            </p>
          ) : !linkTargetsError && linkTargetOptions.length === 0 ? (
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

  return (
    <>
      {actionError && (
        <p
          className="gc-alert"
          role="alert"
          data-testid="game-content-action-error"
        >
          {actionError}
        </p>
      )}
      {linkSection}
      <ContentImplementation
        detail={detail}
        readonly={readonly}
        assets={assets}
        links={links}
        targetsLoading={linkTargetsLoading}
        targetsError={linkTargetsError}
        onChanged={onChanged}
        onBusyChange={onImplementationBusyChange}
      />
    </>
  );
}
