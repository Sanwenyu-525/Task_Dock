//! 从 ClipboardItemDetail 拆出的纯文本专属分区：普通文本/代码阅读切换与复制代码。
//! 视图判定结果由主组件传入，本分区只按状态渲染；不发起后端 IPC。

import { Code2, Copy, FileText } from "lucide-react";
import type { ClipboardItem } from "../../lib/bridge";
import { copyText } from "../../lib/clipboard";
import { useUiStore } from "../../store/useUiStore";

interface TextBlockProps {
  item: ClipboardItem;
  isCode: boolean;
  onCodeViewChange: (view: boolean) => void;
}

export default function TextBlock({ item, isCode, onCodeViewChange }: TextBlockProps) {
  const showToast = useUiStore((s) => s.showToast);

  return (
    <div className="clip-text-block">
      {item.kind === "text" && (
        <div className="clip-block-head">
          <div className="clip-view-tabs" role="tablist" aria-label="文本视图">
            <button
              className={`clip-view-tab ${!isCode ? "active" : ""}`}
              role="tab"
              aria-selected={!isCode}
              onClick={() => onCodeViewChange(false)}
            >
              <FileText size={11} /> 普通文本
            </button>
            <button
              className={`clip-view-tab ${isCode ? "active" : ""}`}
              role="tab"
              aria-selected={isCode}
              onClick={() => onCodeViewChange(true)}
            >
              <Code2 size={11} /> 代码阅读
            </button>
          </div>
          {isCode && (
            <div className="clip-block-head-actions">
              <button
                className="btn sm"
                onClick={async () => {
                  const ok = await copyText(item.text);
                  showToast(ok ? "代码已复制" : "复制失败", { kind: ok ? "success" : "error" });
                }}
              >
                <Copy size={11} /> 复制代码
              </button>
            </div>
          )}
        </div>
      )}
      <pre className={`clip-full-text ${isCode ? "as-code" : ""}`} tabIndex={0}>
        {item.text}
      </pre>
    </div>
  );
}
