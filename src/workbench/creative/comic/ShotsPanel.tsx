//! 分镜模块（C2）：每集多个镜头，字段含编号、描述、角色、场景、台词、景别、运镜、
//! 预计时长、状态、备注；增删改查 + 排序。归档只读；失败可见 + 可重试。
//!
//! 镜头↔素材的唯一正式关联由「素材版本 → 镜头」（`comic_media_versions.shot_id`）维护：
//! 本面板只**展示**关联结果、按需预览大图，不再要求用户手填素材版本 ID；
//! 历史 `asset_refs_json`（实际存的是文件路径）按只读兼容展示，保存时不提交也不清空。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Select, type SelectOption } from "../../../components/ui";
import { basename } from "../../../lib/filesWorkspace/pathUtils";
import type { CreativeModuleProps } from "../types";
import {
  comicCharacterList,
  comicEpisodeCharacterOverrideList,
  comicMediaList,
  comicSceneList,
  comicEpisodeList,
  comicShotDelete,
  comicShotList,
  comicShotReorder,
  comicShotSave,
} from "./ipc";
import {
  MEDIA_KIND_LABELS,
  MEDIA_STATUS_LABELS,
  SHOT_STATUS_LABELS,
  type ComicCharacter,
  type ComicEpisode,
  type ComicEpisodeCharacterOverride,
  type ComicMediaVersion,
  type ComicScene,
  type ComicShot,
  type ShotStatus,
} from "./types";
import { indexOverrides, episodeLookLabel, getEffectiveEpisodeCharacter } from "./episodeCharacters";
import { ArchivedBanner, errorText, Field, LoadError } from "./shared";
import { MediaPreview, MediaThumb } from "./MediaPreview";
import {
  ComicWorkspace,
  ComicWorkspaceHeader,
} from "./workspaceUI";

const STATUS_OPTIONS: SelectOption<ShotStatus>[] = (
  Object.keys(SHOT_STATUS_LABELS) as ShotStatus[]
).map((value) => ({ value, label: SHOT_STATUS_LABELS[value] }));

interface ShotDraft {
  shotNo: string;
  description: string;
  characterIds: string[];
  sceneId: string;
  dialogue: string;
  shotSize: string;
  cameraMove: string;
  durationSec: string;
  status: ShotStatus;
  note: string;
}

const EMPTY_DRAFT: ShotDraft = {
  shotNo: "",
  description: "",
  characterIds: [],
  sceneId: "",
  dialogue: "",
  shotSize: "",
  cameraMove: "",
  durationSec: "",
  status: "todo",
  note: "",
};

export function ShotsPanel({
  projectId,
  archived,
  onNotice,
  switchModule,
  navigationRequest,
  onNavigationConsumed,
  navigateTo,
}: CreativeModuleProps) {
  const [episodes, setEpisodes] = useState<ComicEpisode[]>([]);
  const [characters, setCharacters] = useState<ComicCharacter[]>([]);
  const [scenes, setScenes] = useState<ComicScene[]>([]);
  const [shots, setShots] = useState<ComicShot[]>([]);
  const [media, setMedia] = useState<ComicMediaVersion[]>([]);
  const [activeEpisodeId, setActiveEpisodeId] = useState<string>("");
  /** 已完成加载的剧集 ID：对象级导航必须等它匹配后再选中镜头，避免拿到上一集数据。 */
  const [loadedEpisodeId, setLoadedEpisodeId] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<ShotDraft>(EMPTY_DRAFT);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [deleteArmed, setDeleteArmed] = useState(false);
  /** 分镜表筛选：只影响当前剧集的可见行，不改变任何持久化数据。 */
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | ShotStatus>("all");
  /** 展开查看的素材版本（大图 + 标注 + 修改意见）；null = 未展开。 */
  const [previewVersionId, setPreviewVersionId] = useState<string | null>(null);
  /** 当前剧集角色形象覆盖（v96）：只用于角色选项展示，不改分镜数据。 */
  const [overrides, setOverrides] = useState<ComicEpisodeCharacterOverride[]>([]);
  const [overrideError, setOverrideError] = useState<string | null>(null);

  const seqRef = useRef(0);
  const overrideSeqRef = useRef(0);

  const loadEpisodes = useCallback(async () => {
    const token = ++seqRef.current;
    try {
      const [episodeResult, characterResult, sceneResult] = await Promise.all([
        comicEpisodeList(projectId),
        comicCharacterList(projectId),
        comicSceneList(projectId),
      ]);
      if (token !== seqRef.current) return;
      const episodeList = episodeResult.episodes ?? [];
      setEpisodes(episodeList);
      setCharacters(characterResult.characters ?? []);
      setScenes(sceneResult.scenes ?? []);
      setActiveEpisodeId((current) => current || episodeList[0]?.id || "");
    } catch (error) {
      if (token !== seqRef.current) return;
      setLoadError(errorText(error));
    }
  }, [projectId]);

  const loadShots = useCallback(
    async (episodeId: string) => {
      if (!episodeId) {
        setShots([]);
        setLoadedEpisodeId("");
        return;
      }
      const token = ++seqRef.current;
      setLoading(true);
      setLoadedEpisodeId("");
      try {
        // 素材版本是镜头↔素材的正式关联来源：随镜头一起刷新，保证两页数据一致。
        const [shotResult, mediaResult] = await Promise.all([
          comicShotList(projectId, episodeId),
          comicMediaList(projectId),
        ]);
        if (token !== seqRef.current) return;
        setShots(shotResult.shots ?? []);
        setMedia(mediaResult.versions ?? []);
        setLoadedEpisodeId(episodeId);
        setLoadError(null);
      } catch (error) {
        if (token !== seqRef.current) return;
        setLoadError(errorText(error));
      } finally {
        if (token === seqRef.current) setLoading(false);
      }
    },
    [projectId],
  );

  useEffect(() => {
    void loadEpisodes();
  }, [loadEpisodes]);

  useEffect(() => {
    void loadShots(activeEpisodeId);
  }, [loadShots, activeEpisodeId]);

  function selectShot(shot: ComicShot) {
    setCreating(false);
    setSelectedId(shot.id);
    setDraft({
      shotNo: shot.shotNo > 0 ? String(shot.shotNo) : "",
      description: shot.description,
      characterIds: shot.characterIds,
      sceneId: shot.sceneId ?? "",
      dialogue: shot.dialogue,
      shotSize: shot.shotSize,
      cameraMove: shot.cameraMove,
      durationSec: shot.durationSec > 0 ? String(shot.durationSec) : "",
      status: shot.status,
      note: shot.note,
    });
    setPreviewVersionId(null);
    setSaveError(null);
    setDeleteArmed(false);
  }

  function resetDetail(openForCreate: boolean) {
    setSelectedId(null);
    setCreating(openForCreate);
    setDraft(EMPTY_DRAFT);
    setPreviewVersionId(null);
    setSaveError(null);
    setDeleteArmed(false);
  }

  function startNew() {
    resetDetail(true);
  }

  function toggleCharacter(characterId: string) {
    setDraft((prev) => ({
      ...prev,
      characterIds: prev.characterIds.includes(characterId)
        ? prev.characterIds.filter((id) => id !== characterId)
        : [...prev.characterIds, characterId],
    }));
  }

  const sceneOptions: SelectOption<string>[] = [
    { value: "", label: "未指定场景" },
    ...scenes.map((scene) => ({ value: scene.id, label: scene.name })),
  ];

  const episodeOptions: SelectOption<string>[] = episodes.map((episode) => ({
    value: episode.id,
    label: `第 ${episode.episodeNo} 集 · ${episode.title}`,
  }));

  // ── 本集角色名单（P0）────────────────────────────────────────────────
  // 分镜角色只能来自 `activeEpisode.characterIds`；绝不回退到项目全部角色。
  const activeEpisode = useMemo(
    () => episodes.find((episode) => episode.id === activeEpisodeId) ?? null,
    [episodes, activeEpisodeId],
  );
  const episodeCharacterIds = useMemo(
    () => new Set(activeEpisode?.characterIds ?? []),
    [activeEpisode],
  );
  const availableCharacters = useMemo(
    () => characters.filter((character) => episodeCharacterIds.has(character.id)),
    [characters, episodeCharacterIds],
  );
  const overrideById = useMemo(() => indexOverrides(overrides), [overrides]);

  // 切剧集：关闭上一集的编辑态，避免把旧镜头草稿保存到新剧集。
  useEffect(() => {
    setSelectedId(null);
    setCreating(false);
    setDraft(EMPTY_DRAFT);
    setPreviewVersionId(null);
    setSaveError(null);
    setDeleteArmed(false);
    setQuery("");
    setStatusFilter("all");
  }, [activeEpisodeId]);

  /**
   * 对象级导航（P2-2）：只消费 moduleId="shots" 的请求。
   * 先切到目标剧集并等该集镜头加载完成，再选中镜头；任何一步对象不存在都
   * 提示后清除，不回退成「第一集第一镜」猜测。
   */
  useEffect(() => {
    if (!navigationRequest) return;
    const request = navigationRequest;
    const target = request.target;
    if (target.moduleId !== "shots") return;
    if (loading) return;
    const requestedEpisode = target.episodeId ?? null;
    const consume = () => onNavigationConsumed?.(request.id);

    if (requestedEpisode && !episodes.some((episode) => episode.id === requestedEpisode)) {
      onNotice("info", "目标剧集已不存在，无法定位分镜。");
      consume();
      return;
    }
    if (requestedEpisode && requestedEpisode !== activeEpisodeId) {
      setActiveEpisodeId(requestedEpisode);
      return; // 等该集镜头加载完成后再选中，避免拿到上一集数据
    }
    if (!episodes.length) {
      onNotice("info", "项目内还没有剧集，无法定位分镜。");
      consume();
      return;
    }
    if (loadedEpisodeId !== activeEpisodeId) return;
    if (target.shotId) {
      const shot = shots.find((item) => item.id === target.shotId);
      if (!shot) {
        onNotice("info", "目标镜头已不存在，已停留在当前剧集。");
        consume();
        return;
      }
      selectShot(shot);
    }
    consume();
  }, [
    navigationRequest,
    loading,
    episodes,
    activeEpisodeId,
    loadedEpisodeId,
    shots,
    onNotice,
    onNavigationConsumed,
  ]);

  // 本集形象覆盖随剧集刷新；失败只提示，不阻断分镜编辑（角色名仍可用全局档案）。
  useEffect(() => {
    const token = ++overrideSeqRef.current;
    if (!activeEpisodeId) {
      setOverrides([]);
      setOverrideError(null);
      return;
    }
    comicEpisodeCharacterOverrideList(projectId, activeEpisodeId)
      .then((result) => {
        if (token !== overrideSeqRef.current) return;
        setOverrides(result.overrides ?? []);
        setOverrideError(null);
      })
      .catch((error) => {
        if (token !== overrideSeqRef.current) return;
        setOverrides([]);
        setOverrideError(errorText(error));
      });
  }, [projectId, activeEpisodeId]);

  /** 角色选项副标题：本集形象名称（没有覆盖时明确写「沿用全局形象」）。 */
  function characterOptionLabel(character: ComicCharacter): string {
    const effective = getEffectiveEpisodeCharacter(
      character,
      overrideById.get(character.id) ?? null,
    );
    return `${character.name} · ${episodeLookLabel(effective)}`;
  }

  async function saveShot() {
    if (archived || saving) return;
    if (!activeEpisodeId) {
      setSaveError("请先选择所属剧集");
      return;
    }
    const duration = draft.durationSec.trim();
    const durationSec = duration === "" ? null : Number(duration);
    if (durationSec !== null && (Number.isNaN(durationSec) || durationSec < 0)) {
      setSaveError("预计时长必须是不小于 0 的数字");
      return;
    }
    // 角色/场景为弱引用：档案被删除或角色被移出本集后，草稿里可能残留失效 ID。
    // 角色一律按「本集出场名单」裁剪（后端会再次拒绝跨集角色）；发生裁剪时明确提示，
    // 不静默丢失用户选择。
    const allowedCharacterIds = new Set(availableCharacters.map((character) => character.id));
    const characterIds = draft.characterIds.filter((id) => allowedCharacterIds.has(id));
    if (characterIds.length !== draft.characterIds.length) {
      onNotice(
        "info",
        "已忽略不在本集出场名单中的角色；如需使用，请先在「剧集」模块把角色加入本集",
      );
    }
    const sceneId =
      draft.sceneId && scenes.some((scene) => scene.id === draft.sceneId)
        ? draft.sceneId
        : null;
    setSaving(true);
    setSaveError(null);
    try {
      const result = await comicShotSave({
        id: selectedId,
        projectId,
        episodeId: activeEpisodeId,
        shotNo: draft.shotNo.trim() ? Number(draft.shotNo) : null,
        description: draft.description,
        characterIds,
        sceneId,
        dialogue: draft.dialogue,
        shotSize: draft.shotSize,
        cameraMove: draft.cameraMove,
        durationSec,
        status: draft.status,
        // 素材关联只由「素材版本 → 镜头」维护：不提交 assetRefs，后端在 None 时保留历史列原值。
        assetRefs: null,
        note: draft.note,
      });
      onNotice("ok", selectedId ? "镜头已更新" : `已新建镜头 #${result.shot.shotNo}`);
      await loadShots(activeEpisodeId);
      selectShot(result.shot);
    } catch (error) {
      setSaveError(errorText(error));
      onNotice("error", `保存镜头失败：${errorText(error)}`);
    } finally {
      setSaving(false);
    }
  }

  async function removeShot() {
    if (!selectedId || archived || saving) return;
    if (!deleteArmed) {
      setDeleteArmed(true);
      return;
    }
    setSaving(true);
    try {
      await comicShotDelete(selectedId);
      onNotice("ok", "镜头已删除");
      resetDetail(false);
      await loadShots(activeEpisodeId);
    } catch (error) {
      onNotice("error", `删除镜头失败：${errorText(error)}`);
    } finally {
      setSaving(false);
      setDeleteArmed(false);
    }
  }

  async function moveShot(index: number, direction: -1 | 1) {
    if (archived || saving || !activeEpisodeId) return;
    const target = index + direction;
    if (target < 0 || target >= shots.length) return;
    const reordered = [...shots];
    const [moved] = reordered.splice(index, 1);
    reordered.splice(target, 0, moved);
    setSaving(true);
    try {
      const result = await comicShotReorder(
        projectId,
        activeEpisodeId,
        reordered.map((shot) => shot.id),
      );
      setShots(result.shots ?? reordered);
      onNotice("ok", "镜头顺序已保存");
    } catch (error) {
      onNotice("error", `排序失败：${errorText(error)}`);
      await loadShots(activeEpisodeId);
    } finally {
      setSaving(false);
    }
  }

  const sceneName = (sceneId: string | null) =>
    scenes.find((scene) => scene.id === sceneId)?.name ?? "未指定场景";

  const characterName = (characterId: string) =>
    characters.find((character) => character.id === characterId)?.name ?? "—";

  /** 表格缩略图只展示真实已关联素材；没有素材就明确留空，不生成占位画面。 */
  const shotThumb = (shot: ComicShot): ComicMediaVersion | null => {
    const versions = mediaByShot.get(shot.id) ?? [];
    return versions.find((version) => version.status === "adopted") ?? versions[0] ?? null;
  };

  const selected = shots.find((shot) => shot.id === selectedId) ?? null;
  const editorOpen = creating || selected !== null;

  const visibleShots = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    return shots.filter((shot) => {
      if (statusFilter !== "all" && shot.status !== statusFilter) return false;
      if (!keyword) return true;
      const characterNames = shot.characterIds
        .map((id) => characters.find((character) => character.id === id)?.name ?? "")
        .join(" ");
      return `${shot.shotNo} ${shot.description} ${shot.dialogue} ${shot.shotSize} ${shot.cameraMove} ${characterNames}`
        .toLowerCase()
        .includes(keyword);
    });
  }, [shots, query, statusFilter, characters]);

  const episodeStatusCounts = useMemo(() => {
    const counts: Record<ShotStatus, number> = { todo: 0, doing: 0, blocked: 0, done: 0 };
    for (const shot of shots) counts[shot.status] += 1;
    return counts;
  }, [shots]);

  const mediaByShot = useMemo(() => {
    const map = new Map<string, ComicMediaVersion[]>();
    for (const version of media) {
      if (!version.shotId) continue;
      const list = map.get(version.shotId) ?? [];
      list.push(version);
      map.set(version.shotId, list);
    }
    return map;
  }, [media]);

  /** 当前镜头关联的素材版本（正式关联：`shot_id`）。 */
  const shotMedia = useMemo(
    () => (selectedId ? media.filter((version) => version.shotId === selectedId) : []),
    [media, selectedId],
  );
  const previewVersion = shotMedia.find((version) => version.id === previewVersionId) ?? null;

  const mediaCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const version of media) {
      if (!version.shotId) continue;
      counts.set(version.shotId, (counts.get(version.shotId) ?? 0) + 1);
    }
    return counts;
  }, [media]);

  /**
   * 历史 `asset_refs_json` 里实际存的是文件路径：按 file_path 匹配素材版本后只读展示，
   * 已经通过 `shot_id` 关联到本镜头的版本不再重复列出。
   */
  const legacyOnlyRefs = useMemo(() => {
    const refs = selected?.assetRefs ?? [];
    const linkedIds = new Set(shotMedia.map((version) => version.id));
    return refs.map((ref) => {
      const matched = media.find((version) => version.filePath === ref) ?? null;
      return { ref, matched, duplicated: matched ? linkedIds.has(matched.id) : false };
    }).filter((item) => !item.duplicated);
  }, [media, selected, shotMedia]);

  const selectedSceneId = selected?.sceneId || "";
  const selectedScene = selectedSceneId
    ? scenes.find((scene) => scene.id === selectedSceneId) ?? null
    : null;
  const shotCharacterLinks = selected
    ? selected.characterIds.flatMap((characterId) => {
        const character = characters.find((item) => item.id === characterId);
        return character ? [{ id: character.id, name: character.name }] : [];
      })
    : [];

  /** 只做提示，不引入 Gate 数据库，也不阻断保存/采用。 */
  const qualityHints: string[] = [];
  if (selected) {
    if (!selected.description.trim()) qualityHints.push("缺少画面描述");
    if (!selectedSceneId) {
      qualityHints.push("未指定场景");
    } else if (!selectedScene) {
      qualityHints.push("场景档案已不存在");
    }
    if (selected.characterIds.length === 0) {
      qualityHints.push("未指定出场角色");
    } else if (shotCharacterLinks.length < selected.characterIds.length) {
      qualityHints.push(
        `${selected.characterIds.length - shotCharacterLinks.length} 个角色引用已失效`,
      );
    }
    if (shotMedia.length === 0) {
      qualityHints.push("尚无关联素材版本");
    } else if (
      selected.status === "done" &&
      !shotMedia.some((version) => version.status === "adopted")
    ) {
      qualityHints.push("镜头已完成，但尚无采用素材");
    }
  }

  return (
    <ComicWorkspace className="comic-shots-workspace">
      <ComicWorkspaceHeader
        eyebrow="AI 漫剧 · 分镜工作台"
        title={
          activeEpisode
            ? `第 ${activeEpisode.episodeNo} 集 · ${activeEpisode.title}`
            : "分镜工作台"
        }
        meta={
          activeEpisode ? (
            <>
              <span>{episodeOptions.length} 集项目</span>
              <span>{shots.length} 个镜头</span>
              <span>完成 {episodeStatusCounts.done}/{shots.length}</span>
              <span>出场角色 {availableCharacters.length}</span>
            </>
          ) : (
            <span>先选择一个剧集，再查看与编辑该集镜头。</span>
          )
        }
        actions={
          <button
            type="button"
            className="ws-btn ws-btn-primary"
            disabled={archived || !activeEpisodeId}
            onClick={startNew}
          >
            加镜头
          </button>
        }
      />
      {archived && <ArchivedBanner />}
      <div className="comic-shots-grid">
      <aside className="comic-shots-sidebar" aria-label="剧集与镜头导航">
        <div className="comic-shots-sidebar-head">
          <span className="comic-workspace-eyebrow">剧集</span>
          <strong>{activeEpisode ? `第 ${activeEpisode.episodeNo} 集` : "未选择剧集"}</strong>
          <span className="comic-shots-sidebar-meta">
            {episodeStatusCounts.done} 完成 · {episodeStatusCounts.doing} 制作中 ·{" "}
            {episodeStatusCounts.todo} 待办
          </span>
        </div>
        <div className="comic-toolbar">
          <Select
            value={activeEpisodeId}
            options={episodeOptions}
            onChange={setActiveEpisodeId}
            placeholder="选择剧集"
            ariaLabel="剧集"
            disabled={archived || episodeOptions.length === 0}
          />
        </div>

        {loadError && <LoadError message={loadError} onRetry={() => void loadShots(activeEpisodeId)} />}
        {loading && !loadError && <p className="ws-empty">加载中…</p>}

        <ul className="ws-list">
          {shots.map((shot, index) => (
            <li key={shot.id}>
              <div className={`comic-list-row${shot.id === selectedId ? " is-active" : ""}`}>
                <button
                  type="button"
                  className="comic-row-main"
                  onClick={() => selectShot(shot)}
                >
                  <span className="comic-row-title">镜头 {shot.shotNo}</span>
                  <span className="ws-meta">
                    {SHOT_STATUS_LABELS[shot.status]} · {sceneName(shot.sceneId)} ·{" "}
                    {shot.durationSec > 0 ? `${shot.durationSec}s` : "时长未定"}
                    {mediaCounts.get(shot.id) ? ` · ${mediaCounts.get(shot.id)} 个素材版本` : ""}
                  </span>
                </button>
                <span className="comic-row-actions">
                  <button
                    type="button"
                    className="ws-btn ws-btn-quiet"
                    aria-label="上移"
                    disabled={archived || index === 0}
                    onClick={() => void moveShot(index, -1)}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="ws-btn ws-btn-quiet"
                    aria-label="下移"
                    disabled={archived || index === shots.length - 1}
                    onClick={() => void moveShot(index, 1)}
                  >
                    ↓
                  </button>
                </span>
              </div>
            </li>
          ))}
          {!loading && shots.length === 0 && !loadError && (
            <li className="ws-empty">暂无镜头</li>
          )}
        </ul>
      </aside>

      <section className="comic-shots-main" aria-label="分镜表">
        <div className="comic-shots-main-head">
          <div>
            <span className="comic-workspace-eyebrow">本集分镜</span>
            <h3>分镜表</h3>
          </div>
          <div className="comic-shots-filters">
            <input
              type="search"
              className="ws-input"
              placeholder="搜索编号、描述、台词、角色"
              aria-label="搜索镜头"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <Select
              value={statusFilter}
              options={[
                { value: "all", label: "全部状态" },
                ...STATUS_OPTIONS,
              ]}
              onChange={(value) => setStatusFilter(value as "all" | ShotStatus)}
              ariaLabel="镜头状态筛选"
            />
          </div>
        </div>
        <div className="comic-shots-table-scroll">
          <table className="comic-shots-table">
            <thead>
              <tr>
                <th scope="col">编号</th>
                <th scope="col">画面</th>
                <th scope="col">镜头描述</th>
                <th scope="col">角色</th>
                <th scope="col">场景</th>
                <th scope="col">时长</th>
                <th scope="col">状态</th>
                <th scope="col">素材</th>
              </tr>
            </thead>
            <tbody>
              {visibleShots.map((shot) => {
                const thumb = shotThumb(shot);
                return (
                  <tr
                    key={shot.id}
                    className={shot.id === selectedId ? "is-active" : undefined}
                    tabIndex={0}
                    aria-selected={shot.id === selectedId}
                    onClick={() => selectShot(shot)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        selectShot(shot);
                      }
                    }}
                  >
                    <td className="comic-shots-table-no">{shot.shotNo}</td>
                    <td>
                      <span className="comic-shots-thumb">
                        {thumb ? (
                          <MediaThumb
                            path={thumb.filePath}
                            kind={thumb.mediaKind}
                            exists={thumb.fileExists}
                            placeholder={thumb.fileExists ? undefined : "文件缺失"}
                          />
                        ) : (
                          <span className="comic-shots-no-thumb">无画面</span>
                        )}
                      </span>
                    </td>
                    <td>
                      <span className="comic-shots-desc">{shot.description || "未填写镜头描述"}</span>
                      {shot.dialogue ? (
                        <span className="comic-shots-dialogue">台词：{shot.dialogue}</span>
                      ) : null}
                    </td>
                    <td>
                      {shot.characterIds.length === 0 ? (
                        <span className="ws-meta">未指定</span>
                      ) : (
                        <span className="comic-shots-chip-row">
                          {shot.characterIds.map((id) => (
                            <span key={id} className="comic-shots-chip">
                              {characterName(id)}
                            </span>
                          ))}
                        </span>
                      )}
                    </td>
                    <td className="comic-shots-scene">{sceneName(shot.sceneId)}</td>
                    <td className="comic-shots-duration">
                      {shot.durationSec > 0 ? `${shot.durationSec}s` : "—"}
                    </td>
                    <td>
                      <span className="comic-shots-status" data-status={shot.status}>
                        {SHOT_STATUS_LABELS[shot.status]}
                      </span>
                    </td>
                    <td className="comic-shots-media-count">
                      {mediaByShot.get(shot.id)?.length ?? 0}
                    </td>
                  </tr>
                );
              })}
              {!loading && visibleShots.length === 0 && (
                <tr>
                  <td colSpan={8} className="comic-shots-table-empty">
                    {shots.length === 0
                      ? "本集暂无镜头，点击「加镜头」开始。"
                      : "当前筛选没有匹配的镜头，调整搜索词或状态筛选。"}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {loading && <p className="comic-shots-loading">加载中…</p>}
      </section>

      <aside className="comic-shots-inspector" aria-label="镜头详情">
        <div className="comic-shots-inspector-head">
          <div>
            <span className="comic-workspace-eyebrow">当前镜头</span>
            <h3>{selected ? `镜头 ${selected.shotNo}` : creating ? "新建镜头" : "镜头详情"}</h3>
          </div>
          {selected ? (
            <span className="comic-shots-status" data-status={selected.status}>
              {SHOT_STATUS_LABELS[selected.status]}
            </span>
          ) : null}
        </div>
        <div className="comic-shots-inspector-body">

        {/* P0：本集没有出场角色时，即使还没打开镜头编辑也要给出明确空状态与出口。 */}
        {activeEpisode && availableCharacters.length === 0 && (
          <div className="comic-empty-roster ws-notice" data-tone="info" role="status">
            <p>
              本集还没有出场角色，无法为分镜选择角色。
              <strong>分镜不会回退到项目全部角色。</strong>
            </p>
            <p className="ws-meta">
              请先在「剧集」模块勾选本集出场角色并保存。
              {characters.length === 0
                ? " 本项目还没有全局角色，需要先建立角色档案。"
                : ""}
            </p>
            <div className="ws-form-actions">
              <button
                type="button"
                className="ws-btn ws-btn-primary"
                onClick={() => switchModule("episodes")}
              >
                去剧集添加出场角色
              </button>
              {characters.length === 0 && (
                <button
                  type="button"
                  className="ws-btn"
                  onClick={() => switchModule("characters")}
                >
                  去角色与场景建立角色
                </button>
              )}
            </div>
          </div>
        )}

        {selected && navigateTo && (selectedScene || shotCharacterLinks.length > 0) && (
          <div className="comic-shots-object-links" aria-label="关联角色与场景档案">
            {selectedScene ? (
              <button
                type="button"
                className="ws-btn ws-btn-quiet comic-object-link"
                aria-label={`查看场景档案：${selectedScene.name}`}
                onClick={() =>
                  navigateTo({ moduleId: "characters", sceneId: selectedScene.id })
                }
              >
                场景 · {selectedScene.name}
              </button>
            ) : null}
            {shotCharacterLinks.map((character) => (
              <button
                key={character.id}
                type="button"
                className="ws-btn ws-btn-quiet comic-object-link"
                aria-label={`查看角色档案：${character.name}`}
                onClick={() =>
                  navigateTo({ moduleId: "characters", characterId: character.id })
                }
              >
                角色 · {character.name}
              </button>
            ))}
          </div>
        )}

        {selected && qualityHints.length > 0 && (
          <section className="comic-quality-hints" aria-label="镜头质量检查">
            <div className="comic-quality-hints-head">
              <strong>质量检查</strong>
              <span>{qualityHints.length} 项提示</span>
            </div>
            <ul>
              {qualityHints.map((hint) => (
                <li key={hint}>{hint}</li>
              ))}
            </ul>
            <p className="ws-meta">只做制作提示，不阻断保存、审核或采用。</p>
          </section>
        )}

        {!editorOpen && !loading && (
          <p className="ws-empty">从左侧选择镜头，或为当前剧集加一个镜头。</p>
        )}

        {editorOpen && (
          <div className="comic-form">
            <div className="ws-grid">
              <Field label="镜头编号" htmlFor="comic-shot-no" hint="留空自动顺延">
                <input
                  id="comic-shot-no"
                  type="number"
                  min={1}
                  className="ws-input"
                  disabled={archived || saving}
                  value={draft.shotNo}
                  onChange={(event) => setDraft({ ...draft, shotNo: event.target.value })}
                />
              </Field>
              <Field label="镜头状态">
                <Select
                  value={draft.status}
                  options={STATUS_OPTIONS}
                  onChange={(value) => setDraft({ ...draft, status: value })}
                  ariaLabel="镜头状态"
                  disabled={archived || saving}
                />
              </Field>
            </div>

            <Field label="镜头描述" htmlFor="comic-shot-desc">
              <textarea
                id="comic-shot-desc"
                className="ws-textarea"
                rows={3}
                disabled={archived || saving}
                value={draft.description}
                onChange={(event) => setDraft({ ...draft, description: event.target.value })}
              />
            </Field>

            <Field label="台词" htmlFor="comic-shot-dialogue">
              <textarea
                id="comic-shot-dialogue"
                className="ws-textarea"
                rows={2}
                disabled={archived || saving}
                value={draft.dialogue}
                onChange={(event) => setDraft({ ...draft, dialogue: event.target.value })}
              />
            </Field>

            <div className="ws-grid">
              <Field label="景别" htmlFor="comic-shot-size">
                <input
                  id="comic-shot-size"
                  type="text"
                  className="ws-input"
                  placeholder="如：远景 / 中景 / 特写"
                  disabled={archived || saving}
                  value={draft.shotSize}
                  onChange={(event) => setDraft({ ...draft, shotSize: event.target.value })}
                />
              </Field>
              <Field label="运镜说明" htmlFor="comic-shot-camera">
                <input
                  id="comic-shot-camera"
                  type="text"
                  className="ws-input"
                  placeholder="如：固定机位 / 推镜 / 跟拍"
                  disabled={archived || saving}
                  value={draft.cameraMove}
                  onChange={(event) => setDraft({ ...draft, cameraMove: event.target.value })}
                />
              </Field>
            </div>

            <div className="ws-grid">
              <Field label="预计时长（秒）" htmlFor="comic-shot-duration">
                <input
                  id="comic-shot-duration"
                  type="number"
                  min={0}
                  step={0.5}
                  className="ws-input"
                  disabled={archived || saving}
                  value={draft.durationSec}
                  onChange={(event) => setDraft({ ...draft, durationSec: event.target.value })}
                />
              </Field>
              <Field label="场景">
                <Select
                  value={draft.sceneId}
                  options={sceneOptions}
                  onChange={(value) => setDraft({ ...draft, sceneId: value })}
                  ariaLabel="场景"
                  disabled={archived || saving}
                />
              </Field>
            </div>

            <fieldset className="comic-check-group">
              <legend className="comic-field-label">
                出场角色
                <em className="comic-field-hint">
                  只显示本集出场名单；跨集角色由后端拒绝
                </em>
              </legend>

              {!activeEpisode && (
                <p className="ws-meta">先在左上角选择一个剧集，再为该集镜头选择角色。</p>
              )}

              {activeEpisode && availableCharacters.length > 0 && (
                <div className="comic-check-grid">
                  {availableCharacters.map((character) => (
                    <label key={character.id} className="comic-check">
                      <input
                        type="checkbox"
                        checked={draft.characterIds.includes(character.id)}
                        disabled={archived || saving}
                        onChange={() => toggleCharacter(character.id)}
                      />
                      <span>{characterOptionLabel(character)}</span>
                    </label>
                  ))}
                </div>
              )}

              {activeEpisode && availableCharacters.length === 0 && (
                <p className="ws-meta">
                  本集暂无出场角色：请按上方提示先到「剧集」模块添加，再回到分镜选择角色。
                </p>
              )}

              {overrideError && (
                <p className="ws-notice" data-tone="info" role="status">
                  <span>本集形象覆盖加载失败（不影响选择角色）：{overrideError}</span>
                </p>
              )}
            </fieldset>

            <fieldset className="comic-check-group comic-shot-media">
              <legend className="comic-field-label">
                关联素材版本
                <em className="comic-field-hint">
                  由「素材与产物」的版本选择关联镜头维护，本页只读展示
                </em>
              </legend>

              {!selectedId && (
                <p className="ws-meta">保存镜头后，到「素材与产物」把版本关联到本镜头即可在此查看。</p>
              )}
              {selectedId && shotMedia.length === 0 && (
                <p className="ws-meta">本镜头还没有关联素材版本。</p>
              )}

              {shotMedia.length > 0 && (
                <ul className="ws-list comic-shot-media-list">
                  {shotMedia.map((version) => (
                    <li key={version.id}>
                      <div className="comic-shot-media-row">
                        <MediaThumb
                          path={version.filePath}
                          kind={version.mediaKind}
                          exists={version.fileExists}
                          placeholder={version.fileExists ? undefined : "文件缺失"}
                        />
                        <span className="comic-row-text">
                          <span className="comic-row-title">
                            {version.versionLabel || "未命名版本"} ·{" "}
                            {MEDIA_KIND_LABELS[version.mediaKind]}
                          </span>
                          <span className="ws-meta">
                            {MEDIA_STATUS_LABELS[version.status]}
                            {!version.fileExists ? " · 文件缺失" : ""}
                            {version.generationLabel ? ` · 生成：${version.generationLabel}` : ""}
                          </span>
                        </span>
                        <button
                          type="button"
                          className="ws-btn ws-btn-quiet"
                          aria-expanded={previewVersionId === version.id}
                          onClick={() =>
                            setPreviewVersionId((current) =>
                              current === version.id ? null : version.id,
                            )
                          }
                        >
                          {previewVersionId === version.id ? "收起" : "查看"}
                        </button>
                      </div>
                      {previewVersion?.id === version.id && (
                        <div className="comic-shot-media-detail">
                          <div className="comic-detail-stage">
                            <MediaPreview
                              path={version.filePath}
                              kind={version.mediaKind}
                              exists={version.fileExists}
                              label={version.versionLabel}
                            />
                          </div>
                          <p className="ws-meta">
                            修改意见：{version.reviewNote || "（未填写）"}
                          </p>
                          <p className="ws-meta ws-path">{version.filePath}</p>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}

              <div className="ws-form-actions">
                <button
                  type="button"
                  className="ws-btn"
                  disabled={!selectedId}
                  onClick={() => {
                    if (selectedId && navigateTo) {
                      navigateTo({ moduleId: "assets", shotId: selectedId });
                    } else {
                      switchModule("assets");
                    }
                  }}
                >
                  去素材与产物管理
                </button>
              </div>

              {legacyOnlyRefs.length > 0 && (
                <div className="comic-legacy-refs">
                  <p className="ws-meta">
                    历史素材引用（只读）：早期版本把文件路径直接写在该字段，共{" "}
                    {legacyOnlyRefs.length} 条，不自动迁移也不会被清空。
                  </p>
                  <ul className="ws-list">
                    {legacyOnlyRefs.map((item) => (
                      <li key={item.ref} className="ws-meta comic-legacy-ref" title={item.ref}>
                        {item.matched
                          ? `路径已匹配素材版本「${item.matched.versionLabel || item.matched.id}」，但该版本未关联到本镜头`
                          : `未匹配到素材版本：${basename(item.ref)}`}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </fieldset>

            <Field label="备注" htmlFor="comic-shot-note">
              <textarea
                id="comic-shot-note"
                className="ws-textarea"
                rows={2}
                disabled={archived || saving}
                value={draft.note}
                onChange={(event) => setDraft({ ...draft, note: event.target.value })}
              />
            </Field>

            {saveError && (
              <p className="ws-notice" data-tone="error" role="alert">
                <span>{saveError}</span>
              </p>
            )}

            <div className="ws-form-actions">
              <button
                type="button"
                className="ws-btn ws-btn-primary"
                disabled={archived || saving}
                onClick={() => void saveShot()}
              >
                {saving ? "保存中…" : "保存镜头"}
              </button>
              <button
                type="button"
                className={`ws-btn ws-btn-danger${deleteArmed ? " is-armed" : ""}`}
                disabled={archived || saving || !selectedId}
                onClick={() => void removeShot()}
              >
                {deleteArmed ? "再次点击确认删除" : "删除镜头"}
              </button>
            </div>
          </div>
        )}
        </div>
      </aside>
      </div>
    </ComicWorkspace>
  );
}
