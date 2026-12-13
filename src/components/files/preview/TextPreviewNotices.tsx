//! 文本预览的降级提示条：截断、有损编码、高亮关闭、渲染上限、Markdown 与 JSON 失败原因。
//!
//! 只把「已判定好的状态」翻成文案，判定逻辑仍在解析器与主组件里。

import { useLocale } from "../../../hooks/useLocale";
import { TEXT_RENDER_MAX_LINES } from "./previewKind";
import type { JsonDocument } from "./jsonTree";

interface Props {
  truncated: boolean;
  lossyEncoding: boolean;
  highlightDegraded: boolean;
  renderCapped: boolean;
  showSource: boolean;
  markdownTruncated: boolean;
  jsonDoc: JsonDocument | null;
}

export default function TextPreviewNotices(props: Props) {
  const { truncated, lossyEncoding, highlightDegraded, renderCapped, showSource, markdownTruncated, jsonDoc } = props;
  const { t } = useLocale();

  return (
    <>
      {truncated && <p className="fw-preview-truncated">{t("fw.preview.truncated")}</p>}
      {lossyEncoding && <p className="fw-preview-encoding">{t("fw.preview.encodingWarning")}</p>}
      {highlightDegraded && <p className="fw-preview-encoding">{t("fw.preview.highlightOff")}</p>}
      {renderCapped && showSource && (
        <p className="fw-preview-encoding">
          {t("fw.preview.renderCapped", { limit: TEXT_RENDER_MAX_LINES })}
        </p>
      )}
      {markdownTruncated && <p className="fw-preview-encoding">{t("fw.preview.md.truncated")}</p>}
      {jsonDoc?.error && jsonDoc.error.code !== "empty" && (
        <p className="fw-preview-encoding">
          {jsonDoc.error.code === "too-large"
            ? t("fw.preview.json.tooLarge")
            : jsonDoc.error.position > 0
              ? t("fw.preview.json.invalid", {
                  message: jsonDoc.error.message,
                  position: jsonDoc.error.position,
                })
              : t("fw.preview.json.invalidNoPosition", { message: jsonDoc.error.message })}
        </p>
      )}
      {jsonDoc?.ok && jsonDoc.truncated && (
        <p className="fw-preview-encoding">{t("fw.preview.json.truncated", { nodes: jsonDoc.nodes })}</p>
      )}
    </>
  );
}
