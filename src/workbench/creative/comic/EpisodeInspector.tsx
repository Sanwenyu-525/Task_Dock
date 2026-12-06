//! 剧集检查器：只组合本集速览与制作检查，数据及导航由剧集页面持有。
import type { ReactNode } from "react";
import type { ComicCharacter, ComicEpisode, ComicEpisodeCharacterOverride } from "./types";
import type { EpisodeShotStats } from "./shotStats";
import { getEffectiveEpisodeCharacter } from "./episodeCharacters";
import { ComicEmpty, ComicMetric, ComicPanel } from "./workspaceUI";

interface Props {
  episode: ComicEpisode | null;
  characters: ComicCharacter[];
  stats: EpisodeShotStats | null;
  overrideById: Map<string, ComicEpisodeCharacterOverride>;
  productionCheck?: ReactNode;
  onCharacter?: (characterId: string) => void;
  onShots: () => void;
  onCharacters: () => void;
}

export function EpisodeInspector({
  episode, characters, stats, overrideById, productionCheck, onCharacter, onShots, onCharacters,
}: Props) {
  return (
    episode ? (
      <ComicPanel
        title="本集速览"
        meta="真实剧集与镜头数据"
        className="comic-episodes-inspector"
        bodyClassName="is-flush"
        ariaLabel="本集速览"
      >
        <div className="comic-episode-inspector-pad">
          {productionCheck}
          <div className="comic-episode-inspector-metrics">
            <ComicMetric label="出场角色" value={characters.length} />
            <ComicMetric label="镜头" value={stats?.total ?? 0} />
            <ComicMetric label="完成" value={stats?.done ?? 0} />
          </div>

          <div className="comic-episode-inspector-section">
            <div className="comic-episode-inspector-head">
              <strong>出场角色</strong>
              <span>{characters.length} 人</span>
            </div>
            {characters.length === 0 ? (
              <p className="ws-meta">尚未勾选本集出场角色。</p>
            ) : (
              <ul className="comic-episode-cast-list">
                {characters.map((character) => {
                  const override = overrideById.get(character.id) ?? null;
                  const effective = getEffectiveEpisodeCharacter(character, override);
                  return (
                    <li key={character.id}>
                      <span className="comic-episode-cast-name">
                        {character.name}
                        {override ? <em>本集覆盖</em> : null}
                        {onCharacter ? (
                          <button
                            type="button"
                            className="ws-btn ws-btn-quiet comic-cast-link"
                            aria-label={`查看角色档案：${character.name}`}
                            onClick={() =>
                              onCharacter(character.id)
                            }
                          >
                            档案
                          </button>
                        ) : null}
                      </span>
                      <span className="comic-episode-cast-look">
                        {override
                          ? effective.appearanceLabel
                            ? `覆盖形象：${effective.appearanceLabel}`
                            : "本集形象已调整"
                          : "全局基础形象"}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <div className="comic-episode-inspector-section">
            <div className="comic-episode-inspector-head">
              <strong>镜头进度</strong>
              <span>{stats?.doneRatio ?? 0}%</span>
            </div>
            <div className="comic-stats-bar" aria-hidden="true">
              <span style={{ width: `${stats?.doneRatio ?? 0}%` }} />
            </div>
            <dl className="comic-episode-inspector-facts">
              <div>
                <dt>待办</dt>
                <dd>{stats?.todo ?? 0}</dd>
              </div>
              <div>
                <dt>制作中</dt>
                <dd>{stats?.doing ?? 0}</dd>
              </div>
              <div>
                <dt>阻塞</dt>
                <dd>{stats?.blocked ?? 0}</dd>
              </div>
              <div>
                <dt>完成</dt>
                <dd>{stats?.done ?? 0}</dd>
              </div>
            </dl>
          </div>

          <div className="comic-episode-inspector-actions">
            <button
              type="button"
              className="ws-btn"
              disabled={!episode}
              onClick={onShots}
            >
              查看本集分镜
            </button>
            <button type="button" className="ws-btn" onClick={onCharacters}>
              角色与场景
            </button>
          </div>
        </div>
      </ComicPanel>
    ) : (
      <ComicPanel title="本集速览" meta="选择剧集后显示" bodyClassName="is-flush">
        <ComicEmpty title="未选择剧集" hint="左侧列表选择一集后，这里显示角色与镜头进度。" />
      </ComicPanel>
    )
  );
}
