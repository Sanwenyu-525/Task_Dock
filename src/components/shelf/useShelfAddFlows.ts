import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ShelfCollectedEvent,
  ShelfFailedEntry,
  ShelfPasteReport,
} from "../../lib/contracts/models";
import { errorMessage } from "../../lib/errors";
import type { ShelfDependencies } from "./shelfDependencyTypes";
import type { ShelfDropRoutingDeps } from "./useShelfDropRouting";
import { addFailureReason, dropPathName } from "./shelfWorkspaceText";

type ShowToast = ShelfDropRoutingDeps["showToast"];
type ShelfStoreState = ReturnType<ShelfDependencies["store"]["getState"]>;

export interface ShelfAddFlowsDeps {
  dependencies: ShelfDependencies;
  shelfStore: ShelfDependencies["store"];
  showToast: ShowToast;
  copyOnAdd: boolean;
  pasteCurrent: ShelfStoreState["pasteCurrent"];
  pasteScreenshotAction: ShelfStoreState["pasteScreenshot"];
  active: boolean;
  fullViewVisible: boolean;
  capsuleMode: boolean;
  targetsOpen: boolean;
  linkOpen: boolean;
  textDraft: boolean;
  clipOpen: boolean;
  cleanupOpen: boolean;
  confirmClear: boolean;
  confirmDelete: boolean;
  confirmCleanup: boolean;
  locateConfirm: boolean;
}

/**
 * 暂存架添加入口反馈与系统集成：
 * 拖入/粘贴结果 toast、剪贴板粘贴与截图在途闸、资源管理器右键发送状态、
 * 后台收集事件刷新，以及 Ctrl+V 快捷键在可见且无弹层时注册。
 */
export function useShelfAddFlows({
  dependencies,
  shelfStore,
  showToast,
  copyOnAdd,
  pasteCurrent,
  pasteScreenshotAction,
  active,
  fullViewVisible,
  capsuleMode,
  targetsOpen,
  linkOpen,
  textDraft,
  clipOpen,
  cleanupOpen,
  confirmClear,
  confirmDelete,
  confirmCleanup,
  locateConfirm,
}: ShelfAddFlowsDeps) {
  /** 主动粘贴当前剪贴板的在途闸：按钮与 Ctrl+V 共用，避免重复入队。 */
  const [pasteBusy, setPasteBusy] = useState(false);
  const pasteBusyRef = useRef(false);
  /** 资源管理器右键发送状态（HKCU 动词，仅展示与开关，不参与文件操作）。 */
  const [sendToEnabled, setSendToEnabled] = useState(false);
  const sendToBusyRef = useRef(false);

  /** addPaths 返回的合并结果（预检失败 + 后端失败已在 store 内汇总完毕）。 */
  const reportAdd = useCallback(
    (r: { added: number; failed: ShelfFailedEntry[] }, verb: string) => {
      const failed = r.failed ?? [];
      // 成功与失败并存：只发一条汇总，避免一次拖入刷 N 条错误 toast。
      if (r.added > 0 && failed.length > 0) {
        const first = failed[0];
        showToast(
          `${verb} ${r.added} 项，${failed.length} 项失败：${dropPathName(first.path)} — ${addFailureReason(first)}`,
          { kind: "warning" },
        );
        return;
      }
      if (r.added > 0) {
        showToast(`${verb} ${r.added} 项`, { kind: "success" });
        return;
      }
      if (failed.length > 0) {
        const first = failed[0];
        const more = failed.length > 1 ? `（共 ${failed.length} 项失败）` : "";
        showToast(`无法添加「${dropPathName(first.path)}」：${addFailureReason(first)}${more}`, {
          kind: "error",
        });
        return;
      }
      // 后端既没有成功也没有失败（空批次/全部被过滤）：不得静默当作成功。
      showToast("没有可添加的文件", { kind: "warning" });
    },
    [showToast],
  );

  /** 主动粘贴当前剪贴板的完整反馈：成功/部分失败/空/占用/不支持分别说明。 */
  const reportPaste = useCallback(
    (report: ShelfPasteReport) => {
      if (report.success) {
        const skipped = report.skipped > 0 ? `，跳过 ${report.skipped} 项重复或空路径` : "";
        const duplicates =
          report.duplicates > 0
            ? `，其中 ${report.duplicates} 项与已有条目重复`
            : "";
        if (report.failed.length > 0) {
          const first = report.failed[0];
          const detail = report.failed
            .slice(0, 3)
            .map((f) => `${dropPathName(f.path)}：${addFailureReason(f)}`)
            .join("；");
          showToast(
            `已粘贴 ${report.added.length} 项，${report.failed.length} 项失败：${dropPathName(first.path)} — ${addFailureReason(first)}${skipped}${duplicates}`,
            {
              kind: "warning",
              code: report.failed[0]?.code ?? undefined,
              detail,
            },
          );
        } else if (report.skipped > 0 || report.duplicates > 0) {
          showToast(`已粘贴 ${report.added.length} 项${skipped}${duplicates}`, {
            kind: "info",
          });
        } else {
          showToast(`已粘贴 ${report.added.length} 项到暂存架`, { kind: "success" });
        }
        return;
      }
      const code = report.code ?? "";
      if (code === "CLIPBOARD_BUSY") {
        showToast("剪贴板正被其他程序占用，请稍后重试", {
          kind: "warning",
          code,
        });
      } else if (code === "CLIPBOARD_EMPTY") {
        showToast("剪贴板没有可暂存的内容", { kind: "warning", code });
      } else if (code === "CLIPBOARD_CONTENT_TOO_LARGE") {
        showToast("剪贴板内容超过大小上限，请改用拖入或先保存为文件", {
          kind: "error",
          code,
        });
      } else if (code === "CLIPBOARD_UNSUPPORTED" || code === "CLIPBOARD_UNREADABLE") {
        showToast("当前剪贴板内容暂不支持暂存", { kind: "warning", code });
      } else if (code === "CLIPBOARD_NO_IMAGE") {
        showToast("当前剪贴板没有截图图片，请先截图再暂存", { kind: "warning", code });
      } else {
        const first = report.failed[0];
        showToast(
          first
            ? `粘贴失败：${addFailureReason(first)}`
            : "粘贴失败：未能读取或保存当前剪贴板",
          { kind: "error", code: code || undefined },
        );
      }
    },
    [showToast],
  );

  const pasteCurrentClipboard = useCallback(async () => {
    if (pasteBusyRef.current) return;
    pasteBusyRef.current = true;
    setPasteBusy(true);
    try {
      const { report } = await pasteCurrent(copyOnAdd ? "managed" : "reference", null);
      reportPaste(report);
    } catch (e) {
      showToast(`粘贴失败：${errorMessage(e)}`, { kind: "error" });
    } finally {
      pasteBusyRef.current = false;
      setPasteBusy(false);
    }
  }, [copyOnAdd, pasteCurrent, reportPaste, showToast]);

  /** 截图/剪贴板图片专用入口：只保存图片字节，不偷存文本或文件。 */
  const pasteScreenshot = useCallback(async () => {
    if (pasteBusyRef.current) return;
    pasteBusyRef.current = true;
    setPasteBusy(true);
    try {
      const { report } = await pasteScreenshotAction();
      reportPaste(report);
    } catch (e) {
      showToast(`暂存截图失败：${errorMessage(e)}`, { kind: "error" });
    } finally {
      pasteBusyRef.current = false;
      setPasteBusy(false);
    }
  }, [pasteScreenshotAction, reportPaste, showToast]);

  useEffect(() => {
    let alive = true;
    void dependencies.system
      .sendToStatus()
      .then((status) => {
        if (alive) setSendToEnabled(status.enabled);
      })
      .catch(() => {
        // 非 Windows / 注册表不可读：保持关闭展示，不冒充已启用。
      });
    return () => {
      alive = false;
    };
  }, [dependencies]);

  const toggleSendTo = useCallback(async () => {
    if (sendToBusyRef.current) return;
    sendToBusyRef.current = true;
    try {
      const status = await dependencies.system.sendToStatus();
      if (status.enabled) {
        await dependencies.system.sendToDisable();
        setSendToEnabled(false);
        showToast("已停用资源管理器右键发送", { kind: "success" });
      } else {
        const next = await dependencies.system.sendToEnable();
        setSendToEnabled(next.enabled);
        showToast(
          next.enabled
            ? "已启用：在资源管理器右键文件/文件夹即可发送到 Task Dock"
            : "右键菜单已写入，但状态校验未通过，请重启资源管理器后重试",
          { kind: next.enabled ? "success" : "warning" },
        );
      }
    } catch (e) {
      showToast(`更新右键发送失败：${errorMessage(e)}`, { kind: "error" });
    } finally {
      sendToBusyRef.current = false;
    }
  }, [dependencies, showToast]);

  // 全局热键 / 资源管理器发送到：后台入库完成后刷新并给出计数反馈。
  // 预览的 events 为空订阅，不监听生产事件。
  useEffect(
    () =>
      dependencies.events.subscribeCollected((payload) => {
        const event = payload as ShelfCollectedEvent;
        // 后台收集不经过本页命令；刷新完整列表与统计，避免只在下次手动刷新时出现。
        void shelfStore.getState().load({ silent: true }).catch(() => {});
        void shelfStore.getState().refreshMeta().catch(() => {});
        const prefix =
          event.source === "sendto" ? "已从资源管理器暂存" : "已收集当前剪贴板";
        const skipped = event.skipped > 0 ? `，跳过 ${event.skipped} 项` : "";
        const duplicates =
          (event.duplicates ?? 0) > 0
            ? `，其中 ${event.duplicates} 项与已有条目重复`
            : "";
        if (event.success && event.failed === 0) {
          showToast(`${prefix} ${event.added} 项${skipped}${duplicates}`, {
            kind: event.skipped > 0 || (event.duplicates ?? 0) > 0 ? "info" : "success",
          });
          return;
        }
        if (event.success) {
          showToast(
            `${prefix} ${event.added} 项，${event.failed} 项失败${skipped}${duplicates}`,
            { kind: "warning", code: event.code ?? undefined },
          );
          return;
        }
        if (event.code === "CLIPBOARD_BUSY") {
          showToast("剪贴板正被其他程序占用，请稍后重试", {
            kind: "warning",
            code: event.code,
          });
        } else if (event.code === "CLIPBOARD_EMPTY") {
          showToast("剪贴板没有可暂存的内容", {
            kind: "warning",
            code: event.code,
          });
        } else {
          showToast("收集失败：未能读取或保存内容", {
            kind: "error",
            code: event.code ?? undefined,
          });
        }
      }),
    [dependencies, shelfStore, showToast],
  );

  // Ctrl+V 只在暂存架真实可见、无弹出表单/确认框时生效；编辑控件由守卫放行。
  // 预览的 shortcuts 为空实现，不注册 window 监听。
  useEffect(() => {
    if (!active || !fullViewVisible || capsuleMode || targetsOpen) return;
    if (
      linkOpen ||
      textDraft ||
      clipOpen ||
      cleanupOpen ||
      confirmClear ||
      confirmDelete ||
      confirmCleanup ||
      locateConfirm
    ) {
      return;
    }
    return dependencies.shortcuts.registerPaste(() => {
      void pasteCurrentClipboard();
    });
  }, [
    active,
    dependencies,
    fullViewVisible,
    capsuleMode,
    targetsOpen,
    linkOpen,
    textDraft,
    clipOpen,
    cleanupOpen,
    confirmClear,
    confirmDelete,
    confirmCleanup,
    locateConfirm,
    pasteCurrentClipboard,
  ]);

  return {
    pasteBusy,
    reportAdd,
    pasteCurrentClipboard,
    pasteScreenshot,
    sendToEnabled,
    toggleSendTo,
  };
}