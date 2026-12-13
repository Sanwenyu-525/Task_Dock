//! EigenPal 本地 DOCX 适配器；仅编辑入口加载引擎/中文目录/CSS，不使用远程文档服务。

import { useEffect, useRef, useState } from "react";
import { Minus, Plus } from "lucide-react";
import type { Editor } from "@docx-editor.dev/core/contracts/editor";
import type { TranslationKey } from "@docx-editor.dev/i18n";
import type { EditorHandle } from "./FileEditorDialog";
import { useLocale } from "../../../hooks/useLocale";

interface Props {
  bytes: Uint8Array;
  path: string;
  readOnly: boolean;
  onReady: (handle: EditorHandle) => void;
  onChange: () => void;
  onError: (error: unknown) => void;
  onSave: () => void;
}
type Runtime = {
  module: typeof import("@docx-editor.dev/react");
  locale: (typeof import("@docx-editor.dev/i18n/zh-CN"))["default"];
  styles: string;
};

export default function DocxFileEditor({ bytes, readOnly, onReady, onChange, onError, onSave }: Props) {
  const { t, locale } = useLocale();
  const [runtime, setRuntime] = useState<Runtime | null>(null);
  const cleanupRef = useRef<(() => void) | undefined>(undefined);
  const callbacks = useRef({ onReady, onError, t });
  callbacks.current = { onReady, onError, t };

  useEffect(() => {
    let alive = true;
    void Promise.all([
      import("@docx-editor.dev/react"),
      locale === "zh-CN" ? import("@docx-editor.dev/i18n/zh-CN") : import("@docx-editor.dev/i18n/en"),
      // 项目生产构建会合并全局 CSS；随编辑器加载并随会话卸载这份样式。
      import("@docx-editor.dev/core/styles/editor.css?inline"),
    ]).then(([module, catalogue, styles]) => {
      if (alive) setRuntime({ module, locale: catalogue.default, styles: styles.default });
    }).catch((error: unknown) => { if (alive) callbacks.current.onError(error); });
    return () => { alive = false; };
  }, [locale]);
  useEffect(() => () => cleanupRef.current?.(), []);

  function ready(editor: Editor) {
    const inspect = () => {
      const state = editor.snapshot();
      if (state.openFailure || state.parseError) {
        callbacks.current.onError(new Error(callbacks.current.t("fw.editor.docxFailure")));
        return;
      }
      if (!state.isLoading && !state.isOpening) {
        if (!state.editable && !readOnly) {
          callbacks.current.onError(new Error(callbacks.current.t("fw.editor.docxUnsupported")));
          return;
        }
        callbacks.current.onReady({
          getBytes: async () => {
            const buffer = await editor.save();
            return new Uint8Array(buffer);
          },
        });
      }
    };
    cleanupRef.current?.();
    const stop = [editor.on("change", inspect), editor.on("selectionChange", inspect),
      editor.on("error", (error) => callbacks.current.onError(error))];
    cleanupRef.current = () => { for (const unsubscribe of stop) unsubscribe(); };
    inspect();
  }

  if (!runtime) return <div className="fw-editor-loading" role="status">{t("fw.editor.loadingDocx")}</div>;
  const EditorComponent = runtime.module.DocxEditor;
  const LocaleProvider = runtime.module.LocaleProvider;
  return (
    <div className="fw-docx-editor">
      <style>{runtime.styles}</style>
      <LocaleProvider i18n={runtime.locale}>
        <EditorComponent.Root document={bytes} mode={readOnly ? "view" : "edit"} locale={locale}
          colorMode="system" onReady={ready}
          onChange={(change) => { if (!change.source) onChange(); }}>
          <LocalizedToolbar module={runtime.module} onSave={onSave} />
          <EditorComponent.HorizontalRuler />
          <EditorComponent.Viewport className="fw-docx-viewport">
            <EditorComponent.Content />
            <EditorComponent.Loading />
          </EditorComponent.Viewport>
          <DocxZoomControls module={runtime.module} />
        </EditorComponent.Root>
      </LocaleProvider>
    </div>
  );
}

/** 使用 Provider 已合并的目录（缺失中文键回落英文），不另加载全语言目录。 */
function LocalizedToolbar({ module, onSave }: { module: Runtime["module"]; onSave: () => void }) {
  const { t } = module.useTranslation();
  const Toolbar = module.DocxEditor.Toolbar;
  return <Toolbar onSave={onSave} t={(key: string, params?: Record<string, string | number>) => t(key as TranslationKey, params)} />;
}

/** 只修改引擎的视图缩放；不执行文档格式命令，也不参与保存状态。 */
function DocxZoomControls({ module }: { module: Runtime["module"] }) {
  const { t } = useLocale();
  const { zoom, isFit, auto, zoomIn, zoomOut, canZoomIn, canZoomOut } = module.useZoom();
  return (
    <div className="fw-docx-zoom-bar" role="group" aria-label={t("fw.editor.docxZoomAria")}>
      <span>{t("fw.editor.docxZoomAria")}</span>
      <button type="button" className="icon-btn sm" aria-label={t("fw.preview.zoomOut")}
        data-tip={t("fw.preview.zoomOut")} disabled={!canZoomOut} onClick={zoomOut}>
        <Minus size={14} aria-hidden="true" />
      </button>
      <span className="fw-docx-zoom-value" aria-live="polite" data-tip={t("fw.editor.docxZoomHint")}>
        {Math.round(zoom * 100)}%
      </span>
      <button type="button" className="icon-btn sm" aria-label={t("fw.preview.zoomIn")}
        data-tip={t("fw.preview.zoomIn")} disabled={!canZoomIn} onClick={zoomIn}>
        <Plus size={14} aria-hidden="true" />
      </button>
      <button type="button" className="btn fw-docx-zoom-fit" aria-pressed={isFit}
        onClick={auto}>{t("fw.preview.pdf.fitWidth")}</button>
    </div>
  );
}
