/** 线索详情栏头与来自连续性证据的一次性定位；普通选择不抢焦点。 */
import { useLayoutEffect, useRef } from "react";
import type { CreativeModuleProps, CreativeNavigationTarget } from "../types";
import type { NovelStoryThread, NovelStoryThreadLink } from "./arcsThreads";
import type { NovelChapterSummary } from "./types";
import type { NovelScenePlan } from "./timelineScene";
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
  navigateTo?: CreativeModuleProps["navigateTo"];
  chapters?: NovelChapterSummary[];
  scenes?: NovelScenePlan[];
  navigationBlocked?: boolean;
};

export function StoryThreadDetailHeader({ projectId, creating, selected, links, activeLocation, returnToFinding, saving, navigateTo, chapters, scenes, navigationBlocked }: Props) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const linkRef = useRef<HTMLHeadingElement>(null);
  const revealed = useRef<string | null>(null);
  const linkId = activeLocation?.target.threadLinkId;
  const link = linkId ? links.find((row) => row.id === linkId && row.projectId === projectId && row.threadId === selected?.id) : null;
  const fromChapterId = activeLocation && "fromChapterId" in activeLocation.target ? activeLocation.target.fromChapterId : undefined;
  const fromChapter = fromChapterId ? chapters?.find((row) => row.id === fromChapterId && row.projectId === projectId) : null;
  const linkedChapterId = link?.targetType === "chapter" ? link.targetId : link?.targetType === "scene"
    ? scenes?.find((row) => row.id === link.targetId && row.projectId === projectId)?.chapterId : null;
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
        {fromChapterId && <button type="button" className="novel-btn" disabled={navigationBlocked || !fromChapter || !navigateTo}
          onClick={() => { if (selected && fromChapter && !navigationBlocked) navigateTo?.({ moduleId: "manuscript", chapterId: fromChapter.id, returnTo: { moduleId: "threads", threadId: selected.id } }); }}>
          回原章续写
        </button>}
      </header>
      {fromChapterId && !navigationBlocked && !fromChapter && <p className="novel-meta">原章节已不存在，无法回原章续写；线索记录仍保留。</p>}
      {fromChapterId && !navigateTo && <p className="novel-meta">当前入口暂不支持回原章续写。</p>}
      {fromChapter && linkedChapterId && linkedChapterId !== fromChapter.id && !navigationBlocked && <p className="novel-meta">
        此关联当前不在原章；“回原章续写”仍返回打开伏笔时的原章，“打开正文”使用当前已保存位置。
      </p>}
      {linkId && (link ? (
        <section className="novel-form-section" aria-label="定位的线索关联" data-thread-link-id={link.id}>
          <header className="novel-form-section-head">
            <h3 ref={linkRef} tabIndex={-1}>
              {THREAD_LINK_ROLE_LABELS[link.role]} · {THREAD_TARGET_TYPE_LABELS[link.targetType]}：
              <span title={link.targetId}>{link.targetName || (link.invalid ? "原目标已失效" : "名称暂不可用")}</span>
            </h3>
            <p className="novel-meta">{fromChapterId ? "已定位正文引用的已保存关联" : "已定位连续性发现引用的已保存关联"}；可在下方“位置与证据”中核对。</p>
          </header>
          <div className="novel-form-section-body">
            {link.invalid && <p className="novel-meta">关联目标已失效，原关联记录仍保留。</p>}
            {link.note && <p className="novel-meta">关联备注：{link.note}</p>}
          </div>
        </section>
      ) : <p className="novel-meta">{fromChapterId ? "定位的关联记录已不存在；原章和线索内容仍可分别核对。" : "定位的关联记录已不存在；可返回连续性发现核对原证据。"}</p>)}
    </>
  );
}
