//! CodeMirror 6 编辑区域；模块/语言仅在进入编辑时加载，卸载销毁 EditorView。

import { useEffect, useRef, useState } from "react";
import { Search } from "lucide-react";
import type { EditorHandle } from "./FileEditorDialog";
import { applyTextEdits, decodeEditableText, encodeEditableText, TextEncodingError } from "./textEncoding";
import { useLocale } from "../../../hooks/useLocale";
import { useCtrlWheelZoom } from "../../../hooks/useCtrlWheelZoom";
import TextFontSizeControl from "../TextFontSizeControl";
import { stepTextFontSize, type TextFontStep } from "../textFontSize";
import { registerOverlay } from "../../../lib/overlayStack";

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
  const openSearch = useRef<(() => void) | undefined>(undefined);
  const [searchOpen, setSearchOpen] = useState<boolean | null>(null);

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
    let releaseSearchOverlay: (() => void) | undefined;
    fontSizeRef.current = null;
    setFontSize(null);
    setSearchOpen(null);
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
      const emptyHint = new Compartment();
      const localeConfig = () => EditorState.phrases.of(callbacks.current.locale === "zh-CN" ? CHINESE_PHRASES : {});
      const attributes = () => view.EditorView.contentAttributes.of({ "aria-label": callbacks.current.t("fw.editor.textAria"), lang: callbacks.current.locale, spellcheck: "false" });
      const emptyHintConfig = () => readOnly ? [] : view.placeholder(callbacks.current.t("fw.editor.emptyHint"));
      const editor = new view.EditorView({
        parent: mount.current,
        state: EditorState.create({
          doc: model.text,
          extensions: [
            phrases.of(localeConfig()), EditorState.readOnly.of(readOnly),
            view.EditorView.editable.of(!readOnly), view.EditorView.lineWrapping,
            contentAttributes.of(attributes()), emptyHint.of(emptyHintConfig()),
            fontStyle.of([]),
            view.lineNumbers(), view.highlightActiveLineGutter(), view.drawSelection(), view.highlightActiveLine(),
            commands.history(), search.highlightSelectionMatches(),
            language.syntaxHighlighting(language.defaultHighlightStyle), language.bracketMatching(),
            view.keymap.of([...commands.defaultKeymap, ...commands.historyKeymap, ...search.searchKeymap]),
            view.EditorView.updateListener.of((update) => {
              const panelOpen = search.searchPanelOpen(update.state);
              if (panelOpen !== search.searchPanelOpen(update.startState)) {
                setSearchOpen(panelOpen);
                releaseSearchOverlay?.();
                // 搜索栏是编辑 Dialog 内的子层；一次 Escape 只关闭这一层，不触发离开保护。
                releaseSearchOverlay = panelOpen ? registerOverlay({
                  kind: "sublayer", root: update.view.dom.querySelector<HTMLElement>(".cm-search"),
                  onEscape: () => { search.closeSearchPanel(update.view); },
                }) : undefined;
              }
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
      openSearch.current = () => { search.openSearchPanel(editor); };
      setSearchOpen(false);
      reconfigureLocale.current = () => editor.dispatch({ effects: [
        phrases.reconfigure(localeConfig()), contentAttributes.reconfigure(attributes()), emptyHint.reconfigure(emptyHintConfig()),
      ] });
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
      destroy = () => {
        releaseSearchOverlay?.(); openSearch.current = undefined;
        reconfigureLocale.current = undefined; applyFontSize.current = undefined; fontSizeRef.current = null; editor.destroy();
      };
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
        <div className="fw-text-editor-tools">
          <button type="button" className="fw-icon-btn fw-text-editor-find"
            aria-label={t("fw.editor.find")} data-tip={`${t("fw.editor.find")} · Ctrl+F`} aria-keyshortcuts="Control+F"
            aria-expanded={searchOpen ?? false} disabled={searchOpen === null} onClick={() => openSearch.current?.()}>
            <Search size={14} aria-hidden="true" />
          </button>
          <TextFontSizeControl value={fontSize} onStep={stepFont} preserveFocus />
        </div>
      </div>
    </div>
  );
}
