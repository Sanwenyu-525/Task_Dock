//! 从 ClipboardItemDetail 拆出的图片文字识别分区：提取按钮、加载态、结果文本与
//! 复制/搜索历史/设为标题操作、空结果与不可用/失败提示。面板状态由主组件持有，
//! 本分区只按 ocr 状态渲染，识别请求与取消由主组件的动作分发负责。

import { Copy, Pencil, ScanText, Search } from "lucide-react";
import Spinner from "../ui/Spinner";
import { ocrSearchKeyword, type OcrView } from "./ClipboardItemDetail.helpers";

interface OcrSectionProps {
  ocr: OcrView;
  onExtractText: () => void;
  onCopyOcrText: (text: string) => void;
  onSearchOcrText: (text: string) => void;
  onUseOcrTitle: (title: string) => void;
  onSearchHistory?: (query: string) => void;
}

export default function OcrSection({
  ocr,
  onExtractText,
  onCopyOcrText,
  onSearchOcrText,
  onUseOcrTitle,
  onSearchHistory,
}: OcrSectionProps) {
  return (
    <section className="clip-ocr-block" aria-label="图片文字识别">
      <div className="clip-block-head">
        <span>图片文字</span>
        <div className="clip-block-head-actions">
          <button
            className="btn sm"
            onClick={() => void onExtractText()}
            disabled={ocr.kind === "running"}
            aria-busy={ocr.kind === "running"}
            data-tip="使用本机 Windows 文字识别，离线执行，不上传图片"
          >
            {ocr.kind === "running" ? (
              <Spinner size={11} aria-hidden="true" />
            ) : (
              <ScanText size={11} aria-hidden="true" />
            )}
            {ocr.kind === "running" ? "识别中…" : "提取文字"}
          </button>
        </div>
      </div>

      {ocr.kind === "idle" && (
        <div className="clip-ocr-status">
          识别这张图片中的文字，全程在本机离线执行，不上传图片或文字。
        </div>
      )}

      {ocr.kind === "running" && (
        <div className="clip-ocr-status" role="status">
          正在识别图片文字…
        </div>
      )}

      {ocr.kind === "result" && ocr.report.status === "ok" && (
        <>
          <textarea
            className="clip-ocr-text"
            readOnly
            spellCheck={false}
            aria-label="识别出的文字"
            value={ocr.report.text}
          />
          <div className="clip-ocr-actions">
            <button
              className="btn sm"
              onClick={() => void onCopyOcrText(ocr.report.text)}
            >
              <Copy size={11} /> 复制文字
            </button>
            {onSearchHistory && ocrSearchKeyword(ocr.report.text) !== "" && (
              <button
                className="btn sm"
                onClick={() => onSearchOcrText(ocr.report.text)}
                data-tip="只把开头的关键词填入搜索框，不会搜索整篇长文"
              >
                <Search size={11} /> 用文字搜索历史
              </button>
            )}
            {ocr.report.suggestedTitle && (
              <button
                className="btn sm"
                onClick={() => void onUseOcrTitle(ocr.report.suggestedTitle!)}
                data-tip="仅在你点击时写入标题；不会自动覆盖现有标题"
              >
                <Pencil size={11} /> 设为标题
              </button>
            )}
            <span className="clip-ocr-meta">
              {ocr.report.chars} 字 · {ocr.report.lines} 行
              {ocr.report.cached
                ? " · 缓存结果"
                : ` · ${ocr.report.durationMs} ms`}
            </span>
          </div>
        </>
      )}

      {ocr.kind === "result" && ocr.report.status === "empty" && (
        <div className="clip-ocr-status" role="status">
          未识别到文字
        </div>
      )}

      {ocr.kind === "notice" && (
        <>
          <div
            className={`clip-ocr-status is-${ocr.tone}`}
            role={ocr.tone === "error" ? "alert" : "status"}
          >
            {ocr.message}
          </div>
          {ocr.tone === "unavailable" && (
            <div className="clip-hint">
              需要系统已安装中文 / 英文 OCR 语言包。本应用不会自动下载模型，也不会改用云端识别。
            </div>
          )}
        </>
      )}
    </section>
  );
}
