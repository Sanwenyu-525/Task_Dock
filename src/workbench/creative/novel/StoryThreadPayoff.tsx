import { Fragment, useEffect, useRef, useState } from "react";
import { StatusBadge, type StatusTone } from "../../../components/ui";
import type { CreativeModuleProps } from "../types";
import type { NovelStoryThread, NovelStoryThreadLink, ThreadStatus } from "./arcsThreads";
import { THREAD_LINK_ROLE_LABELS, THREAD_STATUS_LABELS, THREAD_TARGET_TYPE_LABELS } from "./arcsThreads";
import { errorText } from "./shared";
import { readThreadLocations } from "./threadLocationsIpc";
import type { ThreadDataState } from "./useThreadData";

const STATUS_TONES: Record<ThreadStatus, StatusTone> = {
  planned: "neutral", planted: "info", active: "info",
  partially_resolved: "warning", resolved: "success", abandoned: "neutral",
};
const LOCATIONS = [
  { role: "setup", label: "埋设位置" },
  { role: "expected_payoff", label: "预期回收" },
  { role: "actual_payoff", label: "实际回收" },
] as const;

/** 只按当前已保存的场景父章解析位置；失效或读取失败时不使用旧候选猜测。 */
function savedChapter(link: NovelStoryThreadLink, data: ThreadDataState) {
  if (link.invalid) return { reason: "目标已失效，无法打开正文。" };
  if (data.loading || data.refsLoading) return { reason: "位置正在更新，请稍后打开正文。" };
  if (data.loadError) return { reason: "线索读取失败，请重新读取后打开正文。" };
  if (data.refErrors.chapters) return { reason: "章节读取失败，请重新读取后打开正文。" };
  let chapterId: string;
  if (link.targetType === "chapter") chapterId = link.targetId;
  else if (link.targetType === "scene") {
    if (data.refErrors.scenes) return { reason: "场景读取失败，请重新读取后打开正文。" };
    const scene = data.scenes.find((row) => row.id === link.targetId && row.projectId === link.projectId);
    if (!scene) return { reason: "场景已不存在，无法打开正文。" };
    chapterId = scene.chapterId;
  } else return { reason: "此关联没有可打开的正文章节。" };
  const chapter = data.chapters.find((row) => row.id === chapterId && row.projectId === link.projectId);
  return chapter ? { chapter } : { reason: "正文章节已不存在，无法打开正文。" };
}

/** 已保存的埋设 → 预期 → 实际链路，不读取编辑中的关联草稿。 */
export function StoryThreadPayoff({ thread, data, navigateTo, onNotice, navigationBlocked }: {
  thread: NovelStoryThread;
  data: ThreadDataState;
  navigateTo: CreativeModuleProps["navigateTo"];
  onNotice: CreativeModuleProps["onNotice"];
  navigationBlocked: boolean;
}) {
  const [openingLinkId, setOpeningLinkId] = useState<string | null>(null);
  const openingRef = useRef(false);
  const mounted = useRef(true);
  const current = useRef({ data, navigateTo, onNotice, navigationBlocked });
  current.current = { data, navigateTo, onNotice, navigationBlocked };
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const links = data.links.filter((link) => link.threadId === thread.id && link.projectId === thread.projectId);
  const invalidCount = links.filter((link) => link.invalid).length;
  const otherLocations = links.filter((link) => (link.role === "related" || link.role === "evidence") && (link.targetType === "chapter" || link.targetType === "scene"));

  async function openLocation(link: NovelStoryThreadLink, chapterId: string) {
    if (openingRef.current || navigationBlocked || !navigateTo) return;
    openingRef.current = true;
    setOpeningLinkId(link.id);
    try {
      const result = await readThreadLocations(thread.projectId, { linkId: link.id });
      if (!mounted.current) return;
      if (!Array.isArray(result?.locations)) throw new Error("正文位置读取结果不完整，请重新读取后重试。");
      const latest = current.current;
      const savedLink = latest.data.links.find((row) => row.id === link.id && row.threadId === thread.id && row.projectId === thread.projectId);
      const location = result.locations.find((row) => row.linkId === link.id && row.threadId === thread.id);
      const currentChapter = savedLink && savedChapter(savedLink, latest.data).chapter;
      if (latest.navigationBlocked || !latest.navigateTo) return;
      if (!location || !savedLink || !currentChapter || location.role !== link.role ||
          location.targetType !== link.targetType || location.targetId !== link.targetId ||
          savedLink.role !== link.role || savedLink.targetType !== link.targetType || savedLink.targetId !== link.targetId ||
          location.chapterId !== chapterId || currentChapter.id !== chapterId) {
        latest.onNotice("info", "已保存关联已变化或失效，正在重新读取；请核对位置后再打开正文。");
        await latest.data.reload();
        return;
      }
      latest.navigateTo({ moduleId: "manuscript", chapterId, returnTo: { moduleId: "threads", threadId: thread.id } });
    } catch (error) {
      if (mounted.current) current.current.onNotice("error", `核对线索正文位置失败：${errorText(error)}`);
    } finally {
      openingRef.current = false;
      if (mounted.current) setOpeningLinkId(null);
    }
  }

  function locationRow(link: NovelStoryThreadLink, label: string) {
    const targetName = link.targetName || link.targetId.slice(0, 8);
    const { chapter, reason } = savedChapter(link, data);
    const unavailable = navigationBlocked ? "请先完成当前操作或重新读取条目。" : reason || (!navigateTo ? "当前入口暂不支持打开正文。" : null);
    const opening = openingLinkId === link.id;
    return (
      <div key={link.id} className="novel-thread-saved-location" data-thread-link-id={link.id}>
        <span>{link.role === "related" || link.role === "evidence" ? `${label} · ` : ""}{THREAD_TARGET_TYPE_LABELS[link.targetType]} · {targetName}{link.invalid ? "（目标已失效）" : ""}</span>
        {link.targetType === "scene" && chapter && <span className="novel-meta">所属章节：{chapter.title}</span>}
        <button type="button" className="novel-btn-ghost" disabled={Boolean(unavailable) || Boolean(openingLinkId)}
          aria-label={`${opening ? "核对中…" : "打开正文"}：${label} · ${targetName}`}
          onClick={() => { if (!unavailable && chapter) void openLocation(link, chapter.id); }}>
          {opening ? "核对中…" : "打开正文"}
        </button>
        {unavailable && <span className="novel-meta">{unavailable}</span>}
      </div>
    );
  }
  return (
    <section className="novel-thread-payoff" aria-label="回收状态">
      <div className="novel-thread-payoff-head">
        <StatusBadge tone={STATUS_TONES[thread.status]} size="sm">{THREAD_STATUS_LABELS[thread.status]}</StatusBadge>
        <span className="novel-meta">重要度 {thread.importance} 级</span>
        {invalidCount > 0 && <span className="novel-thread-payoff-invalid" role="status">{invalidCount} 条关联目标已失效</span>}
      </div>
      <p className="novel-meta">以下为已保存的位置；关联草稿保存后才会更新。</p>
      <ol className="novel-thread-chain" aria-label="埋设与回收链路">
        {LOCATIONS.map(({ role, label }, index) => {
          const savedLinks = links.filter((link) => link.role === role);
          const description = role === "expected_payoff" ? thread.expectedPayoff : role === "actual_payoff" ? thread.actualPayoff : "";
          return (
            <Fragment key={role}>
              {index > 0 && <li className="novel-thread-chain-arrow" aria-hidden="true">→</li>}
              <li className="novel-thread-chain-node">
                <span className="novel-thread-chain-label">{label}</span>
                {role !== "setup" && <div className={description ? "" : "is-empty"}>{description || "未填写说明"}</div>}
                {savedLinks.length === 0 && <div className="is-empty">{role === "setup" ? "未关联章节或场景" : "未关联回收位置"}</div>}
                {savedLinks.map((link) => locationRow(link, label))}
              </li>
            </Fragment>
          );
        })}
      </ol>
      {otherLocations.length > 0 && <div className="novel-thread-other-locations">
        <span className="novel-thread-chain-label">其他正文关联</span>
        {otherLocations.map((link) => locationRow(link, THREAD_LINK_ROLE_LABELS[link.role]))}
      </div>}
    </section>
  );
}
