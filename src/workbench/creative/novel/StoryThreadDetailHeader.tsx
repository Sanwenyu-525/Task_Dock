/** 线索详情栏头与来自连续性证据的一次性定位；普通选择不抢焦点。 */
import { useLayoutEffect, useRef } from "react";
import type { CreativeNavigationTarget } from "../types";
import type { NovelStoryThread, NovelStoryThreadLink } from "./arcsThreads";
import { THREAD_KIND_LABELS, THREAD_LINK_ROLE_LABELS, THREAD_STATUS_LABELS, THREAD_TARGET_TYPE_LABELS } from "./arcsThreads";

type ThreadTarget = Extract<CreativeNavigationTarget, { moduleId: "threads" }>;
type Props = {
  projectId: string;
  creating: boolean;
  selected: NovelStoryThread | null;
  links: NovelStoryThreadLink[];
  activeLocation: { requestId: string; target: ThreadTarget } | null;
  returnToFinding?: () => void;
  saving: boolean;
};

export function StoryThreadDetailHeader({ projectId, creating, selected, links, activeLocation, returnToFinding, saving }: Props) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const linkRef = useRef<HTMLHeadingElement>(null);
  const revealed = useRef<string | null>(null);
  const linkId = activeLocation?.target.threadLinkId;
  const link = linkId ? links.find((row) => row.id === linkId && row.projectId === projectId && row.threadId === selected?.id) : null;
  useLayoutEffect(() => {
    if (!activeLocation || revealed.current === activeLocation.requestId || creating) return;
    const target = linkId ? linkRef.current : titleRef.current;
    if (!target) return;
    const boundary = target.closest(".wb-content") ?? target.closest(".novel-thread-root");
    for (let scroller = target.parentElement; scroller && scroller !== boundary; scroller = scroller.parentElement) {
      if (!/^(auto|scroll|overlay)$/.test(getComputedStyle(scroller).overflowY) || scroller.scrollHeight <= scroller.clientHeight) continue;
      scroller.scrollTop += target.getBoundingClientRect().top - scroller.getBoundingClientRect().top - scroller.clientTop;
    }
    target.focus({ preventScroll: true });
    revealed.current = activeLocation.requestId;
  }, [activeLocation, creating, linkId, link]);

  return (
    <>
      <header className="novel-detail-head">
        <div>
          <p className="novel-meta">{creating ? "新建伏笔/线索" : "条目详情"}</p>
          <h2 ref={titleRef} tabIndex={-1}>{creating ? "未命名条目" : selected?.title ?? "选择条目"}</h2>
          {selected && <p className="novel-meta">
            {THREAD_KIND_LABELS[selected.threadKind]} · {THREAD_STATUS_LABELS[selected.status]} · {selected.importance} 级
          </p>}
        </div>
        {returnToFinding && <button type="button" className="novel-btn" disabled={saving} onClick={returnToFinding}>返回连续性发现</button>}
      </header>
      {linkId && (link ? (
        <section className="novel-form-section" aria-label="定位的线索关联" data-thread-link-id={link.id}>
          <header className="novel-form-section-head">
            <h3 ref={linkRef} tabIndex={-1}>
              {THREAD_LINK_ROLE_LABELS[link.role]} · {THREAD_TARGET_TYPE_LABELS[link.targetType]}：
              <span title={link.targetId}>{link.targetName || (link.invalid ? "原目标已失效" : "名称暂不可用")}</span>
            </h3>
            <p className="novel-meta">已定位连续性发现引用的已保存关联；可在下方“位置与证据”中核对。</p>
          </header>
          <div className="novel-form-section-body">
            {link.invalid && <p className="novel-meta">关联目标已失效，原关联记录仍保留。</p>}
            {link.note && <p className="novel-meta">关联备注：{link.note}</p>}
          </div>
        </section>
      ) : <p className="novel-meta">定位的关联记录已不存在；可返回连续性发现核对原证据。</p>)}
    </>
  );
}
