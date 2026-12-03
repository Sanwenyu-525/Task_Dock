//! Toast 受控预览：真实 Toast 组件 + 本地快照；不写全局 Store。

import { useState } from "react";

import Toast from "../../../Toast";
import type { ToastData } from "../../../../store/useUiStore";
import type { PreviewAdapterProps } from "../types";

function demos(kind: string): ToastData[] {
  if (kind === "stack") {
    return [
      { id: 1, kind: "success", message: "组件库索引已更新", at: 1 },
      { id: 2, kind: "warning", message: "扫描范围包含 1 个不支持的文件", code: "scan.partial", at: 2 },
      { id: 3, kind: "error", message: "项目源扫描失败", code: "scan.failed", detail: "演示错误：未写入真实日志", at: 3 },
      {
        id: 4,
        kind: "info",
        message: "已复制组件导入示例",
        action: { label: "撤销", run: () => undefined },
        at: 4,
      },
    ];
  }
  return [{ id: 1, kind: "success", message: "组件预览已恢复默认状态", at: 1 }];
}

export default function ToastAdapter({ props, log }: PreviewAdapterProps) {
  const [toasts, setToasts] = useState<ToastData[]>(() => demos(String(props.kind ?? "single")));

  return (
    <div className="cl-toast-preview-host">
      <Toast
        toasts={toasts}
        onDismiss={(id) => {
          setToasts((items) => items.filter((item) => item.id !== id));
          log("演示操作：关闭 Toast");
        }}
      />
      {toasts.length === 0 ? (
        <button
          type="button"
          className="btn sm cl-ghost"
          onClick={() => {
            setToasts(demos(String(props.kind ?? "single")));
            log("演示操作：恢复 Toast 快照");
          }}
        >
          恢复演示 Toast
        </button>
      ) : null}
    </div>
  );
}
