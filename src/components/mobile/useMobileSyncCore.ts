//! 手机互传 · 共享数据与动作内核（完整页 + 胶囊共用，不各自实现第二套）。
//!
//! 负责：状态/设备/传输记录读取、低频轮询、可见性门控、缩略图、
//! 服务开关/端口/复制地址、发送文件/打开接收夹/定位/加入暂存架/查看暂存项、
//! 撤销设备与删除记录的动作与确认状态（确认 UI 由各自面板排版）。
//!
//! 两个面板只负责各自的排版：完整页用 ConfirmDialog + 三栏工作区，
//! 胶囊用面板内确认条 + 紧凑行。任何业务分支只在这里出现一次。
//! 口径常量与文案函数在 `mobileSyncCore.ts`（纯逻辑，可单独单测）。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import {
  mobileFileDelete,
  mobileFileImportShelf,
  mobileFileList,
  mobileFileOffer,
  mobileFileOpenInbox,
  mobileFileReveal,
  mobileFileThumbnail,
  mobileSyncRevokeDevice,
  mobileSyncStatus,
  shelfGroups,
  type MobileDevice,
  type MobileFile,
  type MobileSyncStatus,
  type ShelfGroup,
} from "../../lib/bridge";
import { copyText } from "../../lib/clipboard";
import { localizedErrorMessage } from "../../i18n/errors";
import { MOBILE_SYNC_CHANGED_EVENT } from "../../lib/mobilePairing";
import { useLocale } from "../../hooks/useLocale";
import { useSettingsStore } from "../../store/useSettingsStore";
import { useUiStore } from "../../store/useUiStore";
import { openShelfItem } from "../capsule/actions";
import {
  canPairOf,
  deviceNameOf,
  fileStatusLabel,
  groupNameOf,
  isImageName,
  statusLabelOf,
  statusToneOf,
  type MobileStatusTone,
} from "./mobileSyncCore";

/** 传输记录由手机端驱动，桌面端没有推送通道：可见期间低频轮询。 */
export const MOBILE_FILES_POLL_MS = 3_000;
/** 服务/设备状态同上：15s 足够让「在线」自己落到离线（窗口 2 分钟）。 */
export const MOBILE_STATUS_POLL_MS = 15_000;
/** 切换「允许手机连接」后，Rust 主管 1s 内生效：延时回读真实状态。 */
const TOGGLE_SETTLE_MS = 1_200;
/** 改端口后主管重绑定的窗口稍长。 */
const PORT_SETTLE_MS = 1_500;
/** 列表缩略图一次最多请求几张（其余滚动/轮询后补齐）。 */
const THUMB_BATCH = 12;

/**
 * 最近一次成功读取的快照（模块级，跨挂载保留）。
 *
 * 手机互传页内部按页签切换 pane 时，文件互传面板会卸载再挂载；若每次都从空态
 * 重新加载，页面会先画「地址未知 / 还没有已配对设备 / 正在读取…」再整体跳成真实内容。
 * 重新挂载时先用快照同步起画（loading=false），再在后台静默刷新，
 * 这样加载过程不会引起页面跳动；快照只在本次应用会话内有效。
 */
interface MobileSyncSnapshot {
  status: MobileSyncStatus | null;
  files: MobileFile[];
  filesLoaded: boolean;
}

let lastSnapshot: MobileSyncSnapshot | null = null;

/** 仅测试用：清空快照，避免用例之间互相影响。 */
export function resetMobileSyncSnapshotCache(): void {
  lastSnapshot = null;
}

export interface MobileSyncCoreOptions {
  /**
   * 是否可见并允许轮询。完整页传 `useFullViewVisible()`——设置页在工作台里保活，
   * 页面隐藏时必须停掉轮询；胶囊面板随展开挂载、收起即卸载，传 `true`。
   */
  visible: boolean;
}

export interface MobileSyncCore {
  status: MobileSyncStatus | null;
  devices: MobileDevice[];
  files: MobileFile[];
  groups: ShelfGroup[];
  thumbs: Record<string, string>;
  loading: boolean;
  filesLoading: boolean;
  loadError: string | null;
  now: number;
  enabled: boolean;
  port: number;
  canPair: boolean;
  tone: { labelKey: ReturnType<typeof statusToneOf>["labelKey"]; tone: MobileStatusTone };
  statusLabel: string;
  fileStatusLabel: (file: MobileFile) => string;
  refresh: () => Promise<void>;
  refreshFiles: (quiet?: boolean) => Promise<void>;
  toggleEnabled: (next: boolean) => Promise<void>;
  changePort: (value: number) => Promise<void>;
  copyAddress: (text?: string) => Promise<void>;
  pickFiles: () => Promise<void>;
  fileBusy: boolean;
  openInbox: () => Promise<void>;
  revealFile: (file: MobileFile) => Promise<void>;
  importToShelf: (file: MobileFile, groupId: string | null) => Promise<void>;
  retryImport: (file: MobileFile) => Promise<void>;
  shelfBusyId: string | null;
  shelfFailures: Record<string, string>;
  groupNameOf: (file: MobileFile) => string;
  deviceNameOf: (file: MobileFile) => string;
  viewShelfItem: (file: MobileFile) => void;
  requestThumbnail: (file: MobileFile, maxPx?: number) => void;
  forgetThumb: (id: string) => void;
  revokeTarget: MobileDevice | null;
  setRevokeTarget: (device: MobileDevice | null) => void;
  revokeBusy: boolean;
  confirmRevoke: () => Promise<void>;
  deleteTarget: MobileFile | null;
  setDeleteTarget: (file: MobileFile | null) => void;
  deleteBusy: boolean;
  confirmDeleteFile: () => Promise<void>;
}

export function useMobileSyncCore({ visible }: MobileSyncCoreOptions): MobileSyncCore {
  const { t } = useLocale();
  const settings = useSettingsStore((s) => s.settings);
  const update = useSettingsStore((s) => s.update);
  const showToast = useUiStore((s) => s.showToast);

  const cached = lastSnapshot;
  const [status, setStatus] = useState<MobileSyncStatus | null>(cached?.status ?? null);
  /** 在线判定的本地时钟：定时推进，让设备在无请求时也能从「在线」落到「离线」。 */
  const [now, setNow] = useState(() => Date.now());
  const [loading, setLoading] = useState(!cached?.status);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<MobileDevice | null>(null);
  const [revokeBusy, setRevokeBusy] = useState(false);
  const [files, setFiles] = useState<MobileFile[]>(cached?.files ?? []);
  const [filesLoading, setFilesLoading] = useState(!cached?.filesLoaded);
  const [fileBusy, setFileBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<MobileFile | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  /** 图片缩略图 data URL：按 id 缓存，轮询刷新不重复读取。 */
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const thumbRequested = useRef(new Set<string>());
  const [groups, setGroups] = useState<ShelfGroup[]>([]);
  const [shelfBusyId, setShelfBusyId] = useState<string | null>(null);
  /** 本轮会话内导入暂存架失败的记录（id → 错误信息）；成功/刷新后清除。 */
  const [shelfFailures, setShelfFailures] = useState<Record<string, string>>({});
  /** 每条记录最近一次选择的分组，失败重试时沿用上一次选择。 */
  const shelfGroupChoice = useRef<Record<string, string | null>>({});

  const mounted = useRef(false);
  const requestSeq = useRef(0);
  const filesRequestSeq = useRef(0);
  const refreshTimer = useRef<number | null>(null);

  const refresh = useCallback(async () => {
    const request = ++requestSeq.current;
    try {
      const next = await mobileSyncStatus();
      lastSnapshot = {
        status: next,
        files: lastSnapshot?.files ?? [],
        filesLoaded: lastSnapshot?.filesLoaded ?? false,
      };
      if (!mounted.current || request !== requestSeq.current) return;
      setStatus(next);
      setNow(Date.now());
      setLoadError(null);
    } catch (reason) {
      if (!mounted.current || request !== requestSeq.current) return;
      setLoadError(localizedErrorMessage(reason));
    } finally {
      if (mounted.current && request === requestSeq.current) setLoading(false);
    }
  }, []);

  const refreshFiles = useCallback(
    async (quiet = false) => {
      const request = ++filesRequestSeq.current;
      try {
        const next = await mobileFileList();
        lastSnapshot = {
          status: lastSnapshot?.status ?? null,
          files: next,
          filesLoaded: true,
        };
        if (!mounted.current || request !== filesRequestSeq.current) return;
        setFiles(next);
      } catch (reason) {
        // 轮询失败不弹 Toast：服务/DB 暂时不可用时每 3s 一条会淹没界面。
        if (!quiet && mounted.current && request === filesRequestSeq.current) {
          showToast(localizedErrorMessage(reason), { kind: "error" });
        }
      } finally {
        if (mounted.current && request === filesRequestSeq.current) setFilesLoading(false);
      }
    },
    [showToast],
  );

  useEffect(() => {
    // 页面不可见（切到其它页面/窗口隐藏/胶囊收起）时不建立任何轮询与监听。
    if (!visible) return;
    mounted.current = true;
    void refresh();
    void refreshFiles(true);
    // 暂存分组用于「加入暂存架」的分组选择；读取失败只保留默认分组，不禁用导入。
    void shelfGroups()
      .then((next) => {
        if (mounted.current) setGroups(next);
      })
      .catch(() => undefined);
    // 配对弹层关闭/成功后会广播变更：刷新状态与设备列表。
    const onChanged = () => void refresh();
    window.addEventListener(MOBILE_SYNC_CHANGED_EVENT, onChanged);
    // 上传/下载由手机端驱动，桌面端没有事件可订阅；仅可见期间低频轮询。
    const filesTimer = window.setInterval(() => {
      if (!document.hidden) void refreshFiles(true);
    }, MOBILE_FILES_POLL_MS);
    // 服务/设备状态没有推送通道：低频轮询 last_seen_at，让「在线」自己落到「离线」。
    const statusTimer = window.setInterval(() => {
      if (document.hidden) return;
      setNow(Date.now());
      void refresh();
    }, MOBILE_STATUS_POLL_MS);
    return () => {
      mounted.current = false;
      requestSeq.current += 1;
      filesRequestSeq.current += 1;
      window.removeEventListener(MOBILE_SYNC_CHANGED_EVENT, onChanged);
      window.clearInterval(filesTimer);
      window.clearInterval(statusTimer);
      if (refreshTimer.current !== null) {
        window.clearTimeout(refreshTimer.current);
        refreshTimer.current = null;
      }
    };
  }, [visible, refresh, refreshFiles]);

  const requestThumbnail = useCallback((file: MobileFile, maxPx = 128) => {
    if (file.status !== "ready" || !isImageName(file.name)) return;
    if (thumbRequested.current.has(file.id)) return;
    thumbRequested.current.add(file.id);
    void mobileFileThumbnail(file.id, maxPx)
      .then((url) => {
        if (mounted.current && url) {
          setThumbs((prev) => (prev[file.id] ? prev : { ...prev, [file.id]: url }));
        }
      })
      .catch(() => {
        // 缩略图是增强能力：失败保留类型图标，不弹错误、不伪造占位成功。
      });
  }, []);

  // 新收到的图片按需拉一次缩略图；轮询刷新同一批文件时不重复读取。
  useEffect(() => {
    if (!visible) return;
    const targets = files
      .filter((file) => file.status === "ready" && isImageName(file.name))
      .filter((file) => !thumbRequested.current.has(file.id))
      .slice(0, THUMB_BATCH);
    for (const file of targets) requestThumbnail(file, 128);
  }, [files, visible, requestThumbnail]);

  const forgetThumb = useCallback((id: string) => {
    setThumbs((prev) => {
      if (!prev[id]) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);

  const enabled = settings?.mobile_sync_enabled ?? false;
  const port = settings?.mobile_sync_port ?? 47822;

  const scheduleRefresh = useCallback(
    (delay: number) => {
      if (refreshTimer.current !== null) window.clearTimeout(refreshTimer.current);
      refreshTimer.current = window.setTimeout(() => {
        refreshTimer.current = null;
        void refresh();
      }, delay);
    },
    [refresh],
  );

  const toggleEnabled = useCallback(
    async (next: boolean) => {
      try {
        await update({ mobile_sync_enabled: next });
        scheduleRefresh(TOGGLE_SETTLE_MS);
      } catch (reason) {
        showToast(localizedErrorMessage(reason), { kind: "error" });
      }
    },
    [update, scheduleRefresh, showToast],
  );

  const changePort = useCallback(
    async (value: number) => {
      // 与后端校验（1024–65535 整数）同口径：输入框清空/输入中途的越界值不写库，
      // 失焦时由 NumberInput 回弹到合法值；避免每次按键都触发一次后端拒绝。
      if (!Number.isInteger(value) || value < 1024 || value > 65535) return;
      try {
        await update({ mobile_sync_port: value });
        scheduleRefresh(PORT_SETTLE_MS);
      } catch (reason) {
        showToast(localizedErrorMessage(reason), { kind: "error" });
      }
    },
    [update, scheduleRefresh, showToast],
  );

  const copyAddress = useCallback(
    async (text?: string) => {
      const address = text ?? status?.base_url;
      if (!address) return;
      const ok = await copyText(address);
      if (ok) showToast(t("settings.mobileSync.copied"), { kind: "success" });
      else showToast(t("settings.mobileSync.copyFailed"), { kind: "error" });
    },
    [status?.base_url, showToast, t],
  );

  const pickFiles = useCallback(async () => {
    if (fileBusy) return;
    try {
      const selected = await openFileDialog({
        multiple: true,
        title: t("settings.mobileSync.files.pickTitle"),
      });
      if (!selected) return;
      const paths = Array.isArray(selected) ? selected : [selected];
      if (paths.length === 0) return;
      setFileBusy(true);
      const created = await mobileFileOffer(paths);
      if (!mounted.current) return;
      showToast(t("settings.mobileSync.files.offered", { count: created.length }), {
        kind: "success",
      });
      await refreshFiles();
    } catch (reason) {
      if (mounted.current) showToast(localizedErrorMessage(reason), { kind: "error" });
    } finally {
      if (mounted.current) setFileBusy(false);
    }
  }, [fileBusy, refreshFiles, showToast, t]);

  const revealFile = useCallback(
    async (file: MobileFile) => {
      try {
        await mobileFileReveal(file.id);
      } catch (reason) {
        showToast(localizedErrorMessage(reason), { kind: "error" });
      }
    },
    [showToast],
  );

  const openInbox = useCallback(async () => {
    try {
      await mobileFileOpenInbox();
    } catch (reason) {
      showToast(localizedErrorMessage(reason), { kind: "error" });
    }
  }, [showToast]);

  /** 导入暂存架：托管副本 + 稳定 ID 幂等；分组由调用方明确给出。成功只局部更新该行。 */
  const importToShelf = useCallback(
    async (file: MobileFile, groupId: string | null) => {
      if (shelfBusyId) return;
      shelfGroupChoice.current[file.id] = groupId;
      setShelfBusyId(file.id);
      try {
        const updated = await mobileFileImportShelf(file.id, groupId);
        if (lastSnapshot) {
          lastSnapshot = {
            ...lastSnapshot,
            files: lastSnapshot.files.map((f) => (f.id === updated.id ? updated : f)),
          };
        }
        if (!mounted.current) return;
        setFiles((prev) => prev.map((f) => (f.id === updated.id ? updated : f)));
        setShelfFailures((prev) => {
          if (!prev[file.id]) return prev;
          const next = { ...prev };
          delete next[file.id];
          return next;
        });
        showToast(t("mobileCaptureShelf.shelfImportedToast", { name: updated.name }), {
          kind: "success",
        });
      } catch (reason) {
        if (!mounted.current) return;
        const message = localizedErrorMessage(reason);
        setShelfFailures((prev) => ({ ...prev, [file.id]: message }));
        showToast(message, { kind: "error" });
      } finally {
        if (mounted.current) setShelfBusyId(null);
      }
    },
    [shelfBusyId, showToast, t],
  );

  /** 失败重试：沿用该记录上一次选择的分组。 */
  const retryImport = useCallback(
    (file: MobileFile) => importToShelf(file, shelfGroupChoice.current[file.id] ?? null),
    [importToShelf],
  );

  /** 跳转到暂存架并定位该条目：复用全局搜索的定位意图通道（既有能力）。 */
  const viewShelfItem = useCallback((file: MobileFile) => {
    if (!file.shelf_item_id) return;
    openShelfItem(file.shelf_item_id, "file");
  }, []);

  const confirmDeleteFile = useCallback(async () => {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    try {
      const removed = await mobileFileDelete(deleteTarget.id);
      if (mounted.current) {
        showToast(
          removed
            ? t("settings.mobileSync.files.deleted")
            : t("settings.mobileSync.files.deleteFailed"),
          { kind: removed ? "success" : "error" },
        );
      }
      setDeleteTarget(null);
      await refreshFiles();
    } catch (reason) {
      if (mounted.current) showToast(localizedErrorMessage(reason), { kind: "error" });
    } finally {
      if (mounted.current) setDeleteBusy(false);
    }
  }, [deleteTarget, refreshFiles, showToast, t]);

  const confirmRevoke = useCallback(async () => {
    if (!revokeTarget) return;
    setRevokeBusy(true);
    try {
      const revoked = await mobileSyncRevokeDevice(revokeTarget.id);
      if (mounted.current) {
        showToast(
          revoked ? t("settings.mobileSync.revokeDone") : t("settings.mobileSync.revokeDetail"),
          { kind: revoked ? "success" : "error" },
        );
      }
      setRevokeTarget(null);
      await refresh();
    } catch (reason) {
      if (mounted.current) showToast(localizedErrorMessage(reason), { kind: "error" });
    } finally {
      if (mounted.current) setRevokeBusy(false);
    }
  }, [revokeTarget, refresh, showToast, t]);

  const devices = useMemo(() => status?.devices ?? [], [status]);
  const tone = useMemo(() => statusToneOf(status), [status]);
  const statusLabel = useMemo(() => statusLabelOf(status, t), [status, t]);
  const canPair = canPairOf(enabled, status);
  const fileStatusLabelFor = useCallback((file: MobileFile) => fileStatusLabel(file, t), [t]);
  const groupNameFor = useCallback(
    (file: MobileFile) => groupNameOf(file, groups, t),
    [groups, t],
  );
  const deviceNameFor = useCallback(
    (file: MobileFile) => deviceNameOf(file, devices, t),
    [devices, t],
  );

  return {
    status,
    devices,
    files,
    groups,
    thumbs,
    loading,
    filesLoading,
    loadError,
    now,
    enabled,
    port,
    canPair,
    tone,
    statusLabel,
    fileStatusLabel: fileStatusLabelFor,
    refresh,
    refreshFiles,
    toggleEnabled,
    changePort,
    copyAddress,
    pickFiles,
    fileBusy,
    openInbox,
    revealFile,
    importToShelf,
    retryImport,
    shelfBusyId,
    shelfFailures,
    groupNameOf: groupNameFor,
    deviceNameOf: deviceNameFor,
    viewShelfItem,
    requestThumbnail,
    forgetThumb,
    revokeTarget,
    setRevokeTarget,
    revokeBusy,
    confirmRevoke,
    deleteTarget,
    setDeleteTarget,
    deleteBusy,
    confirmDeleteFile,
  };
}