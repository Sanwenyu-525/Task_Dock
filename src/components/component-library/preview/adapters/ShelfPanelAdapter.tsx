//! ShelfPanel 受控预览宿主：真实 ShelfPanel + 预览实例专属依赖装配。
//! 不读取/替换全局 useShelfStore，不执行文件桥、对话框、系统剪贴板或真实 IPC。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import ShelfPanel from "../../../shelf/ShelfPanel";
import "../../../shelf/shelf-ui.css";
import type { PreviewAdapterProps } from "../types";
import { createShelfPreviewDependencies } from "./shelfPreviewDependencies";

export default function ShelfPanelAdapter({ props, log }: PreviewAdapterProps) {
  const mode = props.mode === "empty" ? "empty" : "filled";
  const [lastEvent, setLastEvent] = useState("预览 Store 已创建，全部数据仅保存在内存");
  const reportRef = useRef<(message: string) => void>(() => {});

  const dependencies = useMemo(
    () => createShelfPreviewDependencies(mode, (message) => reportRef.current(message)),
    [mode],
  );

  const report = useCallback(
    (message: string) => {
      setLastEvent(message);
      log(message);
    },
    [log],
  );
  reportRef.current = report;

  useEffect(() => {
    log(
      `ShelfPanel 演示数据：${mode === "empty" ? "空暂存架" : "5 条内存条目"}；内存依赖，不执行真实 IPC`,
    );
  }, [mode, log]);

  return (
    <div className="cl-business-preview cl-shelf-preview" data-preview-mode={mode}>
      <p className="cl-muted cl-shelf-preview-event" data-preview-event role="status">
        最近预览事件：{lastEvent}
      </p>
      <ShelfPanel dependencies={dependencies} />
    </div>
  );
}
