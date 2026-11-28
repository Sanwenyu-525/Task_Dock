//! 从 ClipboardItemDetail 拆出的 URL 专属分区：域名展示、系统浏览器打开、复制链接。
//! 打开命令由主组件 onOpenUrl 分发；复制链接为本地剪贴板写入，不触发后端 IPC。

import { Copy, ExternalLink } from "lucide-react";
import type { ClipboardItem } from "../../lib/bridge";
import { copyText } from "../../lib/clipboard";
import { useUiStore } from "../../store/useUiStore";

interface UrlBlockProps {
  item: ClipboardItem;
  domain: string;
  onOpenUrl: () => void;
}

export default function UrlBlock({ item, domain, onOpenUrl }: UrlBlockProps) {
  const showToast = useUiStore((s) => s.showToast);

  return (
    <div className="clip-url-block">
      <div className="clip-url-line">
        <span className="clip-url-domain" title={domain || undefined}>
          {domain || "（域名不可用）"}
        </span>
        {domain && (
          <button
            className="btn sm primary"
            onClick={onOpenUrl}
            data-tip="使用系统默认浏览器打开"
          >
            <ExternalLink size={11} /> 打开链接
          </button>
        )}
      </div>
      <div className="clip-url-full" title={item.text}>{item.text}</div>
      <div className="clip-url-actions">
        <button
          className="btn sm"
          onClick={async () => {
            const ok = await copyText(item.text);
            showToast(ok ? "链接已复制" : "复制失败", { kind: ok ? "success" : "error" });
          }}
        >
          <Copy size={11} /> 复制链接
        </button>
      </div>
      {!domain && <div className="clip-hint">这不是有效的 http/https 链接，打开已被禁止。</div>}
    </div>
  );
}
