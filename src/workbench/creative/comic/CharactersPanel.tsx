//! 角色与场景参考模块（C3）：角色设定、场景设定、参考图路径引用；
//! 剧集↔角色、镜头↔角色、镜头↔场景关系在剧集/分镜面板维护，本模块负责档案本体。
//! 归档只读；失败可见 + 可重试。
//!
//! 参考图（2026-11-23 第二轮）：沿用既有 `ref_image_path` 字段，只补「文件选择器 →
//! 缩略图 → 大图预览 → 缺失提醒」；不新增字段、不改数据结构，也不影响其它字段编辑。

import { useCallback, useEffect, useRef, useState } from "react";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { ImagePlus, Trash2 } from "lucide-react";
import type { CreativeModuleProps } from "../types";
import {
  comicCharacterDelete,
  comicCharacterList,
  comicCharacterSave,
  comicEpisodeList,
  comicMediaList,
  comicSceneDelete,
  comicSceneList,
  comicSceneSave,
  comicShotList,
} from "./ipc";
import type {
  ComicCharacter,
  ComicEpisode,
  ComicMediaVersion,
  ComicScene,
  ComicShot,
} from "./types";
import { EPISODE_STATUS_LABELS } from "./types";
import { ArchivedBanner, errorText, Field, LoadError } from "./shared";
import { MediaPreview, MediaThumb } from "./MediaPreview";
import {
  ComicEmpty,
  ComicMetric,
  ComicPanel,
  ComicWorkbench,
  ComicWorkspace,
  ComicWorkspaceHeader,
} from "./workspaceUI";

const REF_IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif", "bmp", "avif"];

type Selection =
  | { kind: "character"; id: string }
  | { kind: "scene"; id: string }
  | null;

interface CharacterDraft {
  name: string;
  role: string;
  description: string;
  refImagePath: string;
}

interface SceneDraft {
  name: string;
  description: string;
  refImagePath: string;
}

const EMPTY_CHARACTER: CharacterDraft = {
  name: "",
  role: "",
  description: "",
  refImagePath: "",
};

const EMPTY_SCENE: SceneDraft = {
  name: "",
  description: "",
  refImagePath: "",
};

interface ReferenceImageFieldProps {
  inputId: string;
  value: string;
  /** 已保存记录的文件存在性；草稿改了路径时按「待保存后校验」处理。 */
  exists: boolean;
  /** 草稿路径与已保存记录一致（否则存在性是未知的，不能当作缺失报警）。 */
  saved: boolean;
  disabled: boolean;
  picking: boolean;
  onPick: () => void;
  onChange: (next: string) => void;
}

/** 参考图字段：缩略图 + 路径 + 选择/预览/清除；缺失只提醒，不自动清空路径。 */
function ReferenceImageField({
  inputId,
  value,
  exists,
  saved,
  disabled,
  picking,
  onPick,
  onChange,
}: ReferenceImageFieldProps) {
  const [previewOpen, setPreviewOpen] = useState(false);
  const missing = saved && Boolean(value) && !exists;
  const knownExists = saved ? exists : true;

  return (
    <div className="comic-field">
      <span className="comic-field-label">
        参考图
        <em className="comic-field-hint">绝对路径引用，不复制文件</em>
      </span>
      <div className="comic-ref-row">
        <MediaThumb
          path={value}
          kind="image"
          exists={knownExists}
          placeholder="未设置参考图"
        />
        <input
          id={inputId}
          type="text"
          className="ws-input ws-path"
          aria-label="参考图路径"
          disabled={disabled}
          value={value}
          placeholder="如：D:/comic/character-ref.png"
          onChange={(event) => onChange(event.target.value)}
        />
        <button
          type="button"
          className="ws-btn"
          disabled={disabled || picking}
          onClick={onPick}
        >
          <ImagePlus size={13} aria-hidden="true" />
          {picking ? "选择中…" : "选择图片"}
        </button>
        <button
          type="button"
          className="ws-btn ws-btn-quiet"
          aria-expanded={previewOpen}
          disabled={!value.trim()}
          onClick={() => setPreviewOpen((open) => !open)}
        >
          {previewOpen ? "收起" : "预览"}
        </button>
        <button
          type="button"
          className="ws-btn ws-btn-quiet"
          aria-label="清除参考图"
          data-tip="清除参考图路径"
          disabled={disabled || !value}
          onClick={() => {
            setPreviewOpen(false);
            onChange("");
          }}
        >
          <Trash2 size={13} aria-hidden="true" />
        </button>
      </div>
      {missing && (
        <p className="ws-meta" data-tone="error" role="status">
          参考图文件缺失：路径当前不存在（文件被移动或删除）。字段保留，重新选择图片即可替换。
        </p>
      )}
      {previewOpen && value.trim() && (
        <div className="comic-detail-stage">
          <MediaPreview path={value} kind="image" exists={knownExists} label="参考图" />
        </div>
      )}
    </div>
  );
}

export function CharactersPanel({
  projectId,
  archived,
  onNotice,
  switchModule,
  navigationRequest,
  onNavigationConsumed,
  navigateTo,
}: CreativeModuleProps) {
  const [characters, setCharacters] = useState<ComicCharacter[]>([]);
  const [scenes, setScenes] = useState<ComicScene[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [selection, setSelection] = useState<Selection>(null);
  const [characterDraft, setCharacterDraft] = useState<CharacterDraft>(EMPTY_CHARACTER);
  const [sceneDraft, setSceneDraft] = useState<SceneDraft>(EMPTY_SCENE);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [deleteArmed, setDeleteArmed] = useState(false);
  const [pickingRef, setPickingRef] = useState(false);
  /** 使用情况是只读派生数据；拿不到时只隐藏统计，不影响档案编辑。 */
  const [usageShots, setUsageShots] = useState<ComicShot[]>([]);
  const [usageEpisodes, setUsageEpisodes] = useState<ComicEpisode[]>([]);
  const [usageMedia, setUsageMedia] = useState<ComicMediaVersion[]>([]);
  const [usageError, setUsageError] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  const seqRef = useRef(0);

  const loadAll = useCallback(async () => {
    const token = ++seqRef.current;
    setLoading(true);
    try {
      const [characterResult, sceneResult] = await Promise.all([
        comicCharacterList(projectId),
        comicSceneList(projectId),
      ]);
      if (token !== seqRef.current) return;
      setCharacters(characterResult.characters ?? []);
      setScenes(sceneResult.scenes ?? []);
      setLoadError(null);
    } catch (error) {
      if (token !== seqRef.current) return;
      setLoadError(errorText(error));
    } finally {
      if (token === seqRef.current) setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // 使用情况：只读派生；测试/裁剪环境没有这些命令时静默降级，不影响档案编辑。
  useEffect(() => {
    if (
      typeof comicShotList !== "function" ||
      typeof comicEpisodeList !== "function" ||
      typeof comicMediaList !== "function"
    ) {
      setUsageError("当前环境未提供使用情况接口");
      return;
    }
    let cancelled = false;
    Promise.allSettled([
      comicShotList(projectId, null),
      comicEpisodeList(projectId),
      comicMediaList(projectId),
    ]).then(([shotResult, episodeResult, mediaResult]) => {
      if (cancelled) return;
      if (shotResult.status === "fulfilled") setUsageShots(shotResult.value.shots ?? []);
      if (episodeResult.status === "fulfilled") {
        setUsageEpisodes(episodeResult.value.episodes ?? []);
      }
      if (mediaResult.status === "fulfilled") {
        setUsageMedia(mediaResult.value.versions ?? []);
      }
      setUsageError(
        shotResult.status === "rejected" ||
          episodeResult.status === "rejected" ||
          mediaResult.status === "rejected"
          ? "使用情况加载失败，档案编辑不受影响"
          : null,
      );
    });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  function selectCharacter(character: ComicCharacter) {
    setSelection({ kind: "character", id: character.id });
    setCharacterDraft({
      name: character.name,
      role: character.role,
      description: character.description,
      refImagePath: character.refImagePath,
    });
    setSaveError(null);
    setDeleteArmed(false);
  }

  /** 对象级导航（P2-2）：角色/场景请求按真实档案 ID 选中；找不到提示后清除。 */
  useEffect(() => {
    if (!navigationRequest) return;
    const target = navigationRequest.target;
    if (target.moduleId !== "characters") return;
    if (loading) return;
    if ("characterId" in target && target.characterId) {
      const character = characters.find((item) => item.id === target.characterId);
      if (character) {
        selectCharacter(character);
      } else {
        onNotice("info", "目标角色已不存在，无法定位档案。");
      }
    } else if ("sceneId" in target && target.sceneId) {
      const scene = scenes.find((item) => item.id === target.sceneId);
      if (scene) {
        selectScene(scene);
      } else {
        onNotice("info", "目标场景已不存在，无法定位档案。");
      }
    } else {
      onNotice("info", "导航请求缺少角色或场景 ID。");
    }
    onNavigationConsumed?.(navigationRequest.id);
  }, [navigationRequest, loading, characters, scenes, onNotice, onNavigationConsumed]);

  function selectScene(scene: ComicScene) {
    setSelection({ kind: "scene", id: scene.id });
    setSceneDraft({
      name: scene.name,
      description: scene.description,
      refImagePath: scene.refImagePath,
    });
    setSaveError(null);
    setDeleteArmed(false);
  }

  function startNewCharacter() {
    setSelection({ kind: "character", id: "" });
    setCharacterDraft(EMPTY_CHARACTER);
    setSaveError(null);
    setDeleteArmed(false);
  }

  function startNewScene() {
    setSelection({ kind: "scene", id: "" });
    setSceneDraft(EMPTY_SCENE);
    setSaveError(null);
    setDeleteArmed(false);
  }

  async function saveCharacter() {
    if (archived || saving) return;
    if (!characterDraft.name.trim()) {
      setSaveError("角色名称不能为空");
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const result = await comicCharacterSave({
        id: selection?.id || null,
        projectId,
        name: characterDraft.name,
        role: characterDraft.role,
        description: characterDraft.description,
        refImagePath: characterDraft.refImagePath || null,
      });
      onNotice("ok", selection?.id ? "角色已更新" : `已新建角色「${result.character.name}」`);
      await loadAll();
      selectCharacter(result.character);
    } catch (error) {
      setSaveError(errorText(error));
      onNotice("error", `保存角色失败：${errorText(error)}`);
    } finally {
      setSaving(false);
    }
  }

  async function saveScene() {
    if (archived || saving) return;
    if (!sceneDraft.name.trim()) {
      setSaveError("场景名称不能为空");
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const result = await comicSceneSave({
        id: selection?.id || null,
        projectId,
        name: sceneDraft.name,
        description: sceneDraft.description,
        refImagePath: sceneDraft.refImagePath || null,
      });
      onNotice("ok", selection?.id ? "场景已更新" : `已新建场景「${result.scene.name}」`);
      await loadAll();
      selectScene(result.scene);
    } catch (error) {
      setSaveError(errorText(error));
      onNotice("error", `保存场景失败：${errorText(error)}`);
    } finally {
      setSaving(false);
    }
  }

  async function removeSelected() {
    if (!selection?.id || archived || saving) return;
    if (!deleteArmed) {
      setDeleteArmed(true);
      return;
    }
    setSaving(true);
    try {
      if (selection.kind === "character") {
        await comicCharacterDelete(selection.id);
      } else {
        await comicSceneDelete(selection.id);
      }
      onNotice("ok", "已删除");
      setSelection(null);
      await loadAll();
    } catch (error) {
      onNotice("error", `删除失败：${errorText(error)}`);
    } finally {
      setSaving(false);
      setDeleteArmed(false);
    }
  }

  const isCharacter = selection?.kind === "character";

  /** 已保存记录：用于区分「保存过的路径存在性」与「草稿里刚改的新路径」。 */
  const savedCharacter =
    characters.find((character) => character.id === selection?.id) ?? null;
  const savedScene = scenes.find((scene) => scene.id === selection?.id) ?? null;

  async function pickRefImage(target: "character" | "scene") {
    if (archived || saving || pickingRef) return;
    setPickingRef(true);
    setSaveError(null);
    try {
      const selectedPath = await openFileDialog({
        multiple: false,
        directory: false,
        title: "选择参考图（只登记路径，不复制文件）",
        filters: [{ name: "图片", extensions: REF_IMAGE_EXTENSIONS }],
      });
      if (typeof selectedPath !== "string") return;
      if (target === "character") {
        setCharacterDraft((prev) => ({ ...prev, refImagePath: selectedPath }));
      } else {
        setSceneDraft((prev) => ({ ...prev, refImagePath: selectedPath }));
      }
    } catch (error) {
      const message = `选择图片失败：${errorText(error)}`;
      setSaveError(message);
      onNotice("error", message);
    } finally {
      setPickingRef(false);
    }
  }

  const filteredCharacters = characters.filter((character) => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return true;
    return `${character.name} ${character.role} ${character.description}`.toLowerCase().includes(keyword);
  });
  const filteredScenes = scenes.filter((scene) => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return true;
    return `${scene.name} ${scene.description}`.toLowerCase().includes(keyword);
  });

  const selectedCharacterUsage =
    selection?.kind === "character"
      ? {
          shots: usageShots.filter((shot) => shot.characterIds.includes(selection.id)).length,
          episodes: usageEpisodes.filter((episode) =>
            episode.characterIds.includes(selection.id),
          ).length,
          media: usageMedia.filter((version) => version.characterId === selection.id).length,
        }
      : null;
  const selectedSceneUsage =
    selection?.kind === "scene"
      ? {
          shots: usageShots.filter((shot) => shot.sceneId === selection.id).length,
          episodes: new Set(
            usageShots
              .filter((shot) => shot.sceneId === selection.id)
              .map((shot) => shot.episodeId),
          ).size,
          media: usageMedia.filter((version) => version.sceneId === selection.id).length,
        }
      : null;
  const selectedEpisodes = selection
    ? usageEpisodes.filter((episode) =>
        selection.kind === "character"
          ? episode.characterIds.includes(selection.id)
          : usageShots.some(
              (shot) => shot.episodeId === episode.id && shot.sceneId === selection.id,
            ),
      )
    : [];

  return (
    <ComicWorkspace className="comic-roles-workspace">
      <ComicWorkspaceHeader
        eyebrow="AI 漫剧 · 角色与场景"
        title={
          selection
            ? selection.id
              ? `${selection.kind === "character" ? "角色" : "场景"} · ${
                  selection.kind === "character" ? characterDraft.name : sceneDraft.name
                }`
              : `新建${selection.kind === "character" ? "角色" : "场景"}`
            : "角色与场景档案"
        }
        meta={
          <>
            <span>{characters.length} 个角色</span>
            <span>{scenes.length} 个场景</span>
            {usageError ? <span>{usageError}</span> : null}
          </>
        }
        actions={
          <button
            type="button"
            className="ws-btn"
            disabled={!selection}
            onClick={() => switchModule?.("shots")}
          >
            打开分镜查看使用
          </button>
        }
      />
      {archived && <ArchivedBanner />}

      <ComicWorkbench
        sidebar={
          <aside className="comic-roles-sidebar" aria-label="角色与场景列表">
            <div className="comic-roles-sidebar-head">
              <strong>资源档案</strong>
              <span>{characters.length + scenes.length} 条</span>
            </div>
            <input
              type="search"
              className="ws-input"
              placeholder="搜索角色或场景"
              aria-label="搜索角色或场景"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <div className="comic-toolbar">
              <button type="button" className="ws-btn" disabled={archived} onClick={startNewCharacter}>
                新角色
              </button>
              <button type="button" className="ws-btn" disabled={archived} onClick={startNewScene}>
                新场景
              </button>
            </div>

            {loadError && <LoadError message={loadError} onRetry={() => void loadAll()} />}
            {loading && !loadError && <p className="ws-empty">加载中…</p>}

            <h3 className="ws-subhead">角色</h3>
            <ul className="ws-list">
              {filteredCharacters.map((character) => (
                <li key={character.id}>
                  <button
                    type="button"
                    className={`comic-list-row comic-row-main${
                      selection?.kind === "character" && selection.id === character.id
                        ? " is-active"
                        : ""
                    }`}
                    onClick={() => selectCharacter(character)}
                  >
                    <span className="comic-roles-row">
                      <MediaThumb
                        path={character.refImagePath}
                        kind="image"
                        exists={character.refImageExists}
                        placeholder="无参考图"
                      />
                      <span className="comic-roles-row-copy">
                        <span className="comic-row-title">{character.name}</span>
                        <span className="ws-meta">
                          {character.role || "未定位"}
                          {character.refImagePath && !character.refImageExists
                            ? " · 参考图缺失"
                            : ""}
                        </span>
                      </span>
                    </span>
                  </button>
                </li>
              ))}
              {!loading && filteredCharacters.length === 0 && (
                <li className="ws-empty">
                  {characters.length === 0 ? "暂无角色。" : "没有匹配的角色。"}
                </li>
              )}
            </ul>

            <h3 className="ws-subhead">场景</h3>
            <ul className="ws-list">
              {filteredScenes.map((scene) => (
                <li key={scene.id}>
                  <button
                    type="button"
                    className={`comic-list-row comic-row-main${
                      selection?.kind === "scene" && selection.id === scene.id ? " is-active" : ""
                    }`}
                    onClick={() => selectScene(scene)}
                  >
                    <span className="comic-roles-row">
                      <MediaThumb
                        path={scene.refImagePath}
                        kind="image"
                        exists={scene.refImageExists}
                        placeholder="无参考图"
                      />
                      <span className="comic-roles-row-copy">
                        <span className="comic-row-title">{scene.name}</span>
                        <span className="ws-meta">
                          {scene.description || "未填写描述"}
                          {scene.refImagePath && !scene.refImageExists ? " · 参考图缺失" : ""}
                        </span>
                      </span>
                    </span>
                  </button>
                </li>
              ))}
              {!loading && filteredScenes.length === 0 && (
                <li className="ws-empty">
                  {scenes.length === 0 ? "暂无场景。" : "没有匹配的场景。"}
                </li>
              )}
            </ul>
          </aside>
        }
        inspector={
          selection ? (
            <ComicPanel title="使用情况" meta="只读派生" bodyClassName="is-flush" ariaLabel="档案使用情况">
              <div className="comic-roles-inspector">
                <div className="comic-roles-inspector-metrics">
                  <ComicMetric
                    label="关联镜头"
                    value={
                      selection.kind === "character"
                        ? selectedCharacterUsage?.shots ?? 0
                        : selectedSceneUsage?.shots ?? 0
                    }
                  />
                  <ComicMetric
                    label="关联剧集"
                    value={
                      selection.kind === "character"
                        ? selectedCharacterUsage?.episodes ?? 0
                        : selectedSceneUsage?.episodes ?? 0
                    }
                  />
                  <ComicMetric
                    label="关联素材"
                    value={
                      selection.kind === "character"
                        ? selectedCharacterUsage?.media ?? 0
                        : selectedSceneUsage?.media ?? 0
                    }
                  />
                </div>

                <div className="comic-roles-inspector-section">
                  <strong>出现剧集</strong>
                  {selectedEpisodes.length === 0 ? (
                    <p className="ws-meta">还没有剧集引用该档案。</p>
                  ) : (
                    <ul className="comic-roles-episode-list">
                      {selectedEpisodes.map((episode) => (
                        <li key={episode.id}>
                          <span>第 {episode.episodeNo} 集 · {episode.title}</span>
                          <span>{EPISODE_STATUS_LABELS[episode.status]}</span>
                          {navigateTo ? (
                            <button
                              type="button"
                              className="ws-btn ws-btn-quiet"
                              aria-label={`查看第 ${episode.episodeNo} 集`}
                              onClick={() =>
                                navigateTo({ moduleId: "episodes", episodeId: episode.id })
                              }
                            >
                              查看
                            </button>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="comic-roles-inspector-section">
                  <strong>{selection.kind === "character" ? "全局档案" : "场景档案"}</strong>
                  <p className="ws-meta">
                    {selection.kind === "character"
                      ? characterDraft.description || "未填写角色设定"
                      : sceneDraft.description || "未填写场景设定"}
                  </p>
                </div>

                <div className="comic-roles-inspector-actions">
                  <button type="button" className="ws-btn" onClick={() => switchModule?.("episodes")}>
                    查看剧集
                  </button>
                  <button type="button" className="ws-btn" onClick={() => switchModule?.("shots")}>
                    查看分镜
                  </button>
                </div>
              </div>
            </ComicPanel>
          ) : (
            <ComicPanel title="使用情况" meta="选择档案后显示" bodyClassName="is-flush">
              <ComicEmpty title="未选择档案" hint="从左侧选择角色或场景，查看关联剧集、镜头与素材。" />
            </ComicPanel>
          )
        }
      >
        <div className="comic-roles-main">

        {!selection && !loading && (
          <p className="ws-empty">从左侧选择角色或场景，或新建档案。</p>
        )}

        {selection && isCharacter && (
          <div className="comic-form">
            <Field label="角色名称" htmlFor="comic-char-name">
              <input
                id="comic-char-name"
                type="text"
                className="ws-input"
                disabled={archived || saving}
                value={characterDraft.name}
                onChange={(event) => setCharacterDraft({ ...characterDraft, name: event.target.value })}
              />
            </Field>
            <Field label="角色定位" htmlFor="comic-char-role" hint="如：小前锋 / 后卫 / 对手">
              <input
                id="comic-char-role"
                type="text"
                className="ws-input"
                disabled={archived || saving}
                value={characterDraft.role}
                onChange={(event) => setCharacterDraft({ ...characterDraft, role: event.target.value })}
              />
            </Field>
            <Field label="角色设定" htmlFor="comic-char-desc">
              <textarea
                id="comic-char-desc"
                className="ws-textarea"
                rows={4}
                disabled={archived || saving}
                value={characterDraft.description}
                onChange={(event) =>
                  setCharacterDraft({ ...characterDraft, description: event.target.value })
                }
              />
            </Field>
            <ReferenceImageField
              inputId="comic-char-ref"
              value={characterDraft.refImagePath}
              exists={savedCharacter?.refImageExists ?? false}
              saved={
                Boolean(savedCharacter) &&
                savedCharacter?.refImagePath === characterDraft.refImagePath
              }
              disabled={archived || saving}
              picking={pickingRef}
              onPick={() => void pickRefImage("character")}
              onChange={(next) =>
                setCharacterDraft({ ...characterDraft, refImagePath: next })
              }
            />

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
                onClick={() => void saveCharacter()}
              >
                {saving ? "保存中…" : "保存角色"}
              </button>
              <button
                type="button"
                className={`ws-btn ws-btn-danger${deleteArmed ? " is-armed" : ""}`}
                disabled={archived || saving || !selection.id}
                onClick={() => void removeSelected()}
              >
                {deleteArmed ? "再次点击确认删除" : "删除角色"}
              </button>
            </div>
          </div>
        )}

        {selection && !isCharacter && (
          <div className="comic-form">
            <Field label="场景名称" htmlFor="comic-scene-name">
              <input
                id="comic-scene-name"
                type="text"
                className="ws-input"
                disabled={archived || saving}
                value={sceneDraft.name}
                onChange={(event) => setSceneDraft({ ...sceneDraft, name: event.target.value })}
              />
            </Field>
            <Field label="场景设定" htmlFor="comic-scene-desc">
              <textarea
                id="comic-scene-desc"
                className="ws-textarea"
                rows={4}
                disabled={archived || saving}
                value={sceneDraft.description}
                onChange={(event) =>
                  setSceneDraft({ ...sceneDraft, description: event.target.value })
                }
              />
            </Field>
            <ReferenceImageField
              inputId="comic-scene-ref"
              value={sceneDraft.refImagePath}
              exists={savedScene?.refImageExists ?? false}
              saved={Boolean(savedScene) && savedScene?.refImagePath === sceneDraft.refImagePath}
              disabled={archived || saving}
              picking={pickingRef}
              onPick={() => void pickRefImage("scene")}
              onChange={(next) => setSceneDraft({ ...sceneDraft, refImagePath: next })}
            />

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
                onClick={() => void saveScene()}
              >
                {saving ? "保存中…" : "保存场景"}
              </button>
              <button
                type="button"
                className={`ws-btn ws-btn-danger${deleteArmed ? " is-armed" : ""}`}
                disabled={archived || saving || !selection.id}
                onClick={() => void removeSelected()}
              >
                {deleteArmed ? "再次点击确认删除" : "删除场景"}
              </button>
            </div>
          </div>
        )}
        </div>
      </ComicWorkbench>
    </ComicWorkspace>
  );
}
