import { useCallback, useRef } from "react";
import { exportPathsToSystemClipboard } from "../../../lib/filesWorkspace/systemFileClipboard";
import type { UseLocaleResult } from "../../../hooks/useLocale";
import { useUiStore } from "../../../store/useUiStore";

type ShowToast = ReturnType<typeof useUiStore.getState>["showToast"];

type UseSystemClipboardExportArgs = {
  showToast: ShowToast;
  t: UseLocaleResult["t"];
};

/**
 * 「复制到系统剪贴板」出口：同一时刻只允许一次写入（导出期间置忙），
 * 并按后端返回的稳定状态码翻译成提醒，避免用户连点导致剪贴板被反复覆盖。
 */
export function useSystemClipboardExport({ showToast, t }: UseSystemClipboardExportArgs) {
  const exportingSystemFiles = useRef(false);

  const exportSystemFiles = useCallback(
    async (paths: string[]) => {
      if (exportingSystemFiles.current) return;
      exportingSystemFiles.current = true;
      try {
        const result = await exportPathsToSystemClipboard([...paths]);
        switch (result.status) {
          case "written":
            if (result.copied < result.requested) {
              showToast(t("fw.menu.copySystemFilesPartial", { count: result.copied, total: result.requested }), { kind: "warning" });
            } else {
              showToast(t("fw.menu.copySystemFilesDone", { count: result.copied }), { kind: "success" });
            }
            break;
          case "tooMany":
            showToast(t("fw.menu.copySystemFilesTooMany", { limit: result.limit }), { kind: "error" });
            break;
          case "protectedPath":
            showToast(t("fw.menu.copySystemFilesProtected"), { kind: "error" });
            break;
          case "changed":
            showToast(t("fw.menu.copySystemFilesChanged"), { kind: "error" });
            break;
          case "busy":
            showToast(t("fw.menu.copySystemFilesBusy"), { kind: "warning" });
            break;
          case "timeout":
            showToast(t("fw.menu.copySystemFilesTimeout"), { kind: "warning" });
            break;
          case "unsupported":
            showToast(t("fw.menu.copySystemFilesUnsupported"), { kind: "warning" });
            break;
          case "writeFailed":
            showToast(t("fw.menu.copySystemFilesWriteFailed"), { kind: "error" });
            break;
          case "invalidPath":
          case "unavailablePath":
          case "empty":
            showToast(t("fw.menu.copySystemFilesSelectionChanged"), { kind: "error" });
            break;
          default:
            showToast(t("fw.menu.copySystemFilesFailed"), { kind: "error" });
        }
      } catch {
        showToast(t("fw.menu.copySystemFilesFailed"), { kind: "error" });
      } finally {
        exportingSystemFiles.current = false;
      }
    },
    [showToast, t],
  );

  return { exportSystemFiles, exportingSystemFiles };
}
