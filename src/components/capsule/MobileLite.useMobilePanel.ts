//! 胶囊 · 手机互传面板的视图模型（组件只负责排版）。
//!
//! 数据、轮询、动作、确认态全部来自共享内核 `mobile/useMobileSyncCore`，
//! 投屏会话与画面来自 `mobile/useMobileCastCore`（与完整页投屏面板同一份），
//! 配对会话由内嵌子视图 `MobileLite.pairing` 直接消费 `useMobilePairingCore`。
//! 这里只做胶囊特有的组合：服务状态卡、340×440 截断、面板内确认/分组选择、
//! 配对子视图 / 投屏沉浸预览（`MobileLite.cast`）的开关与完整页深链。

import { useCallback, useEffect, useMemo, useState } from "react";
import type { MobileDevice, MobileFile } from "../../lib/contracts/models";
import { MOBILE_STATUS_POLL_MS, useMobileSyncCore } from "../mobile/useMobileSyncCore";
import { useMobileCastCore } from "../mobile/useMobileCastCore";
import type { MobileTransferPane } from "../../lib/mobilePaneIntent";
import { useLocale } from "../../hooks/useLocale";
import { openWorkbenchTarget } from "./actions";
import { serviceView, castFrameTone, sliceDevices, sliceTransfers, type CastFrameTone, type ServiceView } from "./MobileLite.compute";

export interface PendingConfirm {
  kind: "device" | "file";
  id: string;
  name: string;
}

/**
 * 胶囊投屏画面节流：手机推流 24fps，逐帧 setState 会让整块 340×440 面板每秒
 * 重渲染 24 次；缩略图与 184×408 沉浸预览只需看出画面在动，合并到 ~2fps 足够。
 */
export const CAST_THUMB_FRAME_MS = 500;

export interface MobilePanel {
  // 数据（共享内核 → 胶囊展示层）
  status: ReturnType<typeof useMobileSyncCore>["status"];
  devices: MobileDevice[];
  transfers: MobileFile[];
  hiddenDevices: number;
  hiddenTransfers: number;
  transferTotal: number;
  groups: ReturnType<typeof useMobileSyncCore>["groups"];
  thumbs: Record<string, string>;
  shelfFailures: Record<string, string>;
  now: number;
  loading: boolean;
  readError: string | null;
  service: ServiceView;
  enabled: boolean;
  port: number;
  fingerprint: string | null;
  canPair: boolean;
  empty: boolean;
  sub: string;
  // 动作状态
  sendBusy: boolean;
  shelfBusyId: string | null;
  castBusy: boolean;
  cast: ReturnType<typeof useMobileCastCore>;
  /** 投屏缩略图的画面状态（实时 / 冻结 / 等待首帧）。 */
  castTone: CastFrameTone;
  confirm: PendingConfirm | null;
  confirmBusy: boolean;
  groupPick: { file: MobileFile; groups: ReturnType<typeof useMobileSyncCore>["groups"] } | null;
  pairingOpen: boolean;
  /** 投屏沉浸预览（面板内二级视图，整面板显示最新一帧）。 */
  castExpanded: boolean;
  // 动作
  reload: () => void;
  toggleService: (next: boolean) => Promise<void>;
  changePort: (value: number) => Promise<void>;
  pickFiles: () => Promise<void>;
  openInbox: () => void;
  revealFile: (file: MobileFile) => Promise<void>;
  askImport: (file: MobileFile) => void;
  pickGroup: (groupId: string | null) => Promise<void>;
  cancelGroupPick: () => void;
  retryImport: (file: MobileFile) => Promise<void>;
  openShelf: (file: MobileFile) => void;
  askRevoke: (device: MobileDevice) => void;
  askDelete: (file: MobileFile) => void;
  cancelConfirm: () => void;
  runConfirm: () => Promise<void>;
  stopCast: () => Promise<void>;
  copyAddress: () => Promise<void>;
  openPairing: () => void;
  closePairing: () => void;
  expandCast: () => void;
  collapseCast: () => void;
  openFull: () => void;
  openPane: (pane: MobileTransferPane) => void;
}

export function useMobilePanel(): MobilePanel {
  const { t } = useLocale();
  const core = useMobileSyncCore({ visible: true });
  // 订阅帧并节流到 ~2fps：会话行缩略图与沉浸预览共用这一份最新帧。
  const castCore = useMobileCastCore({
    subscribeFrames: true,
    frameThrottleMs: CAST_THUMB_FRAME_MS,
  });

  const [groupPickId, setGroupPickId] = useState<string | null>(null);
  const [pairingOpen, setPairingOpen] = useState(false);
  const [castExpanded, setCastExpanded] = useState(false);

  // 投屏会话没有推送式状态轮询：跟随面板可见期低频刷新（投屏开始/结束另有
  // `mobile-cast-state` 事件即时更新，见 useMobileCastCore）。
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!document.hidden) void castCore.refresh();
    }, MOBILE_STATUS_POLL_MS);
    return () => window.clearInterval(timer);
  }, [castCore.refresh]);

  const enabled = core.enabled;
  const service = useMemo(
    () => serviceView({ enabled, status: core.status, readError: core.loadError, t }),
    [enabled, core.status, core.loadError, t],
  );

  const deviceSlice = useMemo(() => sliceDevices(core.devices), [core.devices]);
  const transferSlice = useMemo(() => sliceTransfers(core.files), [core.files]);

  const empty =
    !core.loading &&
    !core.loadError &&
    deviceSlice.devices.length === 0 &&
    transferSlice.total === 0;

  const sub = core.loadError
    ? t("capsule.mobile.subError")
    : core.loading
      ? t("capsule.mobile.loading")
      : service.tone === "error"
        ? service.label
        : t("capsule.mobile.sub", {
            state: service.label,
            devices: core.devices.length,
          });

  const confirm: PendingConfirm | null = core.revokeTarget
    ? { kind: "device", id: core.revokeTarget.id, name: core.revokeTarget.name }
    : core.deleteTarget
      ? { kind: "file", id: core.deleteTarget.id, name: core.deleteTarget.name }
      : null;
  const confirmBusy = core.revokeBusy || core.deleteBusy;

  const { setDeleteTarget, setRevokeTarget } = core;
  const askRevoke = useCallback(
    (device: MobileDevice) => {
      // 同一时刻只保留一个破坏性确认（撤销设备 / 删除记录互斥）。
      setDeleteTarget(null);
      setRevokeTarget(device);
    },
    [setDeleteTarget, setRevokeTarget],
  );

  const askDelete = useCallback(
    (file: MobileFile) => {
      setRevokeTarget(null);
      setDeleteTarget(file);
    },
    [setRevokeTarget, setDeleteTarget],
  );

  const cancelConfirm = useCallback(() => {
    setRevokeTarget(null);
    setDeleteTarget(null);
  }, [setRevokeTarget, setDeleteTarget]);

  const runConfirm = useCallback(async () => {
    if (core.revokeTarget) await core.confirmRevoke();
    else if (core.deleteTarget) await core.confirmDeleteFile();
  }, [core.revokeTarget, core.deleteTarget, core.confirmRevoke, core.confirmDeleteFile]);

  const groupPick = useMemo(() => {
    if (!groupPickId) return null;
    const file = core.files.find((item) => item.id === groupPickId);
    return file ? { file, groups: core.groups } : null;
  }, [groupPickId, core.files, core.groups]);

  const askImport = useCallback((file: MobileFile) => setGroupPickId(file.id), []);
  const cancelGroupPick = useCallback(() => setGroupPickId(null), []);

  const { importToShelf } = core;
  const pickGroup = useCallback(
    async (groupId: string | null) => {
      const target = groupPick?.file;
      setGroupPickId(null);
      if (target) await importToShelf(target, groupId);
    },
    [groupPick, importToShelf],
  );

  const { pickFiles, openInbox, revealFile, viewShelfItem, copyAddress: copyCore } = core;
  const sendFiles = useCallback(() => pickFiles(), [pickFiles]);
  const openInboxFolder = useCallback(() => void openInbox(), [openInbox]);
  const reveal = useCallback((file: MobileFile) => revealFile(file), [revealFile]);
  const openShelf = useCallback((file: MobileFile) => viewShelfItem(file), [viewShelfItem]);

  const copyAddress = useCallback(
    () => copyCore(service.address ?? undefined),
    [copyCore, service.address],
  );

  const { stop: stopCastCore, refresh: refreshCast } = castCore;
  const stopCast = useCallback(() => stopCastCore(), [stopCastCore]);

  const castTone = useMemo(
    () =>
      castFrameTone({
        live: castCore.live,
        hasFrame: Boolean(castCore.frame),
        staleSeconds: castCore.staleSeconds,
      }),
    [castCore.live, castCore.frame, castCore.staleSeconds],
  );

  const { refresh, refreshFiles } = core;
  const reload = useCallback(() => {
    void refresh();
    void refreshFiles();
    void refreshCast();
  }, [refresh, refreshFiles, refreshCast]);

  const openPairing = useCallback(() => setPairingOpen(true), []);
  const closePairing = useCallback(() => setPairingOpen(false), []);
  const expandCast = useCallback(() => setCastExpanded(true), []);
  const collapseCast = useCallback(() => setCastExpanded(false), []);

  const openFull = useCallback(() => {
    void openWorkbenchTarget({ tab: "mobile" });
  }, []);

  const openPane = useCallback((pane: MobileTransferPane) => {
    void openWorkbenchTarget({ tab: "mobile", sub: pane });
  }, []);

  return {
    status: core.status,
    devices: deviceSlice.devices,
    transfers: transferSlice.transfers,
    hiddenDevices: deviceSlice.hidden,
    hiddenTransfers: transferSlice.hidden,
    transferTotal: transferSlice.total,
    groups: core.groups,
    thumbs: core.thumbs,
    shelfFailures: core.shelfFailures,
    now: core.now,
    loading: core.loading,
    readError: core.loadError,
    service,
    enabled,
    port: core.port,
    fingerprint: core.status?.fingerprint || null,
    canPair: core.canPair,
    empty,
    sub,
    sendBusy: core.fileBusy,
    shelfBusyId: core.shelfBusyId,
    castBusy: castCore.stopping,
    cast: castCore,
    castTone,
    confirm,
    confirmBusy,
    groupPick,
    pairingOpen,
    castExpanded,
    reload,
    toggleService: core.toggleEnabled,
    changePort: core.changePort,
    pickFiles: sendFiles,
    openInbox: openInboxFolder,
    revealFile: reveal,
    askImport,
    pickGroup,
    cancelGroupPick,
    retryImport: core.retryImport,
    openShelf,
    askRevoke,
    askDelete,
    cancelConfirm,
    runConfirm,
    stopCast,
    copyAddress,
    openPairing,
    closePairing,
    expandCast,
    collapseCast,
    openFull,
    openPane,
  };
}