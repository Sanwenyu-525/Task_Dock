//! CodeMirror 6 编辑区域；模块/语言仅在进入编辑时加载，卸载销毁 EditorView。

import { useEffect, useRef, useState } from "react";
import type { EditorHandle } from "./FileEditorDialog";
import { applyTextEdits, decodeEditableText, encodeEditableText, TextEncodingError } from "./textEncoding";
import { useLocale } from "../../../hooks/useLocale";
import { useCtrlWheelZoom } from "../../../hooks/useCtrlWheelZoom";
import TextFontSizeControl from "../TextFontSizeControl";
import { stepTextFontSize, type TextFontStep } from "../textFontSize";

interface Props {
  bytes: Uint8Array;
  path: string;
  readOnly: boolean;
  autoFocus?: boolean;
  onReady: (handle: EditorHandle) => void;
  onChange: () => void;
  onError: (error: unknown) => void;
}

const CHINESE_PHRASES = {
  "Find": "查找", "Replace": "替换", "next": "下一个", "previous": "上一个",
  "all": "全部", "match case": "区分大小写", "by word": "全词匹配",
  "regexp": "正则表达式", "replace": "替换", "replace all": "全部替换",
  "close": "关闭", "Go to line": "跳转到行", "go": "跳转", "Selection deleted": "已删除选区",
};

export default function TextFileEditor({ bytes, path, readOnly, autoFocus = true, onReady, onChange, onError }: Props) {
  const { t, locale } = useLocale();
  const mount = useRef<HTMLDivElement>(null);
  const callbacks = useRef({ onReady, onChange, onError, t, locale, autoFocus });
  callbacks.current = { onReady, onChange, onError, t, locale, autoFocus };
  const reconfigureLocale = useRef<(() => void) | undefined>(undefined);
  const [format, setFormat] = useState("");
  const [fontSize, setFontSize] = useState<number | null>(null);
  const fontSizeRef = useRef<number | null>(null);
  const applyFontSize = useRef<((size: number) => void) | undefined>(undefined);

  const stepFont = (direction: TextFontStep) => {
    const current = fontSizeRef.current;
    if (current === null || !applyFontSize.current) return;
    const next = stepTextFontSize(current, direction);
    if (next === current) return;
    fontSizeRef.current = next;
    applyFontSize.current(next);
    setFontSize(next);
  };
  useCtrlWheelZoom(mount, stepFont, { enabled: fontSize !== null });

  useEffect(() => {
    let alive = true;
    const focusAtLoad = document.activeElement;
    const panel = mount.current?.closest("[role='dialog']");
    let destroy: (() => void) | undefined;
    fontSizeRef.current = null;
    setFontSize(null);
    void (async () => {
      let model = decodeEditableText(bytes);
      const initialModel = model;
      const mixed = model.newlineLabel === "mixed";
      const [{ EditorState, Compartment }, view, commands, language, search, { languages }] = await Promise.all([
        import("@codemirror/state"), import("@codemirror/view"), import("@codemirror/commands"),
        import("@codemirror/language"), import("@codemirror/search"), import("@codemirror/language-data"),
      ]);
      if (!alive || !mount.current) return;
      const phrases = new Compartment();
      const contentAttributes = new Compartment();
      const fontStyle = new Compartment();
      const localeConfig = () => EditorState.phrases.of(callbacks.current.locale === "zh-CN" ? CHINESE_PHRASES : {});
      const attributes = () => view.EditorView.contentAttributes.of({ "aria-label": callbacks.current.t("fw.editor.textAria"), lang: callbacks.current.locale, spellcheck: "false" });
      const editor = new view.EditorView({
        parent: mount.current,
        state: EditorState.create({
          doc: model.text,
          extensions: [
            phrases.of(localeConfig()), EditorState.readOnly.of(readOnly),
            view.EditorView.editable.of(!readOnly), view.EditorView.lineWrapping,
            contentAttributes.of(attributes()),
            fontStyle.of([]),
            view.lineNumbers(), view.highlightActiveLineGutter(), view.drawSelection(), view.highlightActiveLine(),
            commands.history(), search.highlightSelectionMatches(),
            language.syntaxHighlighting(language.defaultHighlightStyle), language.bracketMatching(),
            view.keymap.of([...commands.defaultKeymap, ...commands.historyKeymap, ...search.searchKeymap]),
            view.EditorView.updateListener.of((update) => {
              if (!update.docChanged) return;
              if (mixed) {
                const edits: { from: number; to: number; insert: string }[] = [];
                update.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
                  edits.push({ from, to, insert: inserted.toString() });
                });
                model = applyTextEdits(model, edits);
                if (model.text === initialModel.text) model = initialModel;
              }
              callbacks.current.onChange();
            }),
          ],
        }),
      });
      reconfigureLocale.current = () => editor.dispatch({ effects: [phrases.reconfigure(localeConfig()), contentAttributes.reconfigure(attributes())] });
      applyFontSize.current = (size) => {
        editor.dispatch({ effects: fontStyle.reconfigure(view.EditorView.editorAttributes.of({ style: `font-size: ${size}px` })) });
        editor.requestMeasure();
      };
      // 首次沿用 .cm-editor 的现有 CSS（--font-size-body），只在用户调节后覆盖显示字号。
      const initialFontSize = Number.parseFloat(window.getComputedStyle(editor.dom).fontSize);
      if (Number.isFinite(initialFontSize)) {
        fontSizeRef.current = initialFontSize;
        setFontSize(initialFontSize);
      }
      destroy = () => { reconfigureLocale.current = undefined; applyFontSize.current = undefined; fontSizeRef.current = null; editor.destroy(); };
      setFormat(`${model.encoding} · ${model.newlineLabel}`);
      callbacks.current.onReady({ getBytes: async () => encodeEditableText(mixed ? model : {
        ...model, raw: editor.state.doc.sliceString(0, undefined, model.newline),
      }) });
      const current = document.activeElement;
      // 只把首次入口/默认面板焦点交给正文；加载中已选定的 Dialog 内控件保持原位。
      const unchangedEntry = current === focusAtLoad && (!panel || !panel.contains(current));
      if (callbacks.current.autoFocus && (current === document.body || current === panel || unchangedEntry)) editor.focus();
      const description = language.LanguageDescription.matchFilename(languages, path);
      if (description) {
        // 语法包慢到达不阻塞编辑；只为当前扩展名加载一份支持。
        const support = await description.load();
        if (alive) editor.dispatch({ effects: (await import("@codemirror/state")).StateEffect.appendConfig.of(support) });
      }
    })().catch((error: unknown) => {
      if (!alive) return;
      callbacks.current.onError(error instanceof TextEncodingError
        ? new Error(callbacks.current.t(error.code === "binary" ? "fw.editor.binaryFailure" : "fw.editor.encodingFailure")) : error);
    });
    return () => { alive = false; destroy?.(); };
  }, [bytes, path, readOnly]);
  useEffect(() => { reconfigureLocale.current?.(); }, [locale]);

  return (
    <div className="fw-text-editor">
      <div ref={mount} className="fw-text-editor-mount" />
      <div className="fw-editor-format fw-text-editor-status">
        <span>{format ? format.replace("mixed", t("fw.editor.mixedNewlines")) : t("fw.editor.loadingText")}</span>
        <TextFontSizeControl value={fontSize} onStep={stepFont} preserveFocus />
      </div>
    </div>
  );
}
