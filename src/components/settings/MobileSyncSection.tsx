//! 手机互传页（左侧导航）：局域网配对状态、已授权设备与撤销。
//!
//! 交互约束：
//! - 服务默认关闭；只有用户勾选后才监听局域网（Rust 主管 1s 内生效）；
//! - 配对弹层是 App 根部常驻的全局实例（标题栏快捷入口共用），本分区只负责
//!   打开它并在关闭后刷新状态/设备列表，避免出现两个二维码对话框；
//! - 二维码始终黑模块白底，不跟随主题反色（保证扫码率）；
//! - 撤销设备必须走危险确认框，成功/失败都刷新真实设备列表。
//! - 设备行按固定窗口（2 分钟）展示在线状态；同步是手机发起的无状态请求，
//!   「在线」只表示最近有鉴权请求，不引入可配置的连接时长。
//!
//! 2026-12-16：数据/动作/轮询/确认态全部来自共享内核 `mobile/useMobileSyncCore`
//! （胶囊面板 `capsule/MobileLite` 共用同一份）；本文件只负责完整页的三栏工作区、
//! 详情检查器与 ConfirmDialog 排版。

import { useEffect, useRef, useState } from "react";
import {
  ArrowDownLeft,
  ArrowUpRight,
  Copy,
  FolderOpen,
  PackageCheck,
  PackagePlus,
  QrCode,
  RefreshCw,
  RotateCcw,
  Send,
  Smartphone,
  Trash2,
} from "lucide-react";
import type { MobileFile } from "../../lib/contracts/models";
import { formatBytes } from "../../lib/clipboardUi";
import { isDeviceOnline } from "../../lib/mobilePresence";
import { useLocale } from "../../hooks/useLocale";
import { useFullViewVisible } from "../../hooks/useMainUiVisible";
import { openMobilePairing } from "../../lib/mobilePairing";
import { ConfirmDialog } from "../ui/Dialog";
import { DropdownMenu, NumberInput, Switch } from "../ui";
import Spinner from "../ui/Spinner";
import {
  fileTypeLabel,
  fingerprintLabel,
  formatLastSeen,
  formatShortStamp,
  formatStamp,
  isImageName,
  platformLabel,
  transferProgress,
} from "../mobile/mobileSyncCore";
import { useMobileSyncCore } from "../mobile/useMobileSyncCore";

export default function MobileSyncSection() {
  const { t } = useLocale();
  // 页面级可见性：设置页在工作台里是保活的（keep），切到别的页面后组件仍挂载。
  // 只看 document.hidden 不够——窗口可见但页面被 hidden 时，轮询照样在跑。
  const pageVisible = useFullViewVisible();
  const core = useMobileSyncCore({ visible: pageVisible });
  const {
    status,
    now,
    loading,
    loadError,
    revokeTarget,
    setRevokeTarget,
    revokeBusy,
    confirmRevoke,
    files,
    filesLoading,
    fileBusy,
    deleteTarget,
    setDeleteTarget,
    deleteBusy,
    confirmDeleteFile,
    thumbs,
    groups,
    shelfBusyId,
    shelfFailures,
    enabled,
    port,
    toggleEnabled,
    changePort,
    copyAddress,
    pickFiles,
    openInbox,
    revealFile,
    importToShelf,
    retryImport,
    viewShelfItem,
    groupNameOf,
    deviceNameOf,
    requestThumbnail,
    forgetThumb,
    refresh,
    tone,
    statusLabel,
    canPair,
    fileStatusLabel,
  } = core;
  /**
   * 冷启动首次加载（没有可复用的快照）：用与真实结构同尺寸的骨架占位，
   * 不让「未检测到地址 / 还没有已配对设备 / 0 台」这类假空态先画出来再整体跳成真实内容。
   */
  const initialLoading = loading && !status;

  /** 右栏检查器选中的传输记录；只从真实 files 列表取，不复制一份独立数据。 */
  const [selectedFileId, setSelectedFileId] = useState<string | null>(null);

  // 删除/刷新导致选中记录消失时，右栏回到真实空态，不保留过期详情。
  useEffect(() => {
    if (selectedFileId && !files.some((file) => file.id === selectedFileId)) {
      setSelectedFileId(null);
    }
  }, [files, selectedFileId]);

  const selectedFile = selectedFileId
    ? files.find((file) => file.id === selectedFileId) ?? null
    : null;
  const inspectorRef = useRef<HTMLElement>(null);

  // 选中记录后把详情滚入视野：两栏布局（≤1080px）下详情在列表下方，三栏时
  // 详情已在视野内，block:"nearest" 不会产生多余滚动。遵循减少动态效果偏好。
  useEffect(() => {
    if (!selectedFileId || !inspectorRef.current) return;
    const reduce =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    inspectorRef.current.scrollIntoView?.({
      block: "nearest",
      behavior: reduce ? "auto" : "smooth",
    });
  }, [selectedFileId]);

  // 右栏预览按需拉更高分辨率的真实缩略图；列表缩略图缓存存在时不重复请求。
  useEffect(() => {
    if (!selectedFile || selectedFile.status !== "ready" || !isImageName(selectedFile.name)) return;
    requestThumbnail(selectedFile, 768);
  }, [selectedFile, requestThumbnail]);

  const renderInspector = () => {
    if (!selectedFile) {
      return (
        <div className="mobile-inspector-empty">
          <span className="mobile-inspector-empty-icon" aria-hidden="true">
            <ArrowDownLeft size={16} />
          </span>
          <p>选择一条传输记录查看详情</p>
        </div>
      );
    }

    const thumb = thumbs[selectedFile.id];
    const canShelf = selectedFile.status === "ready" && selectedFile.direction === "to_desktop";
    const imported = Boolean(selectedFile.shelf_item_id);
    const failed = Boolean(shelfFailures[selectedFile.id]);
    const stamp = formatStamp(selectedFile.completed_at ?? selectedFile.created_at);
    const ext = fileTypeLabel(selectedFile.name);

    return (
      <article className="mobile-inspector-card">
        <div className={`mobile-inspector-preview is-${selectedFile.direction}`}>
          {thumb ? (
            <img src={thumb} alt="" draggable={false} />
          ) : selectedFile.direction === "to_phone" ? (
            <ArrowUpRight size={28} aria-hidden="true" />
          ) : (
            <ArrowDownLeft size={28} aria-hidden="true" />
          )}
        </div>
        <h4 className="mobile-inspector-name">{selectedFile.name}</h4>
        <div className="mobile-inspector-facts">
          <span>方向</span>
          <strong>
            {t(
              selectedFile.direction === "to_phone"
                ? "settings.mobileSync.files.toPhone"
                : "settings.mobileSync.files.toDesktop",
            )}
          </strong>
          <span>状态</span>
          <strong>{fileStatusLabel(selectedFile)}</strong>
          <span>大小</span>
          <strong>
            {formatBytes(selectedFile.size)}
            {ext ? ` · ${ext}` : ""}
          </strong>
          {selectedFile.direction === "to_desktop" ? (
            <>
              <span>来源设备</span>
              <strong>{deviceNameOf(selectedFile)}</strong>
            </>
          ) : null}
          <span>时间</span>
          <strong>{stamp ?? "—"}</strong>
          {imported ? (
            <>
              <span>暂存架</span>
              <strong>{groupNameOf(selectedFile)}</strong>
            </>
          ) : null}
        </div>
        {imported ? (
          <p className="mobile-inspector-note is-success">
            <PackageCheck size={12} aria-hidden="true" />
            已导入暂存架
          </p>
        ) : failed ? (
          <p className="mobile-inspector-note is-error" role="alert">
            {shelfFailures[selectedFile.id]}
          </p>
        ) : null}
        <div className="mobile-inspector-actions">
          {selectedFile.status === "ready" ? (
            <button type="button" className="btn sm" onClick={() => void revealFile(selectedFile)}>
              <FolderOpen size={12} aria-hidden="true" /> 打开目录
            </button>
          ) : null}
          {canShelf && !imported ? (
            <button
              type="button"
              className="btn sm primary"
              disabled={shelfBusyId === selectedFile.id}
              onClick={() => void importToShelf(selectedFile, null)}
            >
              <PackagePlus size={12} aria-hidden="true" /> 导入暂存架
            </button>
          ) : null}
          {imported ? (
            <button type="button" className="btn sm" onClick={() => viewShelfItem(selectedFile)}>
              <PackageCheck size={12} aria-hidden="true" /> 查看暂存架
            </button>
          ) : null}
          {failed ? (
            <button
              type="button"
              className="btn sm"
              disabled={shelfBusyId === selectedFile.id}
              onClick={() => void retryImport(selectedFile)}
            >
              <RotateCcw size={12} aria-hidden="true" /> 重试导入
            </button>
          ) : null}
          <button
            type="button"
            className="btn sm danger-ghost"
            onClick={() => setDeleteTarget(selectedFile)}
            aria-label={`${t("mobileCaptureShelf.deleteTransfer")} ${selectedFile.name}`}
          >
            <Trash2 size={12} aria-hidden="true" /> 删除记录
          </button>
        </div>
      </article>
    );
  };

  const renderFileGroup = (direction: MobileFile["direction"], items: MobileFile[]) => {
    if (items.length === 0) return null;
    return (
      <div className="mobile-file-group" key={direction}>
        <div className="mobile-file-group-head">
          <span className="mobile-file-group-title">
            {t(
              direction === "to_phone"
                ? "settings.mobileSync.files.toPhone"
                : "settings.mobileSync.files.toDesktop",
            )}
          </span>
          <span className="mobile-file-group-count">{items.length}</span>
          <span className="mobile-file-group-rule" />
        </div>
        <div className="mobile-file-list">
          {items.map((file) => {
            const stamp = formatShortStamp(file.completed_at ?? file.created_at);
            const thumb = thumbs[file.id];
            const canShelf = file.status === "ready" && file.direction === "to_desktop";
            const imported = Boolean(file.shelf_item_id);
            const failed = Boolean(shelfFailures[file.id]);
            const ext = fileTypeLabel(file.name);
            const progress = transferProgress(file);
            return (
              <div
                className={`mobile-file-item${selectedFileId === file.id ? " is-selected" : ""}`}
                key={file.id}
              >
                <span className={`mobile-file-icon is-${file.direction}`} aria-hidden="true">
                  {thumb ? (
                    <img
                      className="mobile-file-thumb"
                      src={thumb}
                      alt=""
                      loading="lazy"
                      draggable={false}
                      onError={() => forgetThumb(file.id)}
                    />
                  ) : file.direction === "to_phone" ? (
                    <ArrowUpRight size={14} />
                  ) : (
                    <ArrowDownLeft size={14} />
                  )}
                </span>
                <button
                  type="button"
                  className="mobile-file-main"
                  aria-pressed={selectedFileId === file.id}
                  aria-label={`查看 ${file.name}`}
                  onClick={() => setSelectedFileId(file.id)}
                >
                  <span className="mobile-file-name" data-tip={file.name}>
                    {file.name}
                  </span>
                  <span className="mobile-file-meta">
                    {formatBytes(file.size)}
                    {ext ? ` · ${ext}` : ""}
                    {file.direction === "to_desktop"
                      ? ` · ${t("mobileCaptureShelf.device", { device: deviceNameOf(file) })}`
                      : ""}
                    {stamp ? (
                      <>
                        {" · "}
                        {/* 窄列折行时整段时间一起换，不把「12-26 15:29」拆成两截 */}
                        <span className="mobile-file-meta-time">{stamp}</span>
                      </>
                    ) : null}
                  </span>
                </button>
                <span className={`mobile-file-status is-${file.status}`}>
                  {fileStatusLabel(file)}
                </span>
                {imported ? (
                  <span
                    className="mobile-file-shelf-badge is-imported"
                    data-tip={t("mobileCaptureShelf.shelfBadgeImported")}
                  >
                    <PackageCheck size={11} aria-hidden="true" />
                    {t("mobileCaptureShelf.shelfBadgeImportedGroup", { name: groupNameOf(file) })}
                  </span>
                ) : failed ? (
                  <span
                    className="mobile-file-shelf-badge is-failed"
                    role="alert"
                    data-tip={shelfFailures[file.id]}
                  >
                    <RotateCcw size={11} aria-hidden="true" />
                    {t("mobileCaptureShelf.shelfBadgeFailed")}
                  </span>
                ) : canShelf ? (
                  <span className="mobile-file-shelf-badge is-pending">
                    {t("mobileCaptureShelf.shelfBadgePending")}
                  </span>
                ) : null}
                <div className="mobile-file-actions">
                  {file.status === "ready" ? (
                    <button
                      className="icon-btn sm"
                      data-tip={t("settings.mobileSync.files.reveal")}
                      aria-label={`${t("settings.mobileSync.files.reveal")} ${file.name}`}
                      onClick={() => void revealFile(file)}
                    >
                      <FolderOpen size={12} />
                    </button>
                  ) : null}
                  {canShelf && !imported ? (
                    <DropdownMenu
                      menuLabel={t("mobileCaptureShelf.shelfGroupMenu")}
                      placement="bottom-end"
                      disabled={shelfBusyId === file.id}
                      items={[
                        {
                          key: "__default__",
                          label: t("mobileCaptureShelf.shelfDefaultGroup"),
                          onSelect: () => void importToShelf(file, null),
                        },
                        ...groups.map((group) => ({
                          key: group.id,
                          label: group.name,
                          onSelect: () => void importToShelf(file, group.id),
                        })),
                      ]}
                      trigger={({ ref, expanded, onClick, onKeyDown }) => (
                        <button
                          ref={ref}
                          type="button"
                          className="icon-btn sm"
                          data-tip={t("mobileCaptureShelf.shelfAddTip")}
                          aria-label={`${t("mobileCaptureShelf.shelfAdd")} ${file.name}`}
                          aria-haspopup="menu"
                          aria-expanded={expanded}
                          onClick={onClick}
                          onKeyDown={onKeyDown}
                          disabled={shelfBusyId === file.id}
                        >
                          <PackagePlus size={12} />
                        </button>
                      )}
                    />
                  ) : null}
                  {failed && canShelf ? (
                    <button
                      className="icon-btn sm"
                      data-tip={t("mobileCaptureShelf.shelfRetry")}
                      aria-label={`${t("mobileCaptureShelf.shelfRetry")} ${file.name}`}
                      disabled={shelfBusyId === file.id}
                      onClick={() =>
                        void retryImport(file)
                      }
                    >
                      <RotateCcw size={12} />
                    </button>
                  ) : null}
                  {imported ? (
                    <button
                      className="icon-btn sm"
                      data-tip={t("mobileCaptureShelf.shelfView")}
                      aria-label={`${t("mobileCaptureShelf.shelfView")} ${file.name}`}
                      onClick={() => viewShelfItem(file)}
                    >
                      <PackageCheck size={12} />
                    </button>
                  ) : null}
                  <button
                    className="icon-btn sm"
                    data-tip={t("mobileCaptureShelf.deleteTransfer")}
                    aria-label={`${t("mobileCaptureShelf.deleteTransfer")} ${file.name}`}
                    onClick={() => setDeleteTarget(file)}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
                {progress !== null ? (
                  <span
                    className="mobile-file-progress"
                    role="progressbar"
                    aria-valuenow={progress}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label={fileStatusLabel(file)}
                  >
                    <span style={{ width: `${progress}%` }} />
                  </span>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <>
      <div className={`mobile-sync-workspace${selectedFile ? " has-selection" : ""}`}>
        <section className="mobile-sync-workspace__devices" aria-label="设备与连接">
          <div className="mobile-workspace-title-row">
            <h3 className="mobile-workspace-title">设备与连接</h3>
            <span className="mobile-workspace-count">
              {status ? `${status.devices.length} 台` : "…"}
            </span>
            <div className="mobile-workspace-actions">
              <button
                className="btn sm"
                onClick={openMobilePairing}
                disabled={!canPair}
                data-tip={!canPair ? t("settings.mobileSync.pairDisabled") : undefined}
              >
                <QrCode size={12} /> {t("settings.mobileSync.pair")}
              </button>
            </div>
          </div>
      <div className="setting-row">
        <span>{t("settings.mobileSync.enabled")}</span>
        <Switch
          checked={enabled}
          ariaLabel={t("settings.mobileSync.enabled")}
          onChange={(value) => void toggleEnabled(value)}
        />
      </div>
      <div className="setting-note">{t("settings.mobileSync.enabledNote")}</div>

      <div className="setting-row">
        <span>{t("settings.mobileSync.port")}</span>
        <NumberInput
          value={port}
          min={1024}
          max={65535}
          ariaLabel={t("settings.mobileSync.port")}
          onChange={(value) => void changePort(value)}
        />
      </div>

      <div className="setting-row">
        <span>{t("settings.mobileSync.status")}</span>
        <div className="mobile-sync-status">
          <span className={`mobile-sync-dot is-${tone.tone}`} aria-hidden="true" />
          <span className="mobile-sync-status-text">{loading && !status ? "…" : statusLabel}</span>
          <button
            className="icon-btn sm"
            data-tip={t("settings.mobileSync.refresh")}
            aria-label={t("settings.mobileSync.refresh")}
            onClick={() => void refresh()}
            disabled={loading}
          >
            {loading ? <Spinner size={12} /> : <RefreshCw size={12} />}
          </button>
        </div>
      </div>

      <div className="mobile-sync-address-block">
        <span className="mobile-sync-address-label">{t("settings.mobileSync.address")}</span>
        {status?.base_url ? (
          <button
            type="button"
            className="mobile-sync-address-bar"
            data-tip={t("settings.mobileSync.copyAddress")}
            aria-label={`${t("settings.mobileSync.copyAddress")} ${status.base_url}`}
            onClick={() => void copyAddress()}
          >
            <code className="mobile-sync-address-text">{status.base_url}</code>
            <Copy size={13} aria-hidden="true" />
          </button>
        ) : initialLoading ? (
          <span className="mobile-sync-address-skeleton mobile-sync-skeleton" aria-hidden="true" />
        ) : (
          <span className="mobile-sync-address-empty">
            {t("settings.mobileSync.addressUnknown")}
          </span>
        )}
      </div>
      {status?.fingerprint ? (
        <div className="setting-row">
          <span>{t("settings.mobileSync.fingerprint")}</span>
          <code className="mobile-sync-fingerprint">{fingerprintLabel(status.fingerprint)}</code>
        </div>
      ) : initialLoading ? (
        <div className="setting-row mobile-sync-skeleton-row" aria-hidden="true">
          <span className="mobile-sync-skeleton mobile-sync-skeleton-label" />
          <span className="mobile-sync-skeleton mobile-sync-skeleton-value" />
        </div>
      ) : null}

      <div className="mobile-sync-devices-slot">
        {status?.devices.length ? (
          <div className="mobile-sync-devices">
            {status.devices.map((device) => {
            const online = isDeviceOnline(device.last_seen_at, now);
            const seen = formatLastSeen(device.last_seen_at, now);
            const exactSeen = formatStamp(device.last_seen_at);
            return (
              <div className="mobile-sync-device" key={device.id}>
                <span className="mobile-sync-device-icon" aria-hidden="true">
                  <Smartphone size={16} />
                </span>
                <div className="mobile-sync-device-main">
                  <span className="mobile-sync-device-name-line">
                    <span
                      className={`mobile-sync-presence-dot${online ? " is-online" : ""}`}
                      aria-hidden="true"
                    />
                    <span className="mobile-sync-device-name">{device.name}</span>
                  </span>
                  <span
                    className="mobile-sync-device-meta"
                    data-tip={!online && exactSeen ? exactSeen : undefined}
                  >
                    {platformLabel(device.platform)} ·{" "}
                    {online ? (
                      <span
                        className="mobile-sync-device-online"
                        data-tip={t("settings.mobileSync.presenceHint")}
                      >
                        {t("settings.mobileSync.online")}
                      </span>
                    ) : seen ? (
                      <>
                        {t("settings.mobileSync.lastSeen")}{" "}
                        <span className="mobile-sync-device-seen">{seen}</span>
                      </>
                    ) : (
                      t("settings.mobileSync.neverSeen")
                    )}
                  </span>
                </div>
                <button
                  className="btn sm danger-ghost"
                  onClick={() => setRevokeTarget(device)}
                  aria-label={`${t("settings.mobileSync.revoke")} ${device.name}`}
                >
                  {t("settings.mobileSync.revoke")}
                </button>
              </div>
            );
          })}
          </div>
        ) : initialLoading ? (
          <div className="mobile-sync-devices" aria-hidden="true">
            <div className="mobile-sync-device mobile-sync-device-skeleton">
              <span className="mobile-sync-skeleton mobile-sync-skeleton-icon" />
              <div className="mobile-sync-device-main">
                <span className="mobile-sync-skeleton mobile-sync-skeleton-name" />
                <span className="mobile-sync-skeleton mobile-sync-skeleton-meta" />
              </div>
              <span className="mobile-sync-skeleton mobile-sync-skeleton-action" />
            </div>
          </div>
        ) : (
          <div className="mobile-sync-device-empty">
            <div className="setting-note">{t("settings.mobileSync.noDevices")}</div>
          </div>
        )}
      </div>

        </section>

        <section className="mobile-sync-workspace__files" aria-label={t("settings.mobileSync.files.title")}>
          <div className="mobile-workspace-title-row">
            <h3 className="mobile-workspace-title">传输记录</h3>
            <span className="mobile-workspace-count">{files.length} 条</span>
            <div className="mobile-workspace-actions">
              <button className="btn sm" onClick={() => void pickFiles()} disabled={fileBusy}>
                <Send size={12} />
                {fileBusy
                  ? t("settings.mobileSync.files.sending")
                  : t("settings.mobileSync.files.send")}
              </button>
              <button className="btn sm" onClick={() => void openInbox()}>
                <FolderOpen size={12} /> {t("settings.mobileSync.files.openInbox")}
              </button>
            </div>
          </div>

      {filesLoading && files.length === 0 ? (
        <div className="mobile-file-empty" role="status">
          <span className="mobile-file-empty-icon" aria-hidden="true">
            <Spinner size={14} />
          </span>
          <div className="mobile-file-empty-main">
            <span className="mobile-file-empty-title">
              {t("settings.mobileSync.files.loading")}
            </span>
            {/* 与空态说明行同高：加载框切到空态时卡片高度不变。 */}
            <span className="mobile-sync-skeleton mobile-file-loading-line" aria-hidden="true" />
          </div>
        </div>
      ) : files.length === 0 ? (
        <div className="mobile-file-empty">
          <span className="mobile-file-empty-icon" aria-hidden="true">
            <Send size={14} />
          </span>
          <div className="mobile-file-empty-main">
            <span className="mobile-file-empty-title">
              {t("settings.mobileSync.files.empty")}
            </span>
            <span className="mobile-file-empty-hint">
              {t("settings.mobileSync.files.emptyHint")}
            </span>
          </div>
        </div>
      ) : (
        <div className="mobile-file-groups">
          {renderFileGroup(
            "to_phone",
            files.filter((file) => file.direction === "to_phone"),
          )}
          {renderFileGroup(
            "to_desktop",
            files.filter((file) => file.direction === "to_desktop"),
          )}
        </div>
      )}

        </section>

        <aside
          ref={inspectorRef}
          className="mobile-sync-workspace__inspector"
          aria-label="传输详情"
        >
          <div className="mobile-workspace-title-row">
            <h3 className="mobile-workspace-title">传输详情</h3>
            {selectedFile ? (
              <button type="button" className="btn sm" onClick={() => setSelectedFileId(null)}>
                收起
              </button>
            ) : null}
          </div>
          {renderInspector()}
        </aside>
      </div>

      <div className="setting-note mobile-sync-footnote">
        {t("settings.mobileSync.footnote")}
      </div>
      {loadError ? (
        <div className="setting-note mobile-sync-error" role="alert">
          {loadError}
        </div>
      ) : null}

      <ConfirmDialog
        open={revokeTarget !== null}
        title={
          revokeTarget
            ? t("settings.mobileSync.revokeTitle", { name: revokeTarget.name })
            : t("settings.mobileSync.revoke")
        }
        detail={t("settings.mobileSync.revokeDetail")}
        confirmLabel={t("settings.mobileSync.revoke")}
        danger
        busy={revokeBusy}
        onConfirm={() => void confirmRevoke()}
        onCancel={() => setRevokeTarget(null)}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        title={
          deleteTarget
            ? t("mobileCaptureShelf.deleteTransferTitle", { name: deleteTarget.name })
            : t("mobileCaptureShelf.deleteTransfer")
        }
        detail={
          deleteTarget?.shelf_item_id
            ? t("mobileCaptureShelf.deleteTransferDetailImported")
            : t("mobileCaptureShelf.deleteTransferDetail")
        }
        confirmLabel={t("mobileCaptureShelf.deleteTransfer")}
        danger
        busy={deleteBusy}
        onConfirm={() => void confirmDeleteFile()}
        onCancel={() => setDeleteTarget(null)}
      />
    </>
  );
}
