//! 从 ClipboardLiteViews 拆出：文件列表查看视图。
//! 只展示已有路径与数量，不做扫描、移动或删除。

import { useRef } from "react";
import { FileText } from "lucide-react";
import type { ClipboardItem } from "../../lib/bridge";
import { fileBaseName } from "../../lib/clipboardUi";
import { useFocusRestore, useOverlayLayer } from "../ui/overlay";
import { EmptyState, sizeLabel } from "./PanelKit";
import { dirOf, FILE_LIST_LIMIT, liteTitle, shortTitle } from "./ClipboardLiteViews.helpers";
import ClipboardLiteShell, { type LiteViewProps } from "./ClipboardLiteViews.Shell";

/** 文件列表查看：只展示已有路径与数量，不做扫描、移动或删除。 */
export function ClipboardLiteFilesView({
  item,
  onBack,
  onOpenFull,
  onCopyItem,
}: LiteViewProps & {
  item: ClipboardItem;
  onCopyItem: (id: string, what: string) => Promise<boolean>;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  useFocusRestore(true);
  useOverlayLayer("sublayer", true, onBack, rootRef);
  const paths = item.file_paths;
  const shown = paths.slice(0, FILE_LIST_LIMIT);
  return (
    <ClipboardLiteShell
      title={shortTitle(liteTitle(item))}
      sub={`文件 · ${paths.length} 个 · ${sizeLabel(item.byte_size)}`}
      rootRef={rootRef}
      onBack={onBack}
      onOpenFull={onOpenFull}
      footer={
        <>
          <span className="cap-foot-note">
            {paths.length > FILE_LIST_LIMIT
              ? `仅显示前 ${FILE_LIST_LIMIT} 个文件`
              : `${paths.length} 个文件`}
          </span>
          <div className="cap-clip-foot-actions">
            <button
              type="button"
              className="cap-mini"
              disabled={paths.length === 0}
              onClick={() => void onCopyItem(item.id, "文件列表")}
            >
              复制文件列表
            </button>
            <button type="button" className="cap-link" onClick={onOpenFull}>
              完整剪贴板
            </button>
          </div>
        </>
      }
    >
      {paths.length === 0 ? (
        <EmptyState
          icon={<FileText size={20} strokeWidth={1.6} aria-hidden="true" />}
          text="没有可显示的文件"
        />
      ) : (
        <div className="cap-clip-scroll">
          {shown.map((path) => {
            const dir = dirOf(path);
            return (
              <div className="cap-card cap-clip-file" key={path} title={path}>
                <span className="cap-clip-file-name">{fileBaseName(path)}</span>
                {dir ? <span className="cap-clip-file-dir">{dir}</span> : null}
              </div>
            );
          })}
        </div>
      )}
    </ClipboardLiteShell>
  );
}
