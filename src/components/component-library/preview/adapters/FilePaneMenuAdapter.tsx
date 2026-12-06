//! 真实 FilePane 菜单宿主；演示菜单项由 Adapter 注入，选择只更新本实例状态和日志。
import { useRef, useState } from "react";
import FilePaneMenu from "../../../files/FilePaneMenu";
import type { DropdownMenuItem } from "../../../ui/DropdownMenu";
import type { PreviewAdapterProps } from "../types";

export default function FilePaneMenuAdapter({ props, log }: PreviewAdapterProps) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null);
  const [lastAction, setLastAction] = useState<string | null>(null);
  const blank = props.blank === true;
  const report = (action: string) => {
    setLastAction(action);
    log(`预览内存操作：${action}`);
  };
  const items: DropdownMenuItem[] = blank ? [
    { key: "new-folder", label: "新建示例文件夹", onSelect: () => report("new-folder") },
    { key: "refresh", label: "刷新示例列表", onSelect: () => report("refresh") },
  ] : [
    { key: "open", label: "打开示例文件", onSelect: () => report("open") },
    { key: "copy", label: "复制示例文件", onSelect: () => report("copy") },
    { key: "separator", separator: true },
    { key: "details", label: "查看示例详情", onSelect: () => report("details") },
  ];
  return <div data-preview-file-pane-menu>
    <button ref={triggerRef} type="button" className="btn" onClick={() => {
      const rect = triggerRef.current?.getBoundingClientRect();
      setPoint({ x: rect?.left ?? 0, y: rect?.bottom ?? 0 });
    }}>{blank ? "打开文件窗格空白菜单" : "打开 README.md 文件菜单"}</button>
    <p role="status">{lastAction ? `已演示选择：${lastAction}` : "演示菜单项仅作用于当前预览。"}</p>
    {point && <FilePaneMenu x={point.x} y={point.y} items={items} menuLabel="FilePane 生产菜单宿主预览" restoreFocusTo={triggerRef.current} onClose={() => setPoint(null)} />}
  </div>;
}
