//! 从 ClipboardItemDetail 拆出的富文本（HTML）专属分区：阅读/源码视图切换、
//! 复制纯文本与复制富文本。复制富文本走单项复制链路，动作由主组件 onCopyRichText 分发；
//! 本分区不直接调用后端复制命令。

import { Code2, Copy, Eye } from "lucide-react";
import type { ClipboardItem } from "../../lib/bridge";
import { copyText } from "../../lib/clipboard";
import { useUiStore } from "../../store/useUiStore";
import HtmlReader from "./HtmlReader";

interface HtmlBlockProps {
  item: ClipboardItem;
  htmlView: "read" | "source";
  onHtmlViewChange: (view: "read" | "source") => void;
  busy: boolean;
  onCopyRichText: () => void;
}

export default function HtmlBlock({
  item,
  htmlView,
  onHtmlViewChange,
  busy,
  onCopyRichText,
}: HtmlBlockProps) {
  const showToast = useUiStore((s) => s.showToast);

  return (
    <div className="clip-html-block">
      <div className="clip-block-head">
        <div className="clip-view-tabs" role="tablist" aria-label="富文本视图">
          <button
            className={`clip-view-tab ${htmlView === "read" ? "active" : ""}`}
            role="tab"
            aria-selected={htmlView === "read"}
            onClick={() => onHtmlViewChange("read")}
          >
            <Eye size={11} /> 阅读视图
          </button>
          <button
            className={`clip-view-tab ${htmlView === "source" ? "active" : ""}`}
            role="tab"
            aria-selected={htmlView === "source"}
            onClick={() => onHtmlViewChange("source")}
          >
            <Code2 size={11} /> 源码
          </button>
        </div>
        <div className="clip-block-head-actions">
          <button
            className="btn sm"
            onClick={async () => {
              const ok = await copyText(item.text || item.html);
              showToast(ok ? "纯文本已复制" : "复制失败", { kind: ok ? "success" : "error" });
            }}
          >
            <Copy size={11} /> 复制纯文本
          </button>
          <button className="btn sm" onClick={onCopyRichText} disabled={busy}>
            <Copy size={11} /> 复制富文本
          </button>
        </div>
      </div>
      {htmlView === "read" ? (
        <HtmlReader html={item.html} />
      ) : (
        <pre className="clip-html" tabIndex={0}>{item.html}</pre>
      )}
      <div className="clip-hint">
        阅读视图为安全白名单渲染：脚本、外链图片与表单不会加载；复制时保留原始 HTML 格式。
      </div>
    </div>
  );
}
