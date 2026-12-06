//! 对象级分镜导航：先对齐剧集，再读取列表内或列表外目标；用户操作可取消迟到结果。
import { useCallback, useEffect, useRef } from "react";
import type { CreativeModuleProps } from "../types";
import type { ComicEpisode, ComicShot } from "./types";
import { comicShotGet } from "./ipc";
import { errorText } from "./shared";

interface Props extends Pick<CreativeModuleProps,
  "projectId" | "navigationRequest" | "onNotice" | "onNavigationConsumed"> {
  loading: boolean;
  episodes: ComicEpisode[];
  episodeId: string;
  loadedEpisodeId: string;
  shots: ComicShot[];
  onEpisodeChange: (episodeId: string) => void;
  onSelect: (shot: ComicShot, outsideList: boolean) => void;
}

export function useShotNavigation({
  projectId, navigationRequest, onNotice, onNavigationConsumed, loading,
  episodes, episodeId, loadedEpisodeId, shots, onEpisodeChange, onSelect,
}: Props) {
  const consumed = useRef<string | null>(null);
  const pending = useRef<string | null>(null);
  const callbacks = useRef({ onNotice, onNavigationConsumed, onEpisodeChange, onSelect });
  callbacks.current = { onNotice, onNavigationConsumed, onEpisodeChange, onSelect };

  const consume = useCallback((requestId: string) => {
    if (consumed.current === requestId) return;
    consumed.current = requestId;
    if (pending.current === requestId) pending.current = null;
    callbacks.current.onNavigationConsumed?.(requestId);
  }, []);

  const cancelPending = useCallback(() => {
    if (pending.current) consume(pending.current);
  }, [consume]);

  useEffect(() => {
    if (!navigationRequest || consumed.current === navigationRequest.id) return;
    const request = navigationRequest;
    const target = request.target;
    if (target.moduleId !== "shots" || loading) return;
    const requestedEpisode = target.episodeId ?? null;
    if (requestedEpisode && !episodes.some((episode) => episode.id === requestedEpisode)) {
      callbacks.current.onNotice("info", "目标剧集已不存在，无法定位分镜。");
      consume(request.id);
      return;
    }
    if (requestedEpisode && requestedEpisode !== episodeId) {
      callbacks.current.onEpisodeChange(requestedEpisode);
      return;
    }
    if (!episodes.length) {
      callbacks.current.onNotice("info", "项目内还没有剧集，无法定位分镜。");
      consume(request.id);
      return;
    }
    if (loadedEpisodeId !== episodeId) return;
    if (!target.shotId) {
      consume(request.id);
      return;
    }
    const shot = shots.find((item) => item.id === target.shotId);
    if (shot) {
      callbacks.current.onSelect(shot, false);
      consume(request.id);
      return;
    }

    // 全量制作检查可能指向列表前 200 项之外；单独读取，不改变排序数组。
    let cancelled = false;
    pending.current = request.id;
    comicShotGet(target.shotId).then(({ shot: fetched }) => {
      if (cancelled || pending.current !== request.id) return;
      if (fetched.id !== target.shotId || fetched.projectId !== projectId || fetched.episodeId !== episodeId) {
        callbacks.current.onNotice("info", "目标镜头不属于当前项目或剧集，无法定位。");
      } else {
        callbacks.current.onSelect(fetched, true);
      }
      consume(request.id);
    }).catch((error) => {
      if (cancelled || pending.current !== request.id) return;
      callbacks.current.onNotice("error", `定位镜头失败：${errorText(error)}`);
      consume(request.id);
    });
    return () => {
      cancelled = true;
      if (pending.current === request.id) pending.current = null;
    };
  }, [navigationRequest, loading, episodes, episodeId, loadedEpisodeId, shots, projectId, consume]);

  return cancelPending;
}
