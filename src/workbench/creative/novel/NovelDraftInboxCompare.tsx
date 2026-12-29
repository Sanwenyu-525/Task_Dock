import { useMemo } from "react";
import type { NovelDraftInboxDetail } from "../../../lib/bridge";
import { diffDraftLines } from "./novelDraftInboxDiff";
import "./novelDraftInbox.css";

interface Props {
  detail: NovelDraftInboxDetail;
}

/** 电脑端原稿与手机草稿并排逐行对照；只展示，不改动任何正文。 */
export function NovelDraftInboxCompare({ detail }: Props) {
  const diff = useMemo(
    () => diffDraftLines(detail.originalContent, detail.content),
    [detail.originalContent, detail.content],
  );
  const source = detail.originalSource ?? (detail.status === "pending" && detail.originalExists ? "current" : "unavailable");
  const available = source !== "unavailable";
  const originalLabel = source === "pre_apply_snapshot" ? "套用前电脑原稿"
    : source === "retired" ? "已退役章节原稿"
    : source === "archived" ? "归档章节原稿" : "电脑原稿";
  const totalChanges = diff.stats.changed + diff.stats.added + diff.stats.removed;

  return (
    <section className="novel-inbox-compare" aria-label="原稿与手机草稿对照">
      <div className="novel-inbox-compare-summary">
        <span role="status" className="novel-inbox-compare-count">
          {!available ? "原稿未留存，无法比较" : totalChanges > 0 ? `正文 ${totalChanges} 处行改动` : "正文没有改动"}
        </span>
        {available && <span className="novel-inbox-legend" aria-hidden="true">
          <span className="novel-inbox-legend-item is-removed"><i>−</i>原稿删除 / 修改前</span>
          <span className="novel-inbox-legend-item is-added"><i>+</i>手机新增 / 修改后</span>
        </span>}
      </div>
      <div
        className="novel-inbox-compare-scroll"
        role="region"
        aria-label="电脑原稿与手机草稿并排对照"
        tabIndex={0}
      >
        <div className="novel-inbox-compare-head">
          <div className="novel-inbox-compare-col-title">
            <strong>{originalLabel}</strong>
            <span>{available ? `${detail.originalWordCount} 字` : "未留存"}</span>
          </div>
          <div className="novel-inbox-compare-col-title is-draft">
            <strong>手机草稿</strong>
            <span>{detail.wordCount} 字</span>
          </div>
        </div>
        {!available ? (
          <div className="novel-inbox-compare-rows">
            <div className="novel-inbox-compare-row">
              <div className="novel-inbox-diff-line is-empty">原稿不可用</div>
              <div className="novel-inbox-diff-line">{detail.content || "（无正文）"}</div>
            </div>
          </div>
        ) : diff.rows.length === 0 ? (
          <p className="novel-inbox-compare-empty" role="status">两边都还没有正文。</p>
        ) : (
          <div className="novel-inbox-compare-rows">
            {diff.rows.map((row, index) => (
              <div className="novel-inbox-compare-row" key={`${index}:${row.left?.text ?? ""}:${row.right?.text ?? ""}`}>
                <div className={`novel-inbox-diff-line is-${row.left?.kind ?? "empty"}`}>
                  {row.left ? (row.left.text || "\u00a0") : <span aria-hidden="true">—</span>}
                </div>
                <div className={`novel-inbox-diff-line is-${row.right?.kind ?? "empty"}`}>
                  {row.right ? (row.right.text || "\u00a0") : <span aria-hidden="true">—</span>}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}