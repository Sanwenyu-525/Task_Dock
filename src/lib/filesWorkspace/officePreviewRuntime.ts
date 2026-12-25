//! 保持 npm 发行包的相对 Worker/WASM 路径。Vite 只托管资源，不二次打包解析器。

import type * as Docx from "@silurus/ooxml/docx";
import type * as Xlsx from "@silurus/ooxml/xlsx";
import type * as Pptx from "@silurus/ooxml/pptx";
import type * as LegacyDoc from "@silurus/ooxml-legacy-office/doc";
import type * as LegacyXls from "@silurus/ooxml-legacy-office/xls";
import type * as LegacyPpt from "@silurus/ooxml-legacy-office/ppt";
import type * as Odt from "@silurus/ooxml-opendocument/odt";
import type * as Ods from "@silurus/ooxml-opendocument/ods";
import type * as Odp from "@silurus/ooxml-opendocument/odp";
import type { OfficePreviewFamily, OfficePreviewPosition } from "./officePreview";

interface RuntimeCallbacks {
  onPositionChange(position: OfficePreviewPosition): void;
  onError(error: unknown): void;
  onPartial(): void;
}

export interface OfficeRuntimeViewer {
  load(input: ArrayBuffer): Promise<void>;
  destroy(): void;
  resize(): void;
  goTo(index: number): Promise<void>;
  getPosition(): OfficePreviewPosition;
}

let moduleLoadAttempt = 0;

async function loadModule<T>(path: string): Promise<T> {
  const url = new URL(`/office-preview/${path}`, document.baseURI);
  // 每次加载带递增查询串：失败过的模块地址不会被浏览器缓存的失败结果挡住，重试才会真的重新请求。
  url.searchParams.set("attempt", String(++moduleLoadAttempt));
  try {
    return await import(/* @vite-ignore */ url.href) as T;
  } catch (cause) {
    // 解析器模块没有随页面加载成功（开发服务器已停止或资源缺失）：归类为运行环境不可用，
    // 由界面给出可操作提示，而不是把原始英文异常直接展示给用户。
    throw Object.assign(new Error(`Office 预览组件加载失败：${url.href}`), {
      code: "office-runtime-unavailable",
      cause,
    });
  }
}

// 不注册在线字体源；不让文档链接打开外部窗口。解析、版式、图像都有本地资源预算。
const COMMON_OPTIONS = {
  mode: "worker" as const,
  fonts: [],
  cjkFallback: "sc" as const,
  enableHyperlinks: false,
  workerTimeoutMs: 30_000,
  resourceLimits: {
    maxArchiveEntryBytes: 32 * 1024 * 1024,
    maxTotalInflatedBytes: 128 * 1024 * 1024,
    maxArchiveEntries: 2048,
  },
  imageResources: {
    decodedByteBudget: 16 * 1024 * 1024,
    resolution: "display" as const,
    strategy: "adaptive" as const,
  },
  xlsxWorksheetLimits: {
    maxRows: 50_000,
    maxCells: 500_000,
    maxOwnedUtf8Bytes: 32 * 1024 * 1024,
    maxJsonBytes: 64 * 1024 * 1024,
  },
};

export async function createOfficeRuntimeViewer(
  host: HTMLElement,
  family: OfficePreviewFamily,
  ext: string,
  callbacks: RuntimeCallbacks,
  maxInputBytes: number,
): Promise<OfficeRuntimeViewer> {
  const shared = { ...COMMON_OPTIONS, onError: callbacks.onError, onPartFailure: callbacks.onPartial };
  if (family === "docx") {
    const { DocxScrollViewer } = await loadModule<typeof Docx>("core/docx.mjs");
    const source: Pick<Docx.DocxScrollViewerOptions, "legacyDoc" | "odt"> = {};
    if (ext === "doc" || ext === "dot") {
      source.legacyDoc = (await loadModule<typeof LegacyDoc>("legacy/doc.mjs")).createLegacyDoc({ maxInputBytes });
    } else if (ext === "odt" || ext === "ott") {
      source.odt = (await loadModule<typeof Odt>("odf/odt.mjs")).odt;
    }
    const viewer = new DocxScrollViewer(host, {
      ...shared, ...source, enableTextSelection: true, progressiveLayout: true,
      refitOnResize: true, overscan: 1,
      onVisiblePageChange: (index, total, complete) => callbacks.onPositionChange({
        kind: "page", index, total, label: String(index + 1), layoutComplete: complete,
      }),
      onLayoutComplete: (error) => { if (error) callbacks.onError(error); },
    });
    return {
      load: (input) => viewer.load(input), destroy: () => viewer.destroy(),
      resize: () => viewer.relayout(), goTo: async (index) => viewer.scrollToPage(index),
      getPosition: () => ({ kind: "page", index: viewer.topVisiblePage, total: viewer.pageCount,
        label: String(viewer.topVisiblePage + 1), layoutComplete: viewer.layoutComplete }),
    };
  }
  if (family === "xlsx") {
    const { XlsxViewer } = await loadModule<typeof Xlsx>("core/xlsx.mjs");
    const source: Pick<Xlsx.XlsxViewerOptions, "legacyXls" | "ods"> = {};
    if (ext === "xls" || ext === "xlt") {
      source.legacyXls = (await loadModule<typeof LegacyXls>("legacy/xls.mjs")).createLegacyXls({ maxInputBytes });
    } else if (ext === "ods" || ext === "ots") {
      source.ods = (await loadModule<typeof Ods>("odf/ods.mjs")).ods;
    }
    // onReady/onSheetChange 可在 load 尚未返回时触发，名称由回调快照持有。
    let names: readonly string[] = [];
    const viewer = new XlsxViewer(host, {
      ...shared, ...source, showZoomSlider: true,
      onReady: (value) => { names = [...value]; },
      onSheetChange: (index, total) => callbacks.onPositionChange({
        kind: "sheet", index, total, label: names[index] ?? String(index + 1), names, layoutComplete: true,
      }),
    });
    return {
      load: (input) => viewer.load(input), destroy: () => viewer.destroy(),
      resize: () => viewer.fitWidth(), goTo: (index) => viewer.goToSheet(index),
      getPosition: () => ({ kind: "sheet", index: viewer.sheetIndex, total: viewer.sheetCount,
        label: viewer.sheetNames[viewer.sheetIndex] ?? "", names: viewer.sheetNames, layoutComplete: true }),
    };
  }
  const { PptxScrollViewer } = await loadModule<typeof Pptx>("core/pptx.mjs");
  const source: Pick<Pptx.PptxScrollViewerOptions, "legacyPpt" | "odp"> = {};
  if (ext === "ppt" || ext === "pot" || ext === "pps") {
    source.legacyPpt = (await loadModule<typeof LegacyPpt>("legacy/ppt.mjs")).createLegacyPpt({ maxInputBytes });
  } else if (ext === "odp" || ext === "otp") {
    source.odp = (await loadModule<typeof Odp>("odf/odp.mjs")).odp;
  }
  const viewer = new PptxScrollViewer(host, {
    ...shared, ...source, enableTextSelection: true, progressiveLayout: true,
    refitOnResize: true, overscan: 1,
    onVisibleSlideChange: (index, total, complete) => callbacks.onPositionChange({
      kind: "slide", index, total, label: String(index + 1), layoutComplete: complete,
    }),
    onLayoutComplete: (error) => { if (error) callbacks.onError(error); },
  });
  return {
    load: (input) => viewer.load(input), destroy: () => viewer.destroy(),
    resize: () => viewer.relayout(), goTo: async (index) => viewer.scrollToSlide(index),
    getPosition: () => ({ kind: "slide", index: viewer.topVisibleSlide, total: viewer.slideCount,
      label: String(viewer.topVisibleSlide + 1), layoutComplete: viewer.layoutComplete }),
  };
}
