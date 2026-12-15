import { useEffect, useRef, useState } from "react";
import type { CreativeModuleProps } from "../types";
import { errorText } from "./shared";
import { useContinuityObjectNavigation } from "./useContinuityObjectNavigation";

type Identity = { id: string; projectId: string };
type Navigation = Pick<CreativeModuleProps, "projectId" | "navigationRequest" | "onNavigationConsumed" | "navigateTo" | "onNotice">;

/** 图谱、正文引用和连续性发现都按实体 ID 读详情，目标可以不在当前列表页。 */
export function useNovelEntityNavigation<R extends Identity>({
  moduleId, recordId, read, accept, select, reveal, selectedId, blocked, ...props
}: Navigation & {
  moduleId: "characters" | "worldview"; recordId?: string;
  read: (id: string) => Promise<R>; accept?: (row: R) => boolean;
  select: (row: R) => boolean; reveal: (row: R) => void;
  selectedId: string | null; blocked: boolean;
}) {
  const { projectId, onNotice, onNavigationConsumed } = props;
  const request = recordId && props.navigationRequest?.target.moduleId === moduleId ? props.navigationRequest : null;
  const handled = useRef<string | null>(null);
  const [result, setResult] = useState<{ projectId: string; requestId: string; row: R | null } | null>(null);
  useEffect(() => {
    if (!request || !recordId || handled.current === request.id || blocked || Date.now() - request.createdAt >= 20_000) return;
    let cancelled = false;
    void read(recordId).then(row => {
      if (!cancelled) setResult({ projectId, requestId: request.id, row: row?.id === recordId && row.projectId === projectId ? row : null });
    }).catch(cause => {
      if (cancelled) return;
      handled.current = request.id;
      onNotice("error", `无法打开关联${moduleId === "characters" ? "人物" : "世界观条目"}：${errorText(cause)}`);
      onNavigationConsumed?.(request.id);
    });
    return () => { cancelled = true; };
  }, [projectId, request, moduleId, recordId, read, blocked, onNotice, onNavigationConsumed]);

  const ready = Boolean(request && result?.projectId === projectId && result.requestId === request.id);
  const navigation = useContinuityObjectNavigation({
    ...props, moduleId, selectedId, ready, blocked,
    navigationRequest: request && handled.current !== request.id ? request : null,
    onNavigationConsumed: id => { handled.current = id; onNavigationConsumed?.(id); },
    locate: () => {
      const row = result?.row;
      if (!row || (accept && !accept(row)) || (selectedId !== row.id && !select(row))) return null;
      reveal(row);
      return row.id;
    },
  });
  const focusRef = useRef<HTMLDivElement>(null);
  const focusedRequest = useRef<string | null>(null);
  useEffect(() => {
    const location = navigation.activeLocation;
    if (!location || focusedRequest.current === location.requestId || !focusRef.current) return;
    focusRef.current.focus({ preventScroll: true });
    focusRef.current.scrollIntoView?.({ block: "nearest" });
    focusedRequest.current = location.requestId;
  }, [navigation.activeLocation]);
  const origin = navigation.activeLocation?.target;
  const fromChapterId = origin && "fromChapterId" in origin ? origin.fromChapterId : undefined;
  const { navigateTo } = props;
  const returnToChapter = fromChapterId && navigateTo && origin
    && (origin.moduleId === "worldview" || (origin.moduleId === "characters" && origin.characterId))
    ? () => navigateTo({ moduleId: "manuscript", chapterId: fromChapterId, returnTo: origin })
    : undefined;
  return { ...navigation, focusRef, blocked, fromChapterId, returnToChapter };
}
