import type { RefObject } from "react";

export function LocatedEntityNotice({ noun, name, navigation, openChapter }: {
  noun: string; name: string;
  navigation: { activeLocation: unknown; blocked: boolean; focusRef: RefObject<HTMLDivElement | null>;
    fromChapterId?: string; returnToChapter?: () => void; returnToFinding?: () => void; returnToEvent?: () => void };
  openChapter?: (chapterId: string) => void;
}) {
  if (!navigation.activeLocation) return null;
  const { fromChapterId, returnToChapter, returnToFinding, returnToEvent } = navigation;
  const backToChapter = returnToChapter ?? (fromChapterId && openChapter ? () => openChapter(fromChapterId) : undefined);
  return <div className="novel-form-actions" ref={navigation.focusRef} tabIndex={-1} role="group"
    aria-label={returnToFinding ? "连续性世界观证据" : "关联档案定位"}>
    <span role="status">已定位{noun}「{name}」</span>
    {backToChapter && <button type="button" className="novel-btn-ghost" disabled={navigation.blocked}
      onClick={backToChapter}>返回来源章节</button>}
    {returnToFinding && <button type="button" className="novel-btn-ghost" disabled={navigation.blocked}
      onClick={returnToFinding}>返回连续性发现</button>}
    {returnToEvent && <button type="button" className="novel-btn-ghost" disabled={navigation.blocked}
      onClick={returnToEvent}>返回来源事件</button>}
  </div>;
}
