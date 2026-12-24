//! 胶囊 · 手机互传面板的行（**纯展示**，不持有请求状态）。
//!
//! 视觉语言沿用胶囊既有刻度：状态用 `.cap-state`；设备 / 传输 / 投屏会话条目
//! 复用全局 Card（`.cap-card` + `.cap-mobile-item` 行布局，一行一张卡）；行内动作是
//! 透明幽灵按钮（`.cap-mini.is-icon` 28px），破坏性确认复用 `.cap-card.cap-confirm`。
//! 面板被 Win32 区域裁成 340×440，因此这里不用浮层菜单与对话框：
//! 分组选择也是一条面板内卡片（`GroupPickBar`），与 ConfirmBar 同一形态。

import {
  ArrowDownLeft,
  ArrowUpRight,
  Copy,
  FolderOpen,
  MonitorSmartphone,
  PackageCheck,
  PackagePlus,
  QrCode,
  RotateCcw,
  Send,
  Trash2,
  Unplug,
} from "lucide-react";

import type { MobileDevice, MobileFile, ShelfGroup } from "../../lib/contracts/models";
import { isDeviceOnline } from "../../lib/mobilePresence";
import { useLocale } from "../../hooks/useLocale";
import { NumberInput, Switch } from "../ui";
import { transferProgress } from "../mobile/mobileSyncCore";
import {
  castMeta,
  deviceMeta,
  shortFingerprint,
  transferMeta,
  type CastFrameTone,
  type ServiceView,
} from "./MobileLite.compute";
import type { PendingConfirm } from "./MobileLite.useMobilePanel";

/** 服务状态 → `.cap-state` 的状态色（未知/关闭用中性色，不借绿色冒充健康）。 */
const STATE_CLASS: Record<ServiceView["tone"], string> = {
  running: "state-running",
  pending: "state-waiting",
  error: "state-failed",
  stopped: "state-unknown",
};

export function ServiceCard({
  service,
  enabled,
  port,
  fingerprint,
  onToggle,
  onChangePort,
  onCopy,
}: {
  service: ServiceView;
  enabled: boolean;
  port: number;
  fingerprint: string | null;
  onToggle: (next: boolean) => void;
  onChangePort: (value: number) => void;
  onCopy: () => void;
}) {
  const { t } = useLocale();
  return (
    <div className="cap-card cap-mobile-service">
      <div className="cap-mobile-service-head">
        <span className={`cap-state ${STATE_CLASS[service.tone]}`}>{service.label}</span>
        <Switch
          checked={enabled}
          onChange={onToggle}
          ariaLabel={t("capsule.mobile.enable")}
          className="cap-mobile-switch"
        />
      </div>
      {service.meta ? (
        service.address ? (
          <button
            type="button"
            className="cap-mobile-address"
            onClick={onCopy}
            data-tip={t("settings.mobileSync.copyAddress")}
            aria-label={`${t("settings.mobileSync.copyAddress")} ${service.address}`}
          >
            <span className="cap-mobile-address-text">{service.address}</span>
            <Copy size={12} strokeWidth={1.9} aria-hidden="true" />
          </button>
        ) : (
          <p
            className={`cap-mobile-service-meta${
              service.tone === "error" ? " is-error" : ""
            }`}
            data-tip={service.meta}
          >
            {service.meta}
          </p>
        )
      ) : null}
      {enabled ? (
        <div className="cap-mobile-facts">
          <label className="cap-mobile-fact">
            <span>{t("settings.mobileSync.port")}</span>
            <NumberInput
              className="cap-mobile-port"
              inputClassName="input-embedded"
              value={port}
              min={1024}
              max={65535}
              showSteppers={false}
              ariaLabel={t("settings.mobileSync.port")}
              onChange={onChangePort}
            />
          </label>
          {fingerprint ? (
            <span className="cap-mobile-fact">
              <span>{t("settings.mobileSync.fingerprint")}</span>
              <span className="cap-mobile-fingerprint" data-tip={fingerprint}>
                {shortFingerprint(fingerprint)}
              </span>
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function ActionBar({
  sendBusy,
  onPair,
  onSend,
  onInbox,
  onScreen,
}: {
  sendBusy: boolean;
  onPair: () => void;
  onSend: () => void;
  onInbox: () => void;
  onScreen: () => void;
}) {
  const { t } = useLocale();
  return (
    <div className="cap-mobile-actions">
      <button type="button" className="cap-mini" onClick={onPair}>
        <QrCode size={12} aria-hidden="true" />
        {t("capsule.mobile.pair")}
      </button>
      <button type="button" className="cap-mini" onClick={onSend} disabled={sendBusy}>
        <Send size={12} aria-hidden="true" />
        {sendBusy ? t("settings.mobileSync.files.sending") : t("settings.mobileSync.files.send")}
      </button>
      <button
        type="button"
        className="cap-mini is-icon"
        onClick={onInbox}
        aria-label={t("settings.mobileSync.files.openInbox")}
        data-tip={t("settings.mobileSync.files.openInbox")}
      >
        <FolderOpen size={13} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="cap-mini is-icon"
        onClick={onScreen}
        aria-label={t("capsule.mobile.openScreen")}
        data-tip={t("capsule.mobile.openScreen")}
      >
        <MonitorSmartphone size={13} aria-hidden="true" />
      </button>
    </div>
  );
}

export function DeviceRow({
  device,
  now,
  onRevoke,
}: {
  device: MobileDevice;
  now: number;
  onRevoke: (device: MobileDevice) => void;
}) {
  const { t } = useLocale();
  const online = isDeviceOnline(device.last_seen_at, now);
  return (
    <div className="cap-card cap-mobile-item">
      <span
        className={`cap-mobile-presence${online ? " is-online" : ""}`}
        aria-hidden="true"
      />
      <span className="cap-file-text">
        <span className="cap-file-name">{device.name}</span>
        <span className="cap-file-path cap-mobile-meta">{deviceMeta(device, now, t)}</span>
      </span>
      <span className="cap-mobile-acts">
        <button
          type="button"
          className="cap-mini is-icon"
          onClick={() => onRevoke(device)}
          aria-label={`${t("settings.mobileSync.revoke")} ${device.name}`}
          data-tip={t("settings.mobileSync.revoke")}
        >
          <Unplug size={13} aria-hidden="true" />
        </button>
      </span>
    </div>
  );
}

export function TransferRow({
  file,
  thumb,
  failed,
  shelfBusy,
  onReveal,
  onImport,
  onRetry,
  onShelf,
  onDelete,
}: {
  file: MobileFile;
  thumb?: string;
  /** 本轮会话内加入暂存架的失败原因（有值时给重试入口）。 */
  failed?: string;
  shelfBusy: boolean;
  onReveal: (file: MobileFile) => void;
  onImport: (file: MobileFile) => void;
  onRetry: (file: MobileFile) => void;
  onShelf: (file: MobileFile) => void;
  onDelete: (file: MobileFile) => void;
}) {
  const { t } = useLocale();
  const ready = file.status === "ready";
  const imported = Boolean(file.shelf_item_id);
  const canImport = ready && file.direction === "to_desktop" && !imported;
  const progress = transferProgress(file);
  return (
    <div className="cap-card cap-mobile-item">
      <span className="cap-file-icon cap-mobile-iconbox" aria-hidden="true">
        {thumb ? (
          <img className="cap-mobile-thumb" src={thumb} alt="" draggable={false} />
        ) : file.direction === "to_phone" ? (
          <ArrowUpRight size={15} />
        ) : (
          <ArrowDownLeft size={15} />
        )}
      </span>
      <span className="cap-file-text">
        <span className="cap-file-name">{file.name}</span>
        <span
          className={`cap-file-path cap-mobile-meta${file.status === "failed" || failed ? " is-error" : ""}`}
          data-tip={failed || undefined}
        >
          {transferMeta(file, t)}
        </span>
        {progress !== null ? (
          <span
            className="cap-mobile-progress"
            role="progressbar"
            aria-valuenow={progress}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={transferMeta(file, t)}
          >
            <span style={{ width: `${progress}%` }} />
          </span>
        ) : null}
      </span>
      <span className="cap-mobile-acts">
        {ready ? (
          <button
            type="button"
            className="cap-mini is-icon"
            onClick={() => onReveal(file)}
            aria-label={`${t("settings.mobileSync.files.reveal")} ${file.name}`}
            data-tip={t("settings.mobileSync.files.reveal")}
          >
            <FolderOpen size={13} aria-hidden="true" />
          </button>
        ) : null}
        {canImport ? (
          <button
            type="button"
            className="cap-mini is-icon"
            onClick={() => onImport(file)}
            disabled={shelfBusy}
            aria-label={`${t("mobileCaptureShelf.shelfAdd")} ${file.name}`}
            data-tip={t("mobileCaptureShelf.shelfAddTip")}
          >
            <PackagePlus size={13} aria-hidden="true" />
          </button>
        ) : null}
        {failed && canImport ? (
          <button
            type="button"
            className="cap-mini is-icon"
            onClick={() => onRetry(file)}
            disabled={shelfBusy}
            aria-label={`${t("mobileCaptureShelf.shelfRetry")} ${file.name}`}
            data-tip={failed}
          >
            <RotateCcw size={13} aria-hidden="true" />
          </button>
        ) : null}
        {imported ? (
          <button
            type="button"
            className="cap-mini is-icon is-ok"
            onClick={() => onShelf(file)}
            aria-label={`${t("mobileCaptureShelf.shelfView")} ${file.name}`}
            data-tip={t("mobileCaptureShelf.shelfBadgeImported")}
          >
            <PackageCheck size={13} aria-hidden="true" />
          </button>
        ) : null}
        <button
          type="button"
          className="cap-mini is-icon cap-confirm-danger"
          onClick={() => onDelete(file)}
          aria-label={`${t("settings.mobileSync.files.delete")} ${file.name}`}
          data-tip={t("settings.mobileSync.files.delete")}
        >
          <Trash2 size={13} aria-hidden="true" />
        </button>
      </span>
    </div>
  );
}

export function CastRow({
  deviceName,
  width,
  height,
  fps,
  tone,
  frameUrl,
  busy,
  onExpand,
  onOpenFull,
  onStop,
}: {
  deviceName: string;
  width: number;
  height: number;
  fps: number;
  /** 画面状态：live（实时）/ frozen（超过 5s 没新帧）/ waiting（还没收到首帧）。 */
  tone: CastFrameTone;
  /** 最新一帧（data URL，节流到 ~2fps）；没有帧时显示占位图标。 */
  frameUrl: string | null;
  busy: boolean;
  /** 点缩略图：进面板内沉浸预览（不跳完整页）。 */
  onExpand: () => void;
  /** 直达完整页投屏窗格。 */
  onOpenFull: () => void;
  onStop: () => void;
}) {
  const { t } = useLocale();
  return (
    <div className="cap-card cap-mobile-item">
      <span
        className={`cap-mobile-presence ${
          tone === "frozen" ? "is-frozen" : tone === "live" ? "is-live" : ""
        }`}
        aria-hidden="true"
      />
      <button
        type="button"
        className={`cap-mobile-castthumb is-${tone}`}
        onClick={onExpand}
        aria-label={`${t("capsule.mobile.castExpand")} · ${deviceName}`}
        data-tip={t("capsule.mobile.castExpand")}
      >
        {frameUrl ? (
          <img className="cap-mobile-castimg" src={frameUrl} alt="" draggable={false} />
        ) : (
          <MonitorSmartphone size={14} strokeWidth={1.7} aria-hidden="true" />
        )}
        <span className="cap-mobile-castdot" aria-hidden="true" />
      </button>
      <span className="cap-file-text">
        <span className="cap-file-name">
          {t("capsule.mobile.castLive")} · {deviceName}
        </span>
        <span className="cap-file-path cap-mobile-meta">
          {castMeta({ width, height, fps, tone }, t)}
        </span>
      </span>
      <span className="cap-mobile-acts">
        <button
          type="button"
          className="cap-mini is-icon"
          onClick={onOpenFull}
          aria-label={t("capsule.mobile.castView")}
          data-tip={t("capsule.mobile.castView")}
        >
          <MonitorSmartphone size={13} aria-hidden="true" />
        </button>
        <button type="button" className="cap-mini" onClick={onStop} disabled={busy}>
          {t("capsule.mobile.castStop")}
        </button>
      </span>
    </div>
  );
}

/** 面板内破坏性确认条：撤销设备 / 删除传输记录共用，同一时刻只显示一条。 */
export function ConfirmBar({
  confirm,
  busy,
  onConfirm,
  onCancel,
}: {
  confirm: PendingConfirm;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useLocale();
  const device = confirm.kind === "device";
  return (
    <div
      className="cap-card cap-confirm"
      role="alertdialog"
      aria-label={
        device
          ? t("settings.mobileSync.revokeTitle", { name: confirm.name })
          : t("settings.mobileSync.files.deleteTitle", { name: confirm.name })
      }
    >
      <p className="cap-confirm-text">
        {device
          ? t("settings.mobileSync.revokeTitle", { name: confirm.name })
          : t("settings.mobileSync.files.deleteTitle", { name: confirm.name })}
        <span>
          {device
            ? t("settings.mobileSync.revokeDetail")
            : t("settings.mobileSync.files.deleteDetail")}
        </span>
      </p>
      <div className="cap-confirm-actions">
        <button
          type="button"
          className="cap-mini cap-confirm-danger"
          onClick={onConfirm}
          disabled={busy}
        >
          {device ? t("settings.mobileSync.revoke") : t("settings.mobileSync.files.delete")}
        </button>
        <button type="button" className="cap-mini" onClick={onCancel} disabled={busy}>
          {t("common.cancel")}
        </button>
      </div>
    </div>
  );
}

/** 面板内分组选择条：加入暂存架时选目标分组（替代完整页的 DropdownMenu——浮层会被裁）。 */
export function GroupPickBar({
  fileName,
  groups,
  busy,
  onPick,
  onCancel,
}: {
  fileName: string;
  groups: readonly ShelfGroup[];
  busy: boolean;
  onPick: (groupId: string | null) => void;
  onCancel: () => void;
}) {
  const { t } = useLocale();
  return (
    <div
      className="cap-card cap-confirm cap-mobile-grouppick"
      role="dialog"
      aria-label={t("mobileCaptureShelf.shelfGroupMenu")}
    >
      <p className="cap-confirm-text">
        {t("mobileCaptureShelf.shelfAdd")}「{fileName}」
        <span>{t("mobileCaptureShelf.shelfAddTip")}</span>
      </p>
      <div className="cap-mobile-groups">
        <button
          type="button"
          className="cap-mini"
          disabled={busy}
          onClick={() => onPick(null)}
        >
          {t("mobileCaptureShelf.shelfDefaultGroup")}
        </button>
        {groups.map((group) => (
          <button
            key={group.id}
            type="button"
            className="cap-mini"
            disabled={busy}
            onClick={() => onPick(group.id)}
          >
            {group.name}
          </button>
        ))}
        <button type="button" className="cap-mini" disabled={busy} onClick={onCancel}>
          {t("common.cancel")}
        </button>
      </div>
    </div>
  );
}