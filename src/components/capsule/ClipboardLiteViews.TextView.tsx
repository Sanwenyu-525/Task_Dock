//! 从 ClipboardLiteViews 拆出：文本查看视图。
//! 按需读完整正文，超过上限只渲染前 N 字并给出全文入口；读取失败可重试。

import { useCallback, useEffect, useRef, useState } from "react";
import { FileText } from "lucide-react";
import Spinner from "../ui/Spinner";
import { clipboardItem, type ClipboardItem } from "../../lib/bridge";
import { kindLabel } from "../../lib/clipboardUi";
import { normalizeError } from "../../lib/errors";
import { useFocusRestore, useOverlayLayer } from "../ui/overlay";
import { EmptyState } from "./PanelKit";
import { liteTitle, shortTitle, TEXT_RENDER_LIMIT } from "./ClipboardLiteViews.helpers";
import ClipboardLiteShell, { type LiteViewProps } from "./ClipboardLiteViews.Shell";

/** 文本查看：按需读完整正文，超过上限只渲染前 N 字并给出全文入口。 */
export function ClipboardLiteTextView({
  item,
  onBack,
  onOpenFull,
  onCopyItem,
}: LiteViewProps & {
  item: ClipboardItem;
  onCopyItem: (id: string, what: string) => Promise<boolean>;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  useFocusRestore(true);
  useOverlayLayer("sublayer", true, onBack, rootRef);
  const [detail, setDetail] = useState<ClipboardItem | null>(null);
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [err, setErr] = useState("");
  const seq = useRef(0);

  const load = useCallback(() => {
    const n = ++seq.current;
    setPhase("loading");
    setErr("");
    clipboardItem(item.id).then(
      (d) => {
        if (n !== seq.current) return;
        setDetail(d);
        setPhase("ready");
      },
      (e) => {
        if (n !== seq.current) return;
        setErr(normalizeError(e).message);
        setPhase("error");
      },
    );
  }, [item.id]);

  useEffect(() => {
    load();
    return () => {
      seq.current += 1; // 卸载/换条目后旧响应作废
    };
  }, [load]);

  const full = detail?.text ?? "";
  const text = full.trim() || detail?.preview || "";
  const truncated = text.length > TEXT_RENDER_LIMIT;
  const shown = truncated ? text.slice(0, TEXT_RENDER_LIMIT) : text;
  const kind = detail?.kind ?? item.kind;
  const sub =
    phase === "ready"
      ? `${kindLabel(kind)} · ${text.length} 字`
      : `${kindLabel(kind)} · 读取中`;
  return (
    <ClipboardLiteShell
      title={shortTitle(liteTitle(item))}
      sub={sub}
      rootRef={rootRef}
      onBack={onBack}
      onOpenFull={onOpenFull}
      footer={
        <>
          <span className="cap-foot-note">
            {truncated ? `内容较长，仅显示前 ${TEXT_RENDER_LIMIT} 字` : `${text.length} 字`}
          </span>
          <div className="cap-clip-foot-actions">
            <button
              type="button"
              className="cap-mini"
              onClick={() => void onCopyItem(item.id, "文本")}
            >
              复制文本
            </button>
            <button type="button" className="cap-link" onClick={onOpenFull}>
              完整剪贴板
            </button>
          </div>
        </>
      }
    >
      {phase === "loading" ? (
        <div className="cap-clip-state" role="status">
          <Spinner size={16} aria-hidden="true" />
          <span>正在读取完整内容…</span>
        </div>
      ) : phase === "error" ? (
        <div className="cap-clip-state is-error" role="alert">
          <span>读取完整内容失败：{err}</span>
          <button type="button" className="cap-link" onClick={load}>
            重试
          </button>
        </div>
      ) : (
        <div className="cap-clip-scroll">
          {truncated ? (
            <p className="cap-clip-notice">
              内容较长，仅显示前 {TEXT_RENDER_LIMIT} 字；完整内容请在剪贴板页查看。
            </p>
          ) : null}
          {shown ? (
            <pre className="cap-clip-text">{shown}</pre>
          ) : (
            <EmptyState
              icon={<FileText size={20} strokeWidth={1.6} aria-hidden="true" />}
              text="没有可显示的文本内容"
            />
          )}
        </div>
      )}
    </ClipboardLiteShell>
  );
}
