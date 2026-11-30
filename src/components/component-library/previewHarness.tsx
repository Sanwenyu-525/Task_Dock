/**
 * 组件库视觉验收专用页面（仅 Vite 开发/截图使用，不进入主应用构建）。
 *
 * 用真实的 ComponentLibraryPanel + 全局样式，在浏览器中渲染；仅把 Tauri 的
 * 只读索引命令桩成空数组，避免为了截图启动原生窗口。
 */

import { useEffect } from "react";
import { createRoot } from "react-dom/client";

import "../../styles.css";
import "../../styles-themes.css";
import "../../styles-flat.css";
import "../../styles-tokens.css";
import "../../styles-ui.css";
import "../../styles-components.css";
import ComponentLibraryPanel from "./ComponentLibraryPanel";

const params = new URLSearchParams(location.search);
if (params.get("theme") === "dark") {
  document.documentElement.dataset.theme = "dark";
}

// 仅浏览器视觉验收：Tauri 只读索引命令返回空，不执行任何项目代码。
(window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
  invoke: async (command: string) => {
    if (
      command === "component_library_source_list" ||
      command === "component_library_component_list" ||
      command === "component_library_token_list"
    ) {
      return [];
    }
    throw new Error(`preview harness: 未授权的 Tauri 命令 ${command}`);
  },
  transformCallback: (callback: unknown) => callback,
  unregisterCallback: () => undefined,
  convertFileSrc: (value: string) => value,
};

function Harness() {
  useEffect(() => {
    document.documentElement.dataset.locale = "zh-CN";
    document.documentElement.lang = "zh-CN";
  }, []);
  return (
    <div className="cl-root" style={{ height: "100vh", padding: 16 }}>
      <ComponentLibraryPanel />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Harness />);
