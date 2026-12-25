//! 外部 OS 拖入：注册 fileDrop 消费者（priority 20 > 暂存架 10）。
//! 只接受本地文件路径，外部来源恒为复制语义（绝不删用户源文件）；网页图片/文件
//! 先下载到后端暂存区再落盘。命中窗格与子文件夹行都走 `data-fw-*` 同一套标记。

import { useEffect } from "react";
import { fsStat, type FsOpReport } from "../../../lib/bridge";
import { classifyAddressInput } from "../../../lib/filesWorkspace/addressInput";
import { FW_EVENT, type FwEventDetailMap } from "../../../lib/filesWorkspace/events";
import {
  type FwDropZone,
} from "../../../lib/filesWorkspace/interactions";
import { parentOf, samePath } from "../../../lib/filesWorkspace/pathUtils";
import { validateFolderPath, type PickFolderResult } from "../../../lib/filesWorkspace/folderPicker";
import {
  canDropToDirectory,
  fileUrlOf,
  imageUrlOf,
  type DragPayloadView,
} from "../../../lib/dragPayload";
import {
  discardOperation,
  dropTargetAt,
  registerFileDropConsumer,
  type DropPayloadMeta,
  type FileDropPayloadHandler,
} from "../../../lib/fileDrop";
import { useFilesWorkspaceStore } from "../../../store/useFilesWorkspaceStore";
import { recordRecentDir } from "../../../services/filesWorkspace/homeDirs";
import { useUiStore } from "../../../store/useUiStore";
import { useLocale } from "../../../hooks/useLocale";

/** 落盘回执条目：只描述结果，不含来源路径。 */
type DropSavedEntry = { status: string; target?: string | null };

export interface ExternalFileDropDeps {
  pageActive: boolean;
  onHoverZone: (zone: FwDropZone | null) => void;
  /** 原生「拖出到系统」会话进行中时不认领系统拖入，避免自吞自吐。 */
  nativeDragOut: { readonly current: boolean };
  dropScopeEpoch: { readonly current: number };
  dropPaneEpochs: { readonly current: Map<string, number> };
  requestTransfer: (
    paths: string[],
    targetDir: string,
    effect: "copy" | "move",
    after?: (report: FsOpReport | null) => void,
    validateContext?: () => boolean,
  ) => Promise<FsOpReport | null>;
  saveWebRemoteInto: (
    dir: string,
    url: string,
    kind: "image" | "file",
    onSaved?: (entries: DropSavedEntry[]) => void,
  ) => Promise<void>;
  commitPayloadInto: (
    dir: string,
    operationId: string,
    stagingSkipped: number,
    onSaved?: (entries: DropSavedEntry[]) => void,
  ) => Promise<void>;
  pickFailureText: (result: Extract<PickFolderResult, { status: "invalid" }>) => string;
}

export function useExternalFileDrop({
  pageActive,
  onHoverZone,
  nativeDragOut,
  dropScopeEpoch,
  dropPaneEpochs,
  requestTransfer,
  saveWebRemoteInto,
  commitPayloadInto,
  pickFailureText,
}: ExternalFileDropDeps) {
  const store = useFilesWorkspaceStore;
  const { t } = useLocale();
  const showToast = useUiStore((s) => s.showToast);

  useEffect(() => {
    /**
     * 命中窗格 + 鼠标下的目标目录。
     *
     * 外部 OS 拖入不经过 `interactions`，所以子文件夹行要在这里自己命中：
     * `[data-fw-path]` + `data-fw-kind="dir"` 与内部拖拽完全同一套标记，
     * 命不中才退回窗格当前目录（空窗格 dir 为 null）。
     */
    type ExternalDropHit = {
      paneId: string; tabId: string | null; dir: string | null; folder: string | null; stateKey: string;
      addressBar: boolean;
      addressDraft?: string;
    };
    const hitPane = (
      point: { x: number; y: number } | null,
    ): ExternalDropHit | null => {
      if (!point) return null;
      const paneId = dropTargetAt(point, "data-fw-pane-id");
      if (!paneId) return null;
      const s = store.getState();
      const pane = s.panes[paneId];
      const tab = pane?.tabs.find((x) => x.tabId === pane.activeTabId);
      const dir = tab?.path ?? null;
      const el =
        typeof document.elementFromPoint === "function"
          ? document.elementFromPoint(point.x, point.y)
          : null;
      const row = el?.closest?.("[data-fw-path]") as HTMLElement | null;
      const folder = row?.dataset.fwKind === "dir" ? row.dataset.fwPath ?? null : null;
      const addressBar = el?.closest?.("[data-fw-address-drop]");
      const addressInput = addressBar?.querySelector<HTMLInputElement>("input.fw-path-input");
      return {
        paneId, tabId: tab?.tabId ?? null, dir, folder: folder || null, stateKey: s.stateKey,
        addressBar: Boolean(addressBar), addressDraft: addressInput?.value,
      };
    };
    /** 最终落点目录：鼠标下的子文件夹优先于窗格当前目录。 */
    const hitDirOf = (hit: { dir: string | null; folder: string | null }): string | null =>
      hit.folder ?? hit.dir;
    /** 外部拖入的悬停提示：命中子文件夹就高亮该行，否则高亮窗格中心。 */
    const hoverZoneOf = (
      hit: ExternalDropHit | null,
    ): FwDropZone | null => {
      if (!hit) return null;
      if (hit.addressBar && hit.dir) {
        const draft = hit.addressDraft;
        if (draft === undefined) return { type: "center", paneId: hit.paneId, dir: hit.dir, addressBar: true };
        const intent = classifyAddressInput(draft, hit.dir);
        return intent.kind === "navigate"
          ? { type: "center", paneId: hit.paneId, dir: intent.path, addressBar: true }
          : null;
      }
      if (hit.folder) return { type: "folder", paneId: hit.paneId, path: hit.folder };
      return hit.dir ? { type: "center", paneId: hit.paneId, dir: hit.dir } : null;
    };
    /**
     * 空窗格 + 单个目录 = 「拖入文件夹打开它」；空窗格 + 文件 = 无效（没有目标目录）。
     * 两种语义按 §4.4 区分，绝不把目录当文件复制。
     */
    const openFolderIntoEmptyPane = async (hit: ExternalDropHit, path: string): Promise<"opened" | "invalid" | "stale"> => {
      if (!consuming || !dropContextValid(hit)) return "stale";
      if (hit.dir) return "invalid";
      let contextChanged = false;
      const stopWatching = store.subscribe(() => { contextChanged ||= !dropContextValid(hit); });
      const isStale = () => !consuming || contextChanged || !dropContextValid(hit);
      try {
        const [stat] = await fsStat([path]);
        if (isStale()) return "stale";
        if (!stat || stat.kind !== "dir") return "invalid";
        const s = store.getState();
        if (!s.openInPane(hit.paneId, stat.path, "newTab")) return "invalid";
        void recordRecentDir(stat.path);
        return "opened";
      } catch {
        return isStale() ? "stale" : "invalid";
      } finally {
        stopWatching();
      }
    };
    const dropContextValid = (hit: ExternalDropHit) => {
      const state = store.getState();
      const pane = state.panes[hit.paneId];
      if (!pane || state.stateKey !== hit.stateKey) return false;
      const tab = pane.tabs.find((item) => item.tabId === pane.activeTabId);
      return hit.tabId === null ? pane.tabs.length === 0 :
        Boolean(tab && tab.tabId === hit.tabId && hit.dir && samePath(tab.path, hit.dir));
    };
    let consuming = true;
    // A draft is a drop destination only, never a terminal instruction or an implicit fallback.
    const resolveAddressDrop = async (hit: ExternalDropHit): Promise<ExternalDropHit | null> => {
      if (!hit.dir || hit.addressDraft === undefined || !consuming || !dropContextValid(hit)) return null;
      const intent = classifyAddressInput(hit.addressDraft, hit.dir);
      if (intent.kind !== "navigate") {
        showToast(t("fw.address.error.invalidPath"), { kind: "warning" });
        return null;
      }
      let contextChanged = false;
      const stopWatching = store.subscribe(() => { contextChanged ||= !dropContextValid(hit); });
      const target = await validateFolderPath(intent.path).finally(stopWatching);
      if (!consuming) return null;
      if (contextChanged || !dropContextValid(hit)) {
        showToast(t("fw.menu.transferContextChanged"), { kind: "warning" });
        return null;
      }
      if (target.status !== "ok") {
        if (target.status === "invalid") showToast(pickFailureText(target), { kind: "warning" });
        return null;
      }
      return { ...hit, addressDraft: undefined, folder: target.path };
    };
    const captureDropContext = (hit: ExternalDropHit) => {
      const scopeEpoch = dropScopeEpoch.current;
      const paneEpoch = dropPaneEpochs.current.get(hit.paneId);
      return () => consuming && dropScopeEpoch.current === scopeEpoch &&
        dropPaneEpochs.current.get(hit.paneId) === paneEpoch && dropContextValid(hit);
    };
    const copyExternalFiles = (paths: string[], hit: ExternalDropHit, dir: string) => {
      // Keep the navigation versions through confirmation and job completion.
      const isCurrent = captureDropContext(hit);
      return requestTransfer(paths, dir, "copy", (report) => {
        if (isCurrent()) revealSaved(hit, dir, report?.entries ?? []);
      }, isCurrent);
    };
    const revealSaved = (hit: ExternalDropHit, dir: string, entries: { status: string; target?: string | null }[]) => {
      if (!consuming || !hit.tabId || !dropContextValid(hit)) return;
      const paths = entries.flatMap((entry) =>
        entry.status === "ok" && entry.target && samePath(parentOf(entry.target) ?? "", dir) ? [entry.target] : [],
      );
      if (!paths.length) return;
      // 放到子文件夹时进入实际目标，但异步期间已改动窗格则不抢回导航。
      if (hit.dir && !samePath(hit.dir, dir) && !store.getState().openInPane(hit.paneId, dir, "replace")) return;
      window.dispatchEvent(new CustomEvent<FwEventDetailMap["dropSaved"]>(FW_EVENT.dropSaved, {
        detail: { paneId: hit.paneId, tabId: hit.tabId, dir, paths },
      }));
    };
    type OnDropSaved = (entries: { status: string; target?: string | null }[]) => void;
    const saveWithDropReveal = (hit: ExternalDropHit, dir: string, save: (onSaved: OnDropSaved) => Promise<void>) => {
      // The save can finish after leaving the pane, but must not take over navigation.
      let contextChanged = false;
      const stopWatching = store.subscribe(() => { contextChanged ||= !dropContextValid(hit); });
      return save((entries) => {
        if (!contextChanged) revealSaved(hit, dir, entries);
      }).finally(stopWatching);
    };
    const consumer = {
      id: "files-workspace",
      priority: 20,
      claim: () => pageActive && !nativeDragOut.current,
      onEnter: (point: { x: number; y: number } | null) => {
        // 悬停就命中子文件夹行：用户能在松手前看到「会放进哪个目录」。
        onHoverZone(hoverZoneOf(point ? hitPane(point) : null));
      },
      onOver: (point: { x: number; y: number } | null) => {
        onHoverZone(hoverZoneOf(point ? hitPane(point) : null));
      },
      onLeave: () => onHoverZone(null),
      onDrop: (paths: string[], point: { x: number; y: number } | null) => {
        onHoverZone(null);
        const hit = hitPane(point);
        if (!hit || paths.length === 0) {
          if (paths.length > 0) showToast(t("fw.error.dropOutside"), { kind: "warning" });
          return;
        }
        if (hit.addressDraft !== undefined) {
          void resolveAddressDrop(hit).then((target) => {
            if (target?.folder) void copyExternalFiles(paths, target, target.folder);
          });
          return;
        }
        // 子文件夹行优先：拖进列表里的目录就是「放进这个目录」。
        const dir = hitDirOf(hit);
        if (!dir) {
          if (paths.length === 1) {
            void openFolderIntoEmptyPane(hit, paths[0]).then((result) => {
              if (result === "invalid") showToast(t("fw.error.dropOutside"), { kind: "warning" });
            });
          } else {
            showToast(t("fw.error.dropOutside"), { kind: "warning" });
          }
          return;
        }
        void copyExternalFiles(paths, hit, dir);
      },
      capturePayload: (_probe: unknown, point: { x: number; y: number } | null): FileDropPayloadHandler => {
        const hit = hitPane(point);
        onHoverZone(null);
        const isAcceptedContextCurrent = hit ? captureDropContext(hit) : undefined;
        return (payload, payloadPoint, meta) => consumer.onPayload(payload, payloadPoint, meta, hit, isAcceptedContextCurrent);
      },
      onPayload: (payload: DragPayloadView, point: { x: number; y: number } | null, meta: Pick<DropPayloadMeta, "operationId"> & Partial<DropPayloadMeta>, acceptedHit?: ExternalDropHit | null, isAcceptedContextCurrent?: () => boolean): void => {
        onHoverZone(null);
        // 旧直接调用仍即时命中；原生会话由capturePayload冻结目标，不再命中新DOM。
        const hit = acceptedHit === undefined ? hitPane(point) : acceptedHit;
        if (acceptedHit && !(isAcceptedContextCurrent?.() ?? dropContextValid(acceptedHit))) {
          void discardOperation(meta.operationId, "files-workspace-context-changed");
          showToast(t("fw.menu.transferContextChanged"), { kind: "warning" });
          return;
        }
        if (hit?.addressDraft !== undefined) {
          void resolveAddressDrop(hit).then((target) => {
            if (target) consumer.onPayload(payload, point, meta, target);
            else void discardOperation(meta.operationId, "files-workspace-invalid-address");
          });
          return;
        }
        // 最终目录：鼠标下的子文件夹 > 窗格当前目录；都没有时才是「没有落点」。
        const dir = hit ? hitDirOf(hit) : null;
        // 网页图片：浏览器只给 HTML/URL，没有本地文件；拖进窗格即保存到该目录。
        const imageUrl = imageUrlOf(payload);
        if (imageUrl) {
          if (!hit || !dir) {
            void discardOperation(meta.operationId, "files-workspace-no-pane");
            showToast(t("fw.error.dropOutside"), { kind: "warning" });
            return;
          }
          void discardOperation(meta.operationId, "files-workspace-image-url");
          void saveWithDropReveal(hit, dir, (onSaved) => saveWebRemoteInto(dir, imageUrl, "image", onSaved));
          return;
        }
        // 明确带文件后缀的链接（pdf/zip/docx…）：下载后落盘到该目录。
        const fileUrl = fileUrlOf(payload);
        if (fileUrl) {
          if (!hit || !dir) {
            void discardOperation(meta.operationId, "files-workspace-no-pane");
            showToast(t("fw.error.dropOutside"), { kind: "warning" });
            return;
          }
          void discardOperation(meta.operationId, "files-workspace-file-url");
          void saveWithDropReveal(hit, dir, (onSaved) => saveWebRemoteInto(dir, fileUrl, "file", onSaved));
          return;
        }
        if (payload.kind === "local-files" && payload.paths.length) {
          if (!hit) {
            void discardOperation(meta.operationId, "files-workspace-no-pane");
            showToast(t("fw.error.dropOutside"), { kind: "warning" });
            return;
          }
          if (!dir) {
            if (payload.paths.length === 1) {
              void openFolderIntoEmptyPane(hit, payload.paths[0]).then((result) => {
                if (result === "invalid") showToast(t("fw.error.dropOutside"), { kind: "warning" });
                void discardOperation(meta.operationId, `files-workspace-empty-pane-${result}`);
              });
            } else {
              void discardOperation(meta.operationId, "files-workspace-empty-pane-files");
              showToast(t("fw.error.dropOutside"), { kind: "warning" });
            }
            return;
          }
          // 外部来源恒为复制语义：绝不删用户源文件；消费后释放后端会话。
          void copyExternalFiles(payload.paths, hit, dir).then(() =>
            discardOperation(meta.operationId, "files-workspace-committed"),
          );
          return;
        }
        // 图片字节 / 虚拟文件 / 混合载荷里的文件分项：内容已在后端暂存区，
        // 前端只传 operationId，写进当前窗格目录（复制 + 同名自动重命名）。
        if (canDropToDirectory(payload)) {
          if (!hit || !dir) {
            void discardOperation(meta.operationId, "files-workspace-no-pane");
            showToast(t("fw.error.dropOutside"), { kind: "warning" });
            return;
          }
          // 后端的 skipped 已包含有明细的读取失败。只在缺少计数时回退到失败明细数。
          const stagingSkipped = payload.kind === "mixed"
            ? (meta.skipped && meta.skipped > 0 ? meta.skipped : (meta.failures?.length ?? 0))
            : 0;
          void saveWithDropReveal(hit, dir, (onSaved) => commitPayloadInto(dir, meta.operationId, stagingSkipped, onSaved));
          return;
        }
        void discardOperation(meta.operationId, "files-workspace-unsupported-kind");
        showToast(t("fw.error.unsupportedDrop", { kind: payload.kind }), { kind: "warning" });
      },
    };
    const unregister = registerFileDropConsumer(consumer);
    return () => {
      consuming = false;
      unregister();
    };
  }, [commitPayloadInto, onHoverZone, pageActive, pickFailureText, requestTransfer, saveWebRemoteInto, showToast, store, t]);
}
