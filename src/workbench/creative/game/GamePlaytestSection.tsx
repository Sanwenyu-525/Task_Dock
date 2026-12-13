//! W4b：试玩会话与观察（对象详情内嵌区）。
//!
//! 边界（docs/game-workspace/24）：
//! - 会话绑定构建或外部版本；对象级设计版本可空，未绑定不伪装成已绑定；
//! - 观察只追加，状态按 open→triaged→action_linked→resolved/dismissed 流转；
//! - 证据只引用已登记资源，不复制视频/截图；缺失只提示，不删除观察；
//! - 归档项目/对象只读，写入口不渲染。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  Link2,
  Plus,
  RefreshCw,
  XCircle,
} from "lucide-react";

import Select from "../../../components/ui/Select";
import { errorMessage } from "../../../lib/errors";
import type { WorkspaceItem } from "../../../lib/bridge";
import {
  gameBuildList,
  gameContentDesignVersionList,
  gameContentList,
  gameContentPlaytestObservationCreate,
  gameContentPlaytestObservationStatus,
  gameContentPlaytestSessionCreate,
  gameContentPlaytestSessionList,
} from "./ipc";
import {
  GAME_PLAYTEST_CATEGORIES,
  GAME_PLAYTEST_CONFIDENCES,
  GAME_PLAYTEST_STATUSES,
  gameContentDesignStatusLabel,
  gameContentTypeLabel,
  gamePlaytestCategoryLabel,
  gamePlaytestConfidenceLabel,
  gamePlaytestSourceLabel,
  gamePlaytestStatusLabel,
  type GameAsset,
  type GameBuild,
  type GameContentDesignVersion,
  type GameContentObject,
  type GamePlaytestCategory,
  type GamePlaytestConfidence,
  type GamePlaytestObservation,
  type GamePlaytestSession,
  type GamePlaytestStatus,
} from "./types";
import { itemStatusLabel } from "./common";

export interface GamePlaytestSectionProps {
  projectId: string;
  objectId: string;
  objectName: string;
  readonly: boolean;
  designVersions: GameContentDesignVersion[];
  items: WorkspaceItem[];
  assets: GameAsset[];
}

interface SessionDraft {
  objectIds: string[];
  buildId: string;
  externalVersion: string;
  environment: string;
  goal: string;
  participants: string;
  playedAt: string;
  notes: string;
}

interface ObservationDraft {
  description: string;
  expected: string;
  actual: string;
  category: GamePlaytestCategory;
  impactScope: string;
  evidenceAssetId: string;
  evidenceTimecode: string;
  confidence: GamePlaytestConfidence;
}

function localDateTimeValue(): string {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

function emptySessionDraft(objectId: string): SessionDraft {
  return {
    objectIds: [objectId],
    buildId: "",
    externalVersion: "",
    environment: "",
    goal: "",
    participants: "",
    playedAt: localDateTimeValue(),
    notes: "",
  };
}

function emptyObservationDraft(): ObservationDraft {
  return {
    description: "",
    expected: "",
    actual: "",
    category: "feel",
    impactScope: "",
    evidenceAssetId: "",
    evidenceTimecode: "",
    confidence: "medium",
  };
}

function statusTone(status: GamePlaytestStatus): "available" | "unknown" | "missing" {
  if (status === "resolved") return "available";
  if (status === "dismissed") return "missing";
  return "unknown";
}

function observationLine(observation: GamePlaytestObservation): string {
  return [
    gamePlaytestCategoryLabel(observation.category),
    `置信度 ${gamePlaytestConfidenceLabel(observation.confidence)}`,
    observation.createdAt,
  ]
    .filter(Boolean)
    .join(" · ");
}

export default function GamePlaytestSection(props: GamePlaytestSectionProps) {
  return <PlaytestObjectScope key={JSON.stringify([props.projectId, props.objectId])} {...props} />;
}

function PlaytestObjectScope({
  projectId,
  objectId,
  objectName,
  readonly,
  designVersions,
  items,
  assets,
}: GamePlaytestSectionProps) {
  const [sessions, setSessions] = useState<GamePlaytestSession[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [busy, setBusy] = useState(false);

  const [allObjects, setAllObjects] = useState<GameContentObject[]>([]);
  const [builds, setBuilds] = useState<GameBuild[]>([]);
  const [targetsError, setTargetsError] = useState<string | null>(null);
  const [versionsByObject, setVersionsByObject] = useState<
    Record<string, GameContentDesignVersion[]>
  >({});
  const [versionChoices, setVersionChoices] = useState<Record<string, string>>({});
  const [versionLoading, setVersionLoading] = useState<Record<string, boolean>>({});
  const [versionErrors, setVersionErrors] = useState<Record<string, string | undefined>>({});
  const versionRequests = useRef(new Map<string, symbol>());

  useEffect(() => () => { versionRequests.current.clear(); }, []);

  const [sessionFormOpen, setSessionFormOpen] = useState(false);
  const [sessionDraft, setSessionDraft] = useState<SessionDraft>(() =>
    emptySessionDraft(objectId),
  );

  const [observingSessionId, setObservingSessionId] = useState<string | null>(null);
  const [observationDraft, setObservationDraft] = useState<ObservationDraft>(
    emptyObservationDraft,
  );
  const [observationError, setObservationError] = useState<string | null>(null);

  const [actionNotes, setActionNotes] = useState<Record<string, string>>({});
  const [actionItems, setActionItems] = useState<Record<string, string>>({});
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // 当前对象的设计版本由详情页提供；额外对象按选中时懒加载。
  useEffect(() => {
    setVersionsByObject((prev) => ({ ...prev, [objectId]: designVersions }));
    setVersionChoices((prev) => {
      if (prev[objectId] !== undefined) return prev;
      const approved = designVersions.find((version) => version.status === "approved");
      return approved ? { ...prev, [objectId]: approved.id } : prev;
    });
  }, [designVersions, objectId]);

  useEffect(() => {
    setSessionDraft(emptySessionDraft(objectId));
    setSessionFormOpen(false);
    setObservingSessionId(null);
    setObservationError(null);
    setActionNotes({});
    setActionItems({});
    setActionError(null);
  }, [objectId]);

  const loadTargets = useCallback(async () => {
    setTargetsError(null);
    try {
      const [objectResult, buildResult] = await Promise.all([
        gameContentList({ projectId, limit: 200, offset: 0 }),
        gameBuildList(projectId),
      ]);
      setAllObjects(objectResult.objects);
      setBuilds(buildResult.builds);
    } catch (err) {
      setTargetsError(errorMessage(err));
    }
  }, [projectId]);

  const loadSessions = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await gameContentPlaytestSessionList({
        projectId,
        objectId,
        limit: 50,
        offset: 0,
      });
      setSessions(result.sessions);
      setTotal(result.total);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [projectId, objectId]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions, refreshToken]);

  const refresh = useCallback(() => setRefreshToken((value) => value + 1), []);

  const candidates = useMemo(
    () =>
      allObjects.filter(
        (object) =>
          object.lifecycleStatus !== "archived" || object.id === objectId,
      ),
    [allObjects, objectId],
  );

  const activeItems = useMemo(
    () => items.filter((item) => item.status !== "archived"),
    [items],
  );

  const loadVersionsForObject = useCallback(
    async (targetObjectId: string) => {
      if (targetObjectId === objectId && designVersions.length > 0) return;
      if (versionsByObject[targetObjectId] !== undefined || versionRequests.current.has(targetObjectId)) return;
      const request = Symbol();
      versionRequests.current.set(targetObjectId, request);
      setVersionErrors((prev) => ({ ...prev, [targetObjectId]: undefined }));
      setVersionLoading((prev) => ({ ...prev, [targetObjectId]: true }));
      try {
        const result = await gameContentDesignVersionList({
          projectId,
          objectId: targetObjectId,
          limit: 100,
          offset: 0,
        });
        if (versionRequests.current.get(targetObjectId) !== request) return;
        setVersionsByObject((prev) => ({ ...prev, [targetObjectId]: result.versions }));
        setVersionChoices((prev) => {
          if (prev[targetObjectId] !== undefined) return prev;
          const approved = result.versions.find((version) => version.status === "approved");
          return approved ? { ...prev, [targetObjectId]: approved.id } : prev;
        });
      } catch (err) {
        if (versionRequests.current.get(targetObjectId) === request) {
          setVersionErrors((prev) => ({ ...prev, [targetObjectId]: errorMessage(err) }));
        }
      } finally {
        if (versionRequests.current.get(targetObjectId) === request) {
          versionRequests.current.delete(targetObjectId);
          setVersionLoading((prev) => ({ ...prev, [targetObjectId]: false }));
        }
      }
    },
    [designVersions.length, objectId, projectId, versionsByObject],
  );

  const toggleSessionObject = (targetObjectId: string) => {
    if (targetObjectId === objectId) return;
    setSessionDraft((prev) => {
      const selected = prev.objectIds.includes(targetObjectId);
      return {
        ...prev,
        objectIds: selected
          ? prev.objectIds.filter((id) => id !== targetObjectId)
          : [...prev.objectIds, targetObjectId],
      };
    });
    if (!sessionDraft.objectIds.includes(targetObjectId)) {
      void loadVersionsForObject(targetObjectId);
    }
  };

  const openSessionForm = () => {
    setSessionDraft(emptySessionDraft(objectId));
    setNotice(null);
    setSessionFormOpen(true);
    void loadTargets();
    void loadVersionsForObject(objectId);
  };

  const handleCreateSession = async () => {
    if (sessionDraft.objectIds.length === 0) {
      setError("请至少选择一个关联对象");
      return;
    }
    if (!sessionDraft.buildId.trim() && !sessionDraft.externalVersion.trim()) {
      setError("请选择构建或填写外部版本");
      return;
    }
    if (!sessionDraft.playedAt.trim()) {
      setError("请填写试玩时间");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const session = await gameContentPlaytestSessionCreate({
        projectId,
        objectLinks: sessionDraft.objectIds.map((id) => ({
          objectId: id,
          designVersionId: versionChoices[id] || null,
        })),
        buildId: sessionDraft.buildId || null,
        externalVersion: sessionDraft.externalVersion.trim() || null,
        environment: sessionDraft.environment.trim() || null,
        goal: sessionDraft.goal.trim() || null,
        participants: sessionDraft.participants.trim() || null,
        playedAt: sessionDraft.playedAt,
        source: "manual",
        notes: sessionDraft.notes.trim() || null,
      });
      setSessionFormOpen(false);
      setNotice(`已记录 ${session.playedAt} 的试玩会话。`);
      refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const startObservation = (sessionId: string) => {
    setObservingSessionId(sessionId);
    setObservationDraft(emptyObservationDraft());
    setObservationError(null);
    setNotice(null);
  };

  const handleCreateObservation = async (session: GamePlaytestSession) => {
    if (!observationDraft.description.trim()) {
      setObservationError("请填写观察描述");
      return;
    }
    setBusy(true);
    setObservationError(null);
    try {
      const observation = await gameContentPlaytestObservationCreate({
        projectId,
        sessionId: session.id,
        objectId,
        description: observationDraft.description.trim(),
        expected: observationDraft.expected.trim() || null,
        actual: observationDraft.actual.trim() || null,
        category: observationDraft.category,
        impactScope: observationDraft.impactScope.trim() || null,
        evidenceAssetId: observationDraft.evidenceAssetId || null,
        evidenceTimecode: observationDraft.evidenceTimecode.trim() || null,
        confidence: observationDraft.confidence,
      });
      setObservingSessionId(null);
      setNotice(
        `已追加观察：${gamePlaytestCategoryLabel(observation.category)}。复测不覆盖旧记录。`,
      );
      refresh();
    } catch (err) {
      setObservationError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleStatus = async (
    observation: GamePlaytestObservation,
    status: GamePlaytestStatus,
  ) => {
    const note = (actionNotes[observation.id] ?? "").trim();
    const itemId = actionItems[observation.id] ?? "";
    if ((status === "resolved" || status === "dismissed") && !note) {
      setActionError(
        status === "resolved" ? "解决观察必须填写处理说明" : "忽略观察必须填写理由",
      );
      return;
    }
    if (status === "action_linked" && !itemId) {
      setActionError("关联事项时必须选择事项");
      return;
    }
    setActionBusy(observation.id);
    setActionError(null);
    try {
      await gameContentPlaytestObservationStatus({
        projectId,
        observationId: observation.id,
        expectedRevision: observation.revision,
        status,
        note: note || null,
        itemId: status === "action_linked" ? itemId : null,
      });
      setNotice(`观察已更新为「${gamePlaytestStatusLabel(status)}」。`);
      refresh();
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setActionBusy(null);
    }
  };

  const canWrite = !readonly;

  return (
    <section
      className="gc-section"
      aria-label="试玩反馈"
      data-testid="game-playtest-section"
    >
      <h4>
        <ClipboardList size={14} /> 试玩反馈
        <span className="gc-muted">当前对象 {total} 个会话</span>
        <button
          type="button"
          className="ws-btn ws-btn-quiet"
          aria-label="刷新试玩反馈"
          onClick={refresh}
          disabled={loading || busy}
        >
          <RefreshCw size={13} /> 刷新
        </button>
      </h4>
      <p className="gc-muted">
        会话绑定构建或外部版本；每个对象可绑定当时的设计版本。观察只追加，复测不覆盖旧记录。
      </p>

      {error ? (
        <div className="gc-alert" role="alert">
          <AlertTriangle size={14} />
          <span>{error}</span>
          <button type="button" className="ws-btn ws-btn-quiet" onClick={refresh}>
            <RefreshCw size={13} /> 重试
          </button>
        </div>
      ) : null}
      {targetsError ? (
        <div className="gc-alert" role="alert">
          <AlertTriangle size={14} />
          <span>{targetsError}</span>
          <button type="button" className="ws-btn ws-btn-quiet" onClick={() => void loadTargets()}>
            <RefreshCw size={13} /> 重试
          </button>
        </div>
      ) : null}

      {canWrite ? (
        <div className="gc-playtest-toolbar">
          <button
            type="button"
            className="ws-btn ws-btn-primary"
            onClick={openSessionForm}
            disabled={busy || sessionFormOpen}
            data-testid="playtest-new-session"
          >
            <Plus size={13} /> 记录一轮试玩
          </button>
        </div>
      ) : (
        <p className="gc-muted">项目或对象已归档，试玩反馈只读。</p>
      )}

      {sessionFormOpen && canWrite ? (
        <div className="gc-playtest-form" data-testid="playtest-session-form">
          <div className="gc-playtest-form-grid">
            <label>
              <span>关联对象（当前对象必选）</span>
              <div className="gc-playtest-objects">
                {candidates.map((object) => {
                  const checked = sessionDraft.objectIds.includes(object.id);
                  return (
                    <label key={object.id} className="gc-playtest-check">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={object.id === objectId}
                        aria-label={`关联对象 ${object.name}`}
                        onChange={() => toggleSessionObject(object.id)}
                      />
                      <span>
                        {object.name}
                        <small>
                          {gameContentTypeLabel(object.objectType)}
                          {object.lifecycleStatus === "archived" ? " · 已归档" : ""}
                        </small>
                      </span>
                    </label>
                  );
                })}
              </div>
            </label>
            <label>
              <span>构建</span>
              <Select<string>
                ariaLabel="试玩关联构建"
                value={sessionDraft.buildId || ""}
                options={[
                  { value: "", label: "不使用构建（仅外部版本）" },
                  ...builds.map((build) => ({
                    value: build.id,
                    label: `${build.target} · ${build.status} · ${build.builtAt}`,
                  })),
                ]}
                onChange={(value) =>
                  setSessionDraft((prev) => ({ ...prev, buildId: value }))
                }
                size="sm"
                block
              />
            </label>
            <label>
              <span>外部版本</span>
              <input
                value={sessionDraft.externalVersion}
                maxLength={120}
                aria-label="试玩外部版本"
                placeholder="如 itch.io 构建号、内部包版本"
                onChange={(event) =>
                  setSessionDraft((prev) => ({
                    ...prev,
                    externalVersion: event.target.value,
                  }))
                }
              />
            </label>
            <label>
              <span>试玩时间</span>
              <input
                type="datetime-local"
                value={sessionDraft.playedAt}
                aria-label="试玩时间"
                onChange={(event) =>
                  setSessionDraft((prev) => ({ ...prev, playedAt: event.target.value }))
                }
              />
            </label>
            <label>
              <span>环境</span>
              <input
                value={sessionDraft.environment}
                maxLength={200}
                aria-label="试玩环境"
                placeholder="如 PC / 手柄 / 60fps / 内测包"
                onChange={(event) =>
                  setSessionDraft((prev) => ({
                    ...prev,
                    environment: event.target.value,
                  }))
                }
              />
            </label>
            <label>
              <span>试玩目标</span>
              <input
                value={sessionDraft.goal}
                maxLength={500}
                aria-label="试玩目标"
                placeholder="本轮想验证什么"
                onChange={(event) =>
                  setSessionDraft((prev) => ({ ...prev, goal: event.target.value }))
                }
              />
            </label>
            <label>
              <span>参与者</span>
              <input
                value={sessionDraft.participants}
                maxLength={200}
                aria-label="试玩参与者"
                placeholder="如 3 名首测玩家"
                onChange={(event) =>
                  setSessionDraft((prev) => ({
                    ...prev,
                    participants: event.target.value,
                  }))
                }
              />
            </label>
            <label className="gc-form-full">
              <span>会话备注</span>
              <textarea
                value={sessionDraft.notes}
                rows={2}
                maxLength={2000}
                aria-label="试玩会话备注"
                onChange={(event) =>
                  setSessionDraft((prev) => ({ ...prev, notes: event.target.value }))
                }
              />
            </label>
          </div>

          {sessionDraft.objectIds.length > 0 ? (
            <div className="gc-playtest-version-bindings" aria-label="对象设计版本绑定">
              {sessionDraft.objectIds.map((targetId) => {
                const object = candidates.find((row) => row.id === targetId);
                const versions = versionsByObject[targetId] ?? [];
                const versionBusy = versionLoading[targetId];
                const versionError = versionErrors[targetId];
                return (
                  <div key={targetId} className="gc-playtest-version-row">
                    <span>{object?.name ?? targetId}</span>
                    {versionBusy ? (
                      <span className="gc-muted">读取设计版本…</span>
                    ) : (
                      <Select<string>
                        ariaLabel={`${object?.name ?? targetId} 设计版本`}
                        value={versionChoices[targetId] ?? ""}
                        options={[
                          { value: "", label: "不绑定设计版本" },
                          ...versions.map((version) => ({
                            value: version.id,
                            label: `v${version.versionNo} · ${gameContentDesignStatusLabel(version.status)}`,
                          })),
                        ]}
                        onChange={(value) =>
                          setVersionChoices((prev) => ({ ...prev, [targetId]: value }))
                        }
                        size="sm"
                      />
                    )}
                    {versionError && <div className="gc-alert" role="alert">
                      <span>读取设计版本失败：{versionError}</span>
                      <button type="button" className="ws-btn ws-btn-quiet" disabled={busy}
                        aria-label={`重试读取 ${object?.name ?? targetId} 设计版本`}
                        onClick={() => void loadVersionsForObject(targetId)}>
                        <RefreshCw size={13} /> 重试
                      </button>
                    </div>}
                  </div>
                );
              })}
            </div>
          ) : null}

          <div className="gc-playtest-form-actions">
            <button
              type="button"
              className="ws-btn ws-btn-primary"
              onClick={() => void handleCreateSession()}
              disabled={busy}
            >
              {busy ? "保存中…" : "保存会话"}
            </button>
            <button
              type="button"
              className="ws-btn"
              onClick={() => setSessionFormOpen(false)}
              disabled={busy}
            >
              取消
            </button>
          </div>
        </div>
      ) : null}

      {loading ? (
        <p className="gc-muted" role="status">
          正在读取试玩会话…
        </p>
      ) : sessions.length === 0 ? (
        <p className="gc-muted">
          还没有试玩记录；先记录一轮，再用观察记录手感、难度、缺陷与复测结论。
        </p>
      ) : (
        <ul className="gc-playtest-sessions" aria-label="试玩会话列表" data-testid="playtest-session-list">
          {sessions.map((session) => {
            const statusCounts = session.observations.reduce<Record<string, number>>(
              (acc, observation) => {
                acc[observation.status] = (acc[observation.status] ?? 0) + 1;
                return acc;
              },
              {},
            );
            const versionText = session.objects
              .map((object) => {
                if (!object.designVersionId) return `${object.name}（未绑定版本）`;
                return `${object.name}（v${object.designVersionNo ?? "?"}${
                  object.designVersionStatus
                    ? ` · ${gameContentDesignStatusLabel(object.designVersionStatus)}`
                    : ""
                }）`;
              })
              .join("、");
            return (
              <li key={session.id} data-testid="playtest-session">
                <div className="gc-playtest-session-head">
                  <span className="gc-type">
                    {session.buildTarget
                      ? `构建 · ${session.buildTarget}${
                          session.externalVersion
                            ? ` · 外部 ${session.externalVersion}`
                            : ""
                        }`
                      : `外部 · ${session.externalVersion}`}
                  </span>
                  <strong>{session.playedAt}</strong>
                  <span className="gc-muted">
                    {gamePlaytestSourceLabel(session.source)}
                    {session.environment ? ` · ${session.environment}` : ""}
                  </span>
                  <span className="gc-badge gc-impl-status" data-status="unknown">
                    {session.observations.length} 条观察
                  </span>
                </div>
                <p className="gc-muted">
                  对象：{versionText || "未关联对象"}
                  {session.participants ? ` · 参与者：${session.participants}` : ""}
                </p>
                {session.goal ? <p className="gc-muted">目标：{session.goal}</p> : null}
                {session.notes ? <p className="gc-muted">备注：{session.notes}</p> : null}
                {Object.keys(statusCounts).length > 0 ? (
                  <div className="gc-playtest-counts">
                    {GAME_PLAYTEST_STATUSES.map((row) =>
                      statusCounts[row.value] ? (
                        <span key={row.value}>
                          {row.label} {statusCounts[row.value]}
                        </span>
                      ) : null,
                    )}
                  </div>
                ) : null}

                {canWrite ? (
                  <div className="gc-playtest-observation-actions">
                    {observingSessionId === session.id ? null : (
                      <button
                        type="button"
                        className="ws-btn ws-btn-quiet"
                        aria-label={`为 ${session.playedAt} 会话添加观察`}
                        onClick={() => startObservation(session.id)}
                        disabled={busy}
                        data-testid="playtest-add-observation"
                      >
                        <Plus size={13} /> 添加观察
                      </button>
                    )}
                    {session.objects.some((object) => object.objectId === objectId) ? null : (
                      <span className="gc-muted">当前对象未关联本会话</span>
                    )}
                  </div>
                ) : null}

                {observingSessionId === session.id && canWrite ? (
                  <div className="gc-playtest-form" data-testid="playtest-observation-form">
                    <div className="gc-playtest-form-grid">
                      <label className="gc-form-full">
                        <span>观察描述（绑定当前对象）</span>
                        <textarea
                          value={observationDraft.description}
                          rows={2}
                          maxLength={2000}
                          aria-label="观察描述"
                          placeholder="实际看到/听到/感受到的现象"
                          onChange={(event) =>
                            setObservationDraft((prev) => ({
                              ...prev,
                              description: event.target.value,
                            }))
                          }
                        />
                      </label>
                      <label>
                        <span>期望表现</span>
                        <textarea
                          value={observationDraft.expected}
                          rows={2}
                          maxLength={1000}
                          aria-label="观察期望表现"
                          onChange={(event) =>
                            setObservationDraft((prev) => ({
                              ...prev,
                              expected: event.target.value,
                            }))
                          }
                        />
                      </label>
                      <label>
                        <span>实际表现</span>
                        <textarea
                          value={observationDraft.actual}
                          rows={2}
                          maxLength={1000}
                          aria-label="观察实际表现"
                          onChange={(event) =>
                            setObservationDraft((prev) => ({
                              ...prev,
                              actual: event.target.value,
                            }))
                          }
                        />
                      </label>
                      <label>
                        <span>类别</span>
                        <Select<string>
                          ariaLabel="观察类别"
                          value={observationDraft.category}
                          options={GAME_PLAYTEST_CATEGORIES.map((row) => ({
                            value: row.value,
                            label: row.label,
                          }))}
                          onChange={(value) =>
                            setObservationDraft((prev) => ({
                              ...prev,
                              category: value as GamePlaytestCategory,
                            }))
                          }
                          size="sm"
                          block
                        />
                      </label>
                      <label>
                        <span>置信度</span>
                        <Select<string>
                          ariaLabel="观察置信度"
                          value={observationDraft.confidence}
                          options={GAME_PLAYTEST_CONFIDENCES.map((row) => ({
                            value: row.value,
                            label: row.label,
                          }))}
                          onChange={(value) =>
                            setObservationDraft((prev) => ({
                              ...prev,
                              confidence: value as GamePlaytestConfidence,
                            }))
                          }
                          size="sm"
                          block
                        />
                      </label>
                      <label>
                        <span>影响范围</span>
                        <input
                          value={observationDraft.impactScope}
                          maxLength={200}
                          aria-label="观察影响范围"
                          placeholder="如全部关卡 / 仅 Boss 战"
                          onChange={(event) =>
                            setObservationDraft((prev) => ({
                              ...prev,
                              impactScope: event.target.value,
                            }))
                          }
                        />
                      </label>
                      <label>
                        <span>证据资源</span>
                        <Select<string>
                          ariaLabel="观察证据资源"
                          value={observationDraft.evidenceAssetId}
                          options={[
                            { value: "", label: "不附证据" },
                            ...assets.map((asset) => ({
                              value: asset.id,
                              label: `${asset.name}${asset.pathExists ? "" : "（文件缺失）"}`,
                            })),
                          ]}
                          onChange={(value) =>
                            setObservationDraft((prev) => ({
                              ...prev,
                              evidenceAssetId: value,
                            }))
                          }
                          size="sm"
                          block
                        />
                      </label>
                      <label>
                        <span>证据时间点</span>
                        <input
                          value={observationDraft.evidenceTimecode}
                          maxLength={40}
                          aria-label="证据时间点"
                          placeholder="如 00:42 / 第 3 回合"
                          onChange={(event) =>
                            setObservationDraft((prev) => ({
                              ...prev,
                              evidenceTimecode: event.target.value,
                            }))
                          }
                        />
                      </label>
                    </div>
                    {observationError ? (
                      <p className="gc-alert" role="alert">
                        <AlertTriangle size={13} /> {observationError}
                      </p>
                    ) : null}
                    <div className="gc-playtest-form-actions">
                      <button
                        type="button"
                        className="ws-btn ws-btn-primary"
                        onClick={() => void handleCreateObservation(session)}
                        disabled={busy}
                      >
                        {busy ? "保存中…" : "追加观察"}
                      </button>
                      <button
                        type="button"
                        className="ws-btn"
                        onClick={() => setObservingSessionId(null)}
                        disabled={busy}
                      >
                        取消
                      </button>
                    </div>
                  </div>
                ) : null}

                {session.observations.length === 0 ? (
                  <p className="gc-muted">本轮还没有针对「{objectName}」的观察。</p>
                ) : (
                  <ul className="gc-playtest-observations" aria-label="试玩观察列表">
                    {session.observations.map((observation) => (
                      <li
                        key={observation.id}
                        data-testid="playtest-observation"
                        data-status={observation.status}
                      >
                        <div className="gc-playtest-observation-head">
                          <span
                            className="gc-badge gc-impl-status"
                            data-status={statusTone(observation.status)}
                          >
                            {gamePlaytestStatusLabel(observation.status)}
                          </span>
                          <strong>{gamePlaytestCategoryLabel(observation.category)}</strong>
                          <span className="gc-muted">{observationLine(observation)}</span>
                        </div>
                        <p>{observation.description}</p>
                        {observation.expected || observation.actual || observation.impactScope ? (
                          <div className="gc-playtest-observation-grid">
                            {observation.expected ? (
                              <span>
                                <small>期望</small>
                                {observation.expected}
                              </span>
                            ) : null}
                            {observation.actual ? (
                              <span>
                                <small>实际</small>
                                {observation.actual}
                              </span>
                            ) : null}
                            {observation.impactScope ? (
                              <span>
                                <small>影响</small>
                                {observation.impactScope}
                              </span>
                            ) : null}
                          </div>
                        ) : null}
                        {observation.evidenceAssetId ? (
                          <p className="gc-muted">
                            证据：{observation.evidenceAssetName || "资源缺失"}
                            {observation.evidenceTimecode
                              ? ` · ${observation.evidenceTimecode}`
                              : ""}
                            {observation.evidenceAssetStatus === "missing" ? (
                              <span className="gc-playtest-warn"> · 文件不可读</span>
                            ) : null}
                          </p>
                        ) : null}
                        {observation.itemId ? (
                          <p className="gc-muted">
                            <Link2 size={12} /> 事项：{observation.itemTitle || observation.itemId}
                            {observation.itemStatus
                              ? ` · ${itemStatusLabel(observation.itemStatus)}`
                              : ""}
                          </p>
                        ) : null}
                        {observation.note ? (
                          <p className="gc-muted">处理说明：{observation.note}</p>
                        ) : null}

                        {canWrite &&
                        observation.status !== "resolved" &&
                        observation.status !== "dismissed" ? (
                          <div className="gc-playtest-observation-controls">
                            <input
                              value={actionNotes[observation.id] ?? ""}
                              maxLength={2000}
                              aria-label={`观察处理说明 ${observation.description.slice(0, 12)}`}
                              placeholder="处理说明（解决/忽略必填）"
                              onChange={(event) =>
                                setActionNotes((prev) => ({
                                  ...prev,
                                  [observation.id]: event.target.value,
                                }))
                              }
                            />
                            {observation.status === "triaged" ? (
                              <>
                                <Select<string>
                                  ariaLabel="观察关联事项"
                                  value={actionItems[observation.id] ?? ""}
                                  options={[
                                    { value: "", label: "选择事项" },
                                    ...activeItems.map((item) => ({
                                      value: item.id,
                                      label: `${item.title} · ${itemStatusLabel(item.status)}`,
                                    })),
                                  ]}
                                  onChange={(value) =>
                                    setActionItems((prev) => ({
                                      ...prev,
                                      [observation.id]: value,
                                    }))
                                  }
                                  size="sm"
                                />
                                <button
                                  type="button"
                                  className="ws-btn ws-btn-quiet"
                                  aria-label="关联观察事项"
                                  onClick={() => void handleStatus(observation, "action_linked")}
                                  disabled={actionBusy === observation.id}
                                >
                                  <Link2 size={13} /> 关联事项
                                </button>
                              </>
                            ) : null}
                            {observation.status === "open" ? (
                              <button
                                type="button"
                                className="ws-btn ws-btn-quiet"
                                aria-label="分诊观察"
                                onClick={() => void handleStatus(observation, "triaged")}
                                disabled={actionBusy === observation.id}
                              >
                                <CheckCircle2 size={13} /> 分诊
                              </button>
                            ) : null}
                            {observation.status === "triaged" ||
                            observation.status === "action_linked" ? (
                              <button
                                type="button"
                                className="ws-btn ws-btn-quiet"
                                aria-label="解决观察"
                                onClick={() => void handleStatus(observation, "resolved")}
                                disabled={actionBusy === observation.id}
                              >
                                <CheckCircle2 size={13} /> 解决
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className="ws-btn ws-btn-quiet"
                              aria-label="忽略观察"
                              onClick={() => void handleStatus(observation, "dismissed")}
                              disabled={actionBusy === observation.id}
                            >
                              <XCircle size={13} /> 忽略
                            </button>
                          </div>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {actionError ? (
        <div className="gc-alert" role="alert">
          <AlertTriangle size={14} /> {actionError}
        </div>
      ) : null}
      {notice ? (
        <p className="gc-muted" role="status" data-testid="playtest-notice">
          {notice}
        </p>
      ) : null}
      <p className="gc-muted">
        观察状态：待分诊 → 已分诊 → 已关联动作 / 已解决 / 已忽略；复测追加新观察，旧记录不覆盖。
      </p>
    </section>
  );
}
