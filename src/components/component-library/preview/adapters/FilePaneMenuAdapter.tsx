//! 真实 FilePane 生产菜单宿主 + 同一生产菜单构造；所有动作都是实例内存回调。
import { useRef, useState } from "react";
import FilePaneMenu from "../../../files/FilePaneMenu";
import { buildFileContextMenu } from "../../../files/fileContextMenu";
import { useLocale } from "../../../../hooks/useLocale";
import type { FolderTab } from "../../../../store/useFilesWorkspaceStore";
import type { PreviewAdapterProps } from "../types";

const DIR = "D:\\TaskDockDemo";
const initialTab: FolderTab = {
  tabId: "preview-tab", openedPath: DIR, path: DIR, history: [DIR], historyIndex: 0,
  viewMode: "list", sortField: "name", sortAsc: true, search: "", showHidden: false,
};

export default function FilePaneMenuAdapter({ props, log }: PreviewAdapterProps) {
  const { t } = useLocale();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [tab, setTab] = useState(initialTab);
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null);
  const blank = props.blank === true;
  const report = (action: string) => log(`预览内存操作：${action}`);
  const items = buildFileContextMenu({
    context: {
      id: 1, x: point?.x ?? 0, y: point?.y ?? 0,
      source: { stateKey: "preview", paneId: "preview-pane", tabId: tab.tabId, dir: DIR },
      projectIdentity: "preview", entry: blank ? null : { name: "README.md", kind: "file", ext: "md", size: 24, modifiedMs: 1, hidden: false, category: "text" },
      selection: blank ? [] : [`${DIR}\\README.md`], targets: [], knownPaths: [], focusTarget: triggerRef.current,
    }, tab, t, pasteEnabled: false, cutCount: 0, systemExportSupported: false, systemExportBusy: false, compareEnabled: false, canUndoDelete: false,
    actions: {
      open: () => report("打开"), openWith: () => report("打开方式"), preview: () => report("预览"),
      clipboard: (mode) => report(mode), exportSystem: () => report("系统导出"), copyText: (text) => report(`复制 ${text}`),
      transfer: (effect) => report(effect), rename: () => report("重命名"), batchRename: () => report("批量重命名"),
      compare: () => report("比较"), shelf: () => report("暂存"), terminal: () => report("终端"),
      reveal: () => report("定位"), details: () => report("详情"), nativeProps: () => report("系统属性"),
      delete: (permanent) => report(permanent ? "永久删除演示" : "删除演示"), paste: () => report("粘贴"),
      cancelCut: () => report("取消剪切"), create: (kind) => report(`新建 ${kind}`), refresh: () => report("刷新"),
      // The preview has no recycle-bin receipts and never calls the filesystem.
      undoDelete: () => {},
      patchTab: (patch) => { setTab((current) => ({ ...current, ...patch })); report("修改演示视图"); },
    },
  });
  return <div data-preview-file-pane-menu>
    <button ref={triggerRef} type="button" className="btn" onClick={() => {
      const rect = triggerRef.current?.getBoundingClientRect();
      setPoint({ x: rect?.left ?? 0, y: rect?.bottom ?? 0 });
    }}>{blank ? "打开文件窗格空白菜单" : "打开 README.md 文件菜单"}</button>
    {point && <FilePaneMenu x={point.x} y={point.y} items={items} menuLabel="FilePane 生产菜单预览" restoreFocusTo={triggerRef.current} onClose={() => setPoint(null)} />}
  </div>;
}
