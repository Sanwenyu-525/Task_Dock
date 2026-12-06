//! 从 ClipboardLiteViews 拆出：截图组轻量预览视图。
//! 有界读取（limit 9 / imagesOnly），点缩略图再进原图预览；后台分页逐页追加，不一次性拉整组。

import { useCallback, useEffect, useRef, useState } from "react";
import { FileText, Loader2 } from "lucide-react";
import type { ClipboardGroup, ClipboardGroupPage, ClipboardItem } from "../../lib/bridge";
import { groupFamily } from "../../lib/clipboardUi";
import { normalizeError } from "../../lib/errors";
import { ClipboardThumb } from "../clipboard/Media";
import { useFocusRestore, useOverlayLayer } from "../ui/overlay";
import { EmptyState } from "./PanelKit";
import { loadGroupPage } from "./ClipboardLiteViews.groupPage";
import {
  GROUP_THUMB_LIMIT,
  LiteImageSequence,
  mergeThumbs,
  shortTitle,
} from "./ClipboardLiteViews.helpers";
import ClipboardLiteShell, { type LiteViewProps } from "./ClipboardLiteViews.Shell";

/** 截图组轻量预览：有界读取（limit 9 / imagesOnly），点缩略图再进原图预览。 */
export function ClipboardLiteGroupView({
  group,
  onBack,
  onOpenFull,
  onCopyGroup,
  onPasteGroup,
  onOpenImage,
}: LiteViewProps & {
  group: ClipboardGroup;
  onCopyGroup: (group: ClipboardGroup) => Promise<boolean>;
  onPasteGroup: (group: ClipboardGroup) => void;
  onOpenImage: (item: ClipboardItem, index: number, sequence: LiteImageSequence) => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const imageGroup = groupFamily(group) === "image";
  useFocusRestore(true);
  useOverlayLayer("sublayer", true, onBack, rootRef);
  const [page, setPage] = useState<ClipboardGroupPage | null>(null);
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [err, setErr] = useState("");
  const seq = useRef(0);
  /** 分页追加的缩略图：首屏之外的条目按用户操作逐页读取，不一次性拉取整组。 */
  const [extra, setExtra] = useState<ClipboardItem[]>([]);
  const [morePhase, setMorePhase] = useState<"idle" | "loading" | "error">("idle");
  const [moreErr, setMoreErr] = useState("");
  const moreSeq = useRef(0);

  const load = useCallback(() => {
    const n = ++seq.current;
    // 首屏重读时旧的后台分页结果一并作废，避免把上一份序列拼进来。
    moreSeq.current += 1;
    setExtra([]);
    setMorePhase("idle");
    setMoreErr("");
    setPhase("loading");
    setErr("");
    loadGroupPage(group, GROUP_THUMB_LIMIT, 0, true).then(
      (d) => {
        if (n !== seq.current) return;
        setPage(d);
        setPhase("ready");
      },
      (e) => {
        if (n !== seq.current) return;
        setErr(normalizeError(e).message);
        setPhase("error");
      },
    );
  }, [group]);

  useEffect(() => {
    load();
    return () => {
      seq.current += 1;
      moreSeq.current += 1;
    };
  }, [load]);

  const thumbs = page ? mergeThumbs(page.items, extra) : [];
  const remaining = page ? Math.max(0, page.imageCount - thumbs.length) : 0;

  /** 查看剩余图片：复用同一有界分页接口，每次只多读一页缩略图。 */
  const loadMore = useCallback(() => {
    if (!page || morePhase === "loading") return;
    if (thumbs.length >= page.imageCount) return;
    const n = ++moreSeq.current;
    setMorePhase("loading");
    setMoreErr("");
    loadGroupPage(group, GROUP_THUMB_LIMIT, thumbs.length, true).then(
      (d) => {
        if (n !== moreSeq.current) return;
        // 组内容在分页期间变化：offset 已不可信，放弃拼接并从第一页重读。
        if (d.revision !== page.revision) {
          setMorePhase("idle");
          load();
          return;
        }
        setExtra((prev) => {
          const merged = mergeThumbs(page.items, [...prev, ...d.items]);
          const fresh = merged.slice(page.items.length);
          return fresh.length === prev.length ? prev : fresh;
        });
        setMorePhase("idle");
      },
      (e) => {
        if (n !== moreSeq.current) return;
        setMoreErr(normalizeError(e).message);
        setMorePhase("error");
      },
    );
  }, [page, morePhase, thumbs.length, group, load]);
  // 总数/图片数一律来自有界查询响应，不用到手条目数冒充组内总数。
  const sub =
    phase === "ready" && page
      ? `${page.imageCount} 张${page.totalCount > page.imageCount ? ` · 共 ${page.totalCount} 项` : ""}`
      : phase === "error"
        ? "读取失败"
        : "读取中";
  const footNote =
    phase === "ready" && page
      ? page.imageCount > thumbs.length
        ? `共 ${page.imageCount} 张，仅显示前 ${thumbs.length} 张`
        : `共 ${page.imageCount} 张，已全部显示`
      : sub;
  return (
    <ClipboardLiteShell
      title={shortTitle(group.name || "截图组")}
      sub={sub}
      rootRef={rootRef}
      onBack={onBack}
      onOpenFull={onOpenFull}
      footer={
        <>
          <span className="cap-foot-note">{footNote}</span>
          <div className="cap-clip-foot-actions">
            <button
              type="button"
              className="cap-mini"
              aria-label={`逐项粘贴截图组「${group.name || "截图组"}」`}
              onClick={() => onPasteGroup(group)}
            >
              逐项粘贴
            </button>
            <button
              type="button"
              className="cap-mini"
              data-tip={imageGroup ? "以图片文件复制整组，可在支持附件粘贴的应用中使用" : "复制整组（富文本）"}
              onClick={() => void onCopyGroup(group)}
            >
              {imageGroup ? "复制整组图片" : "复制整组"}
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
          <Loader2 size={16} className="spin" aria-hidden="true" />
          <span>正在读取截图组…</span>
        </div>
      ) : phase === "error" ? (
        <div className="cap-clip-state is-error" role="alert">
          <span>读取截图组失败：{err}</span>
          <button type="button" className="cap-link" onClick={load}>
            重试
          </button>
        </div>
      ) : thumbs.length === 0 ? (
        <EmptyState
          icon={<FileText size={20} strokeWidth={1.6} aria-hidden="true" />}
          text="该截图组没有可预览的图片"
        />
      ) : (
        <div className="cap-clip-scroll">
          <div className="cap-clip-grid">
            {thumbs.map((img, i) => (
              <button
                key={img.id}
                type="button"
                className="cap-clip-tile"
                aria-label={`查看截图组第 ${i + 1} 张图片`}
                onClick={() =>
                  onOpenImage(img, i, {
                    group,
                    items: thumbs,
                    index: i,
                    total: page?.imageCount ?? thumbs.length,
                    revision: page?.revision ?? "",
                    // 预览翻页时把新页同步给下层组视图；返回后仍能看到已加载缩略图。
                    onAppend: (more) => {
                      setExtra((prev) => {
                        const base = page?.items ?? [];
                        const merged = mergeThumbs(base, [...prev, ...more]);
                        return merged.slice(base.length);
                      });
                    },
                    // revision 变化后下层组视图也切换到新前缀，避免返回后继续使用
                    // 旧 revision 的 page.items 去拼接（会混合两个版本）。
                    onReplace: (next, nextTotal, nextRevision) => {
                      setPage((prevPage) =>
                        prevPage
                          ? {
                              ...prevPage,
                              items: next,
                              imageCount: nextTotal,
                              limit: next.length,
                              revision: nextRevision,
                            }
                          : prevPage,
                      );
                      setExtra([]);
                      setMorePhase("idle");
                      setMoreErr("");
                    },
                  })
                }
              >
                <ClipboardThumb itemId={img.id} hasThumb={img.has_thumb} size={86} />
              </button>
            ))}
            {remaining > 0 && (
              <button
                type="button"
                className="cap-clip-tile is-more"
                aria-label={`加载更多截图，还有 ${remaining} 张`}
                disabled={morePhase === "loading"}
                onClick={loadMore}
              >
                {morePhase === "loading" ? (
                  <Loader2 size={14} className="spin" aria-hidden="true" />
                ) : (
                  <span>
                    还有
                    <br />
                    {remaining} 张
                  </span>
                )}
              </button>
            )}
          </div>
          {morePhase === "error" ? (
            <div className="cap-clip-state is-error" role="alert">
              <span>加载更多失败：{moreErr}</span>
              <button type="button" className="cap-link" onClick={loadMore}>
                重试
              </button>
            </div>
          ) : null}
        </div>
      )}
    </ClipboardLiteShell>
  );
}
