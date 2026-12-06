import { useEffect, useRef, useState } from "react";
import type { CreativeModuleProps } from "../types";
import { worldviewEditorAdapter } from "./entityEditorAdapters";
import { errorText } from "./shared";
import type { NovelWorldviewEntry, WorldviewKind } from "./types";
import { useContinuityObjectNavigation } from "./useContinuityObjectNavigation";

/** 按稳定 ID 读取分页外的证据；编辑、版本与归档限制仍由原世界观编辑器负责。 */
export function useWorldviewContinuityNavigation({
  projectId, navigationRequest, onNavigationConsumed, navigateTo, onNotice,
  selectedId, blocked, fixedKind, select, reveal,
}: Pick<CreativeModuleProps, "projectId" | "navigationRequest" | "onNavigationConsumed" | "navigateTo" | "onNotice"> & {
  selectedId: string | null;
  blocked: boolean;
  fixedKind: WorldviewKind | null;
  select: (entry: NovelWorldviewEntry) => boolean;
  reveal: (entry: NovelWorldviewEntry) => void;
}) {
  const handled = useRef<string | null>(null);
  const focusRef = useRef<HTMLDivElement>(null);
  const focusedRequest = useRef<string | null>(null);
  const [prepared, setPrepared] = useState<{
    projectId: string; requestId: string; entry: NovelWorldviewEntry | null;
  } | null>(null);
  const request = navigationRequest?.target.moduleId === "worldview" ? navigationRequest : null;

  useEffect(() => {
    if (!request || handled.current === request.id || blocked || Date.now() - request.createdAt >= 20_000) return;
    let cancelled = false;
    const id = request.target.moduleId === "worldview" ? request.target.entryId : "";
    void worldviewEditorAdapter.get(id).then(entry => {
      if (cancelled) return;
      const valid = entry?.id === id && entry.projectId === projectId && (!fixedKind || entry.kind === fixedKind);
      setPrepared({ projectId, requestId: request.id, entry: valid ? entry : null });
    }).catch(cause => {
      if (cancelled) return;
      handled.current = request.id;
      onNotice("error", `无法打开关联世界观条目：${errorText(cause)}`);
      onNavigationConsumed?.(request.id);
    });
    return () => { cancelled = true; };
  }, [projectId, request, blocked, fixedKind, onNotice, onNavigationConsumed]);

  const ready = prepared?.projectId === projectId && prepared.requestId === request?.id;
  const navigation = useContinuityObjectNavigation({
    moduleId: "worldview", projectId,
    navigationRequest: request && handled.current !== request.id ? request : null,
    onNavigationConsumed: id => { handled.current = id; onNavigationConsumed?.(id); },
    navigateTo, onNotice, ready, blocked, selectedId,
    locate: target => {
      const entry = ready ? prepared.entry : null;
      if (!entry || entry.id !== target.entryId || entry.projectId !== projectId || (fixedKind && entry.kind !== fixedKind)) return null;
      if (selectedId !== entry.id && !select(entry)) return null;
      reveal(entry);
      return entry.id;
    },
  });

  useEffect(() => {
    const location = navigation.activeLocation;
    if (!location || focusedRequest.current === location.requestId || !focusRef.current) return;
    focusRef.current.focus({ preventScroll: true });
    focusRef.current.scrollIntoView?.({ block: "nearest" });
    focusedRequest.current = location.requestId;
  }, [navigation.activeLocation]);

  return { ...navigation, focusRef, blocked };
}
