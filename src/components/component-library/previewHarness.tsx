/**
 * 组件库视觉验收专用页面（仅 Vite 开发/截图使用，不进入主应用构建）。
 *
 * 用真实的 ComponentLibraryPanel + 全局样式，在浏览器中渲染；仅把 Tauri 的
 * 只读索引命令桩成空数组，避免为了截图启动原生窗口。
 */

import { useEffect } from "react";
import { createRoot } from "react-dom/client";

import "../../styles.css";
import "../../windowControlStyles";
import "../../styles-components.css";
import ComponentLibraryPanel from "./ComponentLibraryPanel";
import CatalogWorkbench from "./CatalogWorkbench";
import { builtinToCatalog, styleToCatalog, type CatalogAsset } from "./catalogModel";
import { BUILTIN_CATALOG } from "../../lib/componentLibrary/builtinCatalog.generated";
import { loadCatalogDetail } from "./builtinCatalog";
import ComponentPreview from "./ComponentPreview";
import { defaultScenario, previewEntryForAsset } from "./preview/registry";

const params = new URLSearchParams(location.search);
if (params.get("theme") === "dark") {
  document.documentElement.dataset.theme = "dark";
}
const syntheticCount = Number(params.get("synthetic") ?? 0);
const syntheticAssets = syntheticCount > 0
  ? Array.from({ length: syntheticCount }, (_, index) => {
      const source = index % (BUILTIN_CATALOG.assets.length + BUILTIN_CATALOG.styleAssets.length);
      if (source < BUILTIN_CATALOG.assets.length) {
        const base = builtinToCatalog(BUILTIN_CATALOG.assets[source]);
        return { ...base, key: `${base.key}#synthetic-${index}`, id: `${base.id}#synthetic-${index}` };
      }
      const base = styleToCatalog(BUILTIN_CATALOG.styleAssets[source - BUILTIN_CATALOG.assets.length]);
      return { ...base, key: `${base.key}#synthetic-${index}`, id: `${base.id}#synthetic-${index}` };
    })
  : null;

async function loadSyntheticDetail(asset: CatalogAsset) {
  const id = asset.builtin?.id ?? asset.style?.id ?? asset.id;
  const detail = await loadCatalogDetail({ ...asset, id, key: id });
  return { ...detail, id: asset.id, key: asset.key };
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
  const thumbnailId = params.get("thumbnail");
  if (thumbnailId) {
    const asset = BUILTIN_CATALOG.assets.find((item) => item.id === thumbnailId);
    const entry = asset ? previewEntryForAsset(asset.id, asset.modulePath) : null;
    if (!asset || !entry) return <p role="alert">Unknown preview asset</p>;
    return <div className="cl-root cl-thumbnail-capture" data-thumbnail-fingerprint={`${BUILTIN_CATALOG.meta.sourceHash}:${defaultScenario(entry).scenarioId}`} style={{ width: 640, height: 360, overflow: "hidden" }}>
      <ComponentPreview component={asset} variant="detail" showFeedback={false} theme={params.get("theme") === "dark" ? "dark" : "light"} />
    </div>;
  }
  if (syntheticAssets) {
    return (
      <div className="cl-root" style={{ height: "100vh", padding: 16 }}>
        <CatalogWorkbench assets={syntheticAssets} loadDetail={loadSyntheticDetail} onNotice={() => undefined} />
      </div>
    );
  }
  return (
    <div className="cl-root" style={{ height: "100vh", padding: 16 }}>
      <ComponentLibraryPanel />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Harness />);
