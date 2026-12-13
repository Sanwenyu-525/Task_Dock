import { invokeCommand } from "../errors";

export type SystemFileClipboardExport =
  | { status: "written"; copied: number; requested: number }
  | { status: "tooMany"; limit: number }
  | {
      status:
        | "empty"
        | "invalidPath"
        | "unavailablePath"
        | "protectedPath"
        | "changed"
        | "busy"
        | "timeout"
        | "unsupported"
        | "writeFailed";
    };

/**
 * Explorer 文件对象（CF_HDROP）只在 Windows 宿主可用。
 *
 * 非 Windows 不展示该入口；后端仍返回 `unsupported`，两层各守一侧，不互相替代。
 */
export function supportsExplorerFileExport(): boolean {
  if (typeof navigator === "undefined") return false;
  const data = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData;
  const platform = data?.platform ?? navigator.platform ?? "";
  if (platform) return /^win/i.test(platform);
  return /Windows NT/i.test(navigator.userAgent ?? "");
}

/** File objects (CF_HDROP), not path text, with no internal clipboard write. */
export function exportPathsToSystemClipboard(paths: readonly string[]) {
  return invokeCommand<SystemFileClipboardExport>("fs_copy_paths_to_system_clipboard", { paths });
}
