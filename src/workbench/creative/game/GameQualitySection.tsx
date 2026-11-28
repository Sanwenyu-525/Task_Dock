//! W5a：对象测试用例与只追加运行（对象详情内嵌区）。
//!
//! 边界（docs/game-workspace/25）：
//! - 用例绑定当前对象与可选已批准设计版本；用例修订不覆盖历史运行快照；
//! - 运行只追加，保存执行时的用例快照；构建、证据与修复事项只引用既有事实；
//! - 本区不显示“验收通过”百分比；验收决定在后续工作包汇总，单次运行不冒充最终结论；
//! - 归档项目/对象只读，历史用例与运行保留。

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  History,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  XCircle,
} from "lucide-react";

import Select from "../../../components/ui/Select";
import { errorMessage } from "../../../lib/errors";
import type { WorkspaceItem } from "../../../lib/bridge";
import {
  gameBuildList,
  gameContentTestCaseList,
  gameContentTestCaseSave,
  gameContentTestRunCreate,
  gameContentTestRunList,
} from "./ipc";
import {
  GAME_TEST_RESULTS,
  GAME_TEST_RUN_SOURCES,
  gameTestRunSourceLabel,
  testResultLabel,
  type GameAsset,
  type GameBuild,
  type GameContentDesignVersion,
  type GameContentTestCase,
  type GameContentTestRun,
  type GameTestResult,
  type GameTestRunSource,
} from "./types";
import { itemStatusLabel } from "./common";

export interface GameQualitySectionProps {
  projectId: string;
  objectId: string;
  objectName: string;
  readonly: boolean;
  designVersions: GameContentDesignVersion[];
  items: WorkspaceItem[];
  assets: GameAsset[];
}

interface CaseDraft {
  caseId: string | null;
  revision: number | null;
  title: string;
  precondition: string;
  steps: string;
  expected: string;
  platform: string;
  mandatory: boolean;
  designVersionId: string;
  note: string;
}

interface RunDraft {
  caseId: string;
  buildId: string;
  result: GameTestResult;
  actualResult: string;
  evidenceAssetId: string;
  evidenceTimecode: string;
  source: GameTestRunSource;
  executedBy: string;
  executedAt: string;
  environment: string;
  itemId: string;
  note: string;
}

function localDateTimeValue(): string {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

function emptyCaseDraft(designVersionId: string): CaseDraft {
  return {
    caseId: null,
    revision: null,
    title: "",
    precondition: "",
    steps: "",
    expected: "",
    platform: "",
    mandatory: true,
    designVersionId,
    note: "",
  };
}

function emptyRunDraft(caseId: string, buildId: string): RunDraft {
  return {
    caseId,
    buildId,
    result: "passed",
    actualResult: "",
    evidenceAssetId: "",
    evidenceTimecode: "",
    source: "manual",
    executedBy: "",
    executedAt: localDateTimeValue(),
    environment: "",
    itemId: "",
    note: "",
  };
}

function runTone(result: GameTestResult): "available" | "unknown" | "missing" {
  if (result === "passed") return "available";
  if (result === "failed" || result === "blocked") return "missing";
  return "unknown";
}

function caseDesignVersionLabel(testCase: GameContentTestCase): string {
  if (!testCase.designVersionId) return "未绑定设计版本";
  if (testCase.designVersionNo === null) return "设计版本已失效";
  return `设计 v${testCase.designVersionNo}${
    testCase.designVersionStatus === "approved" ? " · 已批准" : " · 非批准"
  }`;
}

function runTimeLabel(run: GameContentTestRun): string {
  return `${run.executedAt || "未填时间"} · ${testResultLabel(run.result)}`;
}

export default function GameQualitySection({
  projectId,
  objectId,
  objectName,
  readonly,
  designVersions,
  items,
  assets,
}: GameQualitySectionProps) {
  const [cases, setCases] = useState<GameContentTestCase[]>([]);
  const [caseTotal, setCaseTotal] = useState(0);
  const [runs, setRuns] = useState<GameContentTestRun[]>([]);
  const [runTotal, setRunTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [busy, setBusy] = useState(false);

  const [builds, setBuilds] = useState<GameBuild[]>([]);
  const [targetsError, setTargetsError] = useState<string | null>(null);

  const [caseFormOpen, setCaseFormOpen] = useState(false);
  const [caseDraft, setCaseDraft] = useState<CaseDraft>(() => emptyCaseDraft(""));
  const [caseFormError, setCaseFormError] = useState<string | null>(null);

  const [runCaseId, setRunCaseId] = useState<string | null>(null);
  const [runDraft, setRunDraft] = useState<RunDraft | null>(null);
  const [runFormError, setRunFormError] = useState<string | null>(null);

  const [historyCaseId, setHistoryCaseId] = useState<string | null>(null);

  const approvedVersions = useMemo(
    () => designVersions.filter((version) => version.status === "approved"),
    [designVersions],
  );
  const activeItems = useMemo(
    () => items.filter((item) => item.status !== "archived"),
    [items],
  );
  const canWrite = !readonly;

  const loadTargets = useCallback(async () => {
    setTargetsError(null);
    try {
      const result = await gameBuildList(projectId);
      setBuilds(result.builds);
    } catch (err) {
      setTargetsError(errorMessage(err));
    }
  }, [projectId]);

  const loadQuality = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [caseResult, runResult] = await Promise.all([
        gameContentTestCaseList({ projectId, objectId, limit: 200, offset: 0 }),
        gameContentTestRunList({ projectId, objectId, limit: 200, offset: 0 }),
      ]);
      setCases(caseResult.cases);
      setCaseTotal(caseResult.total);
      setRuns(runResult.runs);
      setRunTotal(runResult.total);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [projectId, objectId]);

  useEffect(() => {
    void loadQuality();
  }, [loadQuality, refreshToken]);

  useEffect(() => {
    void loadTargets();
  }, [loadTargets]);

  useEffect(() => {
    setCaseFormOpen(false);
    setCaseFormError(null);
    setRunCaseId(null);
    setRunDraft(null);
    setRunFormError(null);
    setHistoryCaseId(null);
    setNotice(null);
  }, [objectId]);

  const refresh = useCallback(() => setRefreshToken((value) => value + 1), []);

  const latestRuns = useMemo(() => {
    const map = new Map<string, GameContentTestRun>();
    for (const run of runs) {
      const previous = map.get(run.caseId);
      if (
        !previous ||
        run.executedAt > previous.executedAt ||
        (run.executedAt === previous.executedAt && run.createdAt >= previous.createdAt)
      ) {
        map.set(run.caseId, run);
      }
    }
    return map;
  }, [runs]);

  const runsByCase = useMemo(() => {
    const map = new Map<string, GameContentTestRun[]>();
    for (const run of runs) {
      const rows = map.get(run.caseId) ?? [];
      rows.push(run);
      map.set(run.caseId, rows);
    }
    for (const rows of map.values()) {
      rows.sort((left, right) => {
        if (left.executedAt !== right.executedAt) {
          return left.executedAt < right.executedAt ? 1 : -1;
        }
        return left.createdAt < right.createdAt ? 1 : -1;
      });
    }
    return map;
  }, [runs]);

  const openCreateCase = () => {
    setCaseDraft(emptyCaseDraft(approvedVersions[0]?.id ?? ""));
    setCaseFormError(null);
    setRunCaseId(null);
    setRunDraft(null);
    setNotice(null);
    setCaseFormOpen(true);
  };

  const openEditCase = (testCase: GameContentTestCase) => {
    setCaseDraft({
      caseId: testCase.id,
      revision: testCase.revision,
      title: testCase.title,
      precondition: testCase.precondition,
      steps: testCase.steps,
      expected: testCase.expected,
      platform: testCase.platform,
      mandatory: testCase.mandatory,
      designVersionId: testCase.designVersionId ?? "",
      note: testCase.note,
    });
    setCaseFormError(null);
    setRunCaseId(null);
    setRunDraft(null);
    setNotice(null);
    setCaseFormOpen(true);
  };

  const saveCase = async () => {
    if (!caseDraft.title.trim() || !caseDraft.steps.trim() || !caseDraft.expected.trim()) {
      setCaseFormError("用例标题、执行步骤和预期结果不能为空");
      return;
    }
    setBusy(true);
    setCaseFormError(null);
    try {
      await gameContentTestCaseSave({
        projectId,
        objectId,
        caseId: caseDraft.caseId,
        expectedRevision: caseDraft.revision,
        designVersionId: caseDraft.designVersionId || null,
        title: caseDraft.title,
        precondition: caseDraft.precondition,
        steps: caseDraft.steps,
        expected: caseDraft.expected,
        platform: caseDraft.platform,
        mandatory: caseDraft.mandatory,
        note: caseDraft.note,
      });
      setCaseFormOpen(false);
      setNotice(caseDraft.caseId ? "测试用例已更新；历史运行保持原快照" : "测试用例已创建");
      refresh();
    } catch (err) {
      setCaseFormError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const startRun = (testCase: GameContentTestCase) => {
    setCaseFormOpen(false);
    setCaseFormError(null);
    setRunCaseId(testCase.id);
    setRunDraft(emptyRunDraft(testCase.id, builds[0]?.id ?? ""));
    setRunFormError(null);
    setNotice(null);
  };

  const saveRun = async () => {
    if (!runDraft) return;
    if (!runDraft.buildId) {
      setRunFormError("测试运行必须关联已登记构建");
      return;
    }
    if (
      (runDraft.result === "failed" || runDraft.result === "blocked") &&
      !runDraft.actualResult.trim()
    ) {
      setRunFormError("失败或阻塞运行必须填写实际结果");
      return;
    }
    const testCase = cases.find((row) => row.id === runDraft.caseId);
    if (!testCase) {
      setRunFormError("测试用例已不存在，请刷新");
      return;
    }
    setBusy(true);
    setRunFormError(null);
    try {
      await gameContentTestRunCreate({
        projectId,
        objectId,
        caseId: runDraft.caseId,
        expectedCaseRevision: testCase.revision,
        buildId: runDraft.buildId,
        result: runDraft.result,
        actualResult: runDraft.actualResult,
        evidenceAssetId: runDraft.evidenceAssetId || null,
        evidenceTimecode: runDraft.evidenceTimecode,
        source: runDraft.source,
        executedBy: runDraft.executedBy,
        executedAt: runDraft.executedAt,
        environment: runDraft.environment,
        itemId: runDraft.itemId || null,
        note: runDraft.note,
      });
      setRunCaseId(null);
      setRunDraft(null);
      setNotice("测试运行已追加；历史运行不被覆盖");
      refresh();
    } catch (err) {
      setRunFormError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const selectedRunCase = cases.find((row) => row.id === runCaseId) ?? null;

  return (
    <section className="gc-section gc-quality" aria-label="对象测试用例与运行">
      <h4>
        <ClipboardCheck size={14} /> 测试用例与运行
        <span className="gc-muted">
          共 {caseTotal} 个用例 · {runTotal} 次运行
        </span>
        <button
          type="button"
          className="ws-btn ws-btn-quiet"
          aria-label="刷新测试用例与运行"
          onClick={refresh}
          disabled={loading || busy}
        >
          <RefreshCw size={13} /> 刷新
        </button>
      </h4>
      <p className="gc-muted">
        用例绑定「{objectName}」与可选已批准设计版本；运行只追加且保存用例快照。
        本区只记录事实，单次通过不等于最终验收。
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
            <RefreshCw size={13} /> 重试构建
          </button>
        </div>
      ) : null}
      {notice ? (
        <p className="gc-quality-notice" role="status">
          <CheckCircle2 size={13} /> {notice}
        </p>
      ) : null}

      {canWrite ? (
        <div className="gc-quality-toolbar">
          <button
            type="button"
            className="ws-btn ws-btn-primary"
            onClick={openCreateCase}
            disabled={busy || caseFormOpen}
            data-testid="quality-new-case"
          >
            <Plus size={13} /> 新建测试用例
          </button>
          {approvedVersions.length === 0 ? (
            <span className="gc-muted">尚无已批准设计版本；可先创建不绑定版本的用例。</span>
          ) : null}
        </div>
      ) : (
        <p className="gc-muted">项目或对象已归档，测试用例与运行只读。</p>
      )}

      {caseFormOpen && canWrite ? (
        <div className="gc-quality-form" data-testid="quality-case-form">
          <h5>{caseDraft.caseId ? "编辑测试用例" : "新建测试用例"}</h5>
          <div className="gc-quality-form-grid">
            <label className="gc-form-full">
              <span>用例标题 *</span>
              <input
                value={caseDraft.title}
                maxLength={240}
                aria-label="测试用例标题"
                onChange={(event) =>
                  setCaseDraft((prev) => ({ ...prev, title: event.target.value }))
                }
              />
            </label>
            <label className="gc-form-full">
              <span>前置条件</span>
              <textarea
                rows={2}
                value={caseDraft.precondition}
                maxLength={4000}
                aria-label="测试用例前置条件"
                onChange={(event) =>
                  setCaseDraft((prev) => ({ ...prev, precondition: event.target.value }))
                }
              />
            </label>
            <label className="gc-form-full">
              <span>执行步骤 *</span>
              <textarea
                rows={3}
                value={caseDraft.steps}
                maxLength={4000}
                aria-label="测试用例执行步骤"
                onChange={(event) =>
                  setCaseDraft((prev) => ({ ...prev, steps: event.target.value }))
                }
              />
            </label>
            <label className="gc-form-full">
              <span>预期结果 *</span>
              <textarea
                rows={2}
                value={caseDraft.expected}
                maxLength={4000}
                aria-label="测试用例预期结果"
                onChange={(event) =>
                  setCaseDraft((prev) => ({ ...prev, expected: event.target.value }))
                }
              />
            </label>
            <label>
              <span>设计版本</span>
              <Select<string>
                ariaLabel="测试用例设计版本"
                value={caseDraft.designVersionId}
                options={[
                  { value: "", label: "不绑定设计版本" },
                  ...approvedVersions.map((version) => ({
                    value: version.id,
                    label: `v${version.versionNo} · 已批准 · ${version.summary || "无摘要"}`,
                  })),
                ]}
                onChange={(value) =>
                  setCaseDraft((prev) => ({ ...prev, designVersionId: value }))
                }
                size="sm"
                block
              />
            </label>
            <label>
              <span>平台/环境</span>
              <input
                value={caseDraft.platform}
                maxLength={200}
                aria-label="测试用例平台环境"
                placeholder="如 PC / 手柄 / 60fps"
                onChange={(event) =>
                  setCaseDraft((prev) => ({ ...prev, platform: event.target.value }))
                }
              />
            </label>
            <label className="gc-quality-check">
              <input
                type="checkbox"
                checked={caseDraft.mandatory}
                aria-label="标记为强制用例"
                onChange={(event) =>
                  setCaseDraft((prev) => ({ ...prev, mandatory: event.target.checked }))
                }
              />
              <span>强制用例（验收时必须满足）</span>
            </label>
            <label className="gc-form-full">
              <span>用例备注</span>
              <textarea
                rows={2}
                value={caseDraft.note}
                maxLength={2000}
                aria-label="测试用例备注"
                placeholder="适用裁剪理由、边界说明等"
                onChange={(event) =>
                  setCaseDraft((prev) => ({ ...prev, note: event.target.value }))
                }
              />
            </label>
          </div>
          {caseFormError ? (
            <p className="gc-quality-error" role="alert">
              <AlertTriangle size={13} /> {caseFormError}
            </p>
          ) : null}
          <div className="gc-quality-form-actions">
            <button
              type="button"
              className="ws-btn ws-btn-primary"
              onClick={() => void saveCase()}
              disabled={busy}
            >
              {caseDraft.caseId ? "保存修订" : "创建用例"}
            </button>
            <button
              type="button"
              className="ws-btn ws-btn-quiet"
              onClick={() => setCaseFormOpen(false)}
              disabled={busy}
            >
              取消
            </button>
          </div>
        </div>
      ) : null}

      {loading ? (
        <p className="gc-muted" role="status">正在加载测试用例与运行…</p>
      ) : cases.length === 0 ? (
        <p className="gc-empty">暂无测试用例；先从当前对象的关键验收点建立用例。</p>
      ) : (
        <ul className="gc-quality-cases">
          {cases.map((testCase) => {
            const latest = latestRuns.get(testCase.id);
            const caseRuns = runsByCase.get(testCase.id) ?? [];
            const historyOpen = historyCaseId === testCase.id;
            return (
              <li key={testCase.id} data-testid={`quality-case-${testCase.id}`}>
                <div className="gc-quality-case-head">
                  <strong>{testCase.title}</strong>
                  <span className={`gc-quality-chip gc-quality-chip-${testCase.mandatory ? "required" : "optional"}`}>
                    {testCase.mandatory ? "强制" : "可选"}
                  </span>
                  <span className="gc-quality-chip">{caseDesignVersionLabel(testCase)}</span>
                  {latest ? (
                    <span className={`gc-quality-result gc-quality-result-${runTone(latest.result)}`}>
                      {latest.result === "failed" ? <XCircle size={12} /> : <CheckCircle2 size={12} />}
                      {testResultLabel(latest.result)}
                    </span>
                  ) : (
                    <span className="gc-quality-result gc-quality-result-unknown">未运行</span>
                  )}
                </div>
                <p className="gc-quality-meta">
                  {testCase.platform ? `${testCase.platform} · ` : ""}
                  revision {testCase.revision}
                  {latest ? ` · 最近 ${runTimeLabel(latest)}` : " · 尚无运行记录"}
                </p>
                {testCase.precondition ? (
                  <p className="gc-quality-copy">
                    <b>前置：</b>
                    {testCase.precondition}
                  </p>
                ) : null}
                <p className="gc-quality-copy">
                  <b>步骤：</b>
                  {testCase.steps}
                </p>
                <p className="gc-quality-copy">
                  <b>预期：</b>
                  {testCase.expected}
                </p>
                {testCase.note ? (
                  <p className="gc-quality-copy gc-muted">
                    <b>备注：</b>
                    {testCase.note}
                  </p>
                ) : null}

                {canWrite ? (
                  <div className="gc-quality-case-actions">
                    <button
                      type="button"
                      className="ws-btn ws-btn-quiet"
                      onClick={() => startRun(testCase)}
                      disabled={busy || runCaseId === testCase.id || builds.length === 0}
                      aria-label={`记录用例运行：${testCase.title}`}
                    >
                      <Play size={13} /> 记录运行
                    </button>
                    <button
                      type="button"
                      className="ws-btn ws-btn-quiet"
                      onClick={() => openEditCase(testCase)}
                      disabled={busy}
                      aria-label={`编辑测试用例：${testCase.title}`}
                    >
                      <Pencil size={13} /> 编辑
                    </button>
                    <button
                      type="button"
                      className="ws-btn ws-btn-quiet"
                      onClick={() =>
                        setHistoryCaseId(historyOpen ? null : testCase.id)
                      }
                      aria-label={`查看测试用例运行历史：${testCase.title}`}
                    >
                      <History size={13} /> 历史 {caseRuns.length}
                    </button>
                  </div>
                ) : null}

                {canWrite && builds.length === 0 ? (
                  <p className="gc-quality-error">
                    <AlertTriangle size={13} /> 先在工作空间登记构建，才能记录运行。
                  </p>
                ) : null}

                {selectedRunCase?.id === testCase.id && runDraft ? (
                  <div className="gc-quality-run-form" data-testid="quality-run-form">
                    <h5>记录运行 · {testCase.title}</h5>
                    <div className="gc-quality-form-grid">
                      <label>
                        <span>构建 *</span>
                        <Select<string>
                          ariaLabel="测试运行构建"
                          value={runDraft.buildId}
                          options={[
                            { value: "", label: "请选择构建" },
                            ...builds.map((build) => ({
                              value: build.id,
                              label: `${build.target} · ${build.status} · ${build.builtAt}`,
                            })),
                          ]}
                          onChange={(value) =>
                            setRunDraft((prev) => (prev ? { ...prev, buildId: value } : prev))
                          }
                          size="sm"
                          block
                        />
                      </label>
                      <label>
                        <span>结果 *</span>
                        <Select<GameTestResult>
                          ariaLabel="测试运行结果"
                          value={runDraft.result}
                          options={GAME_TEST_RESULTS.map((row) => ({
                            value: row.value,
                            label: row.label,
                          }))}
                          onChange={(value) =>
                            setRunDraft((prev) => (prev ? { ...prev, result: value } : prev))
                          }
                          size="sm"
                          block
                        />
                      </label>
                      <label className="gc-form-full">
                        <span>实际结果 {runDraft.result === "failed" || runDraft.result === "blocked" ? "*" : ""}</span>
                        <textarea
                          rows={2}
                          value={runDraft.actualResult}
                          maxLength={4000}
                          aria-label="测试运行实际结果"
                          onChange={(event) =>
                            setRunDraft((prev) =>
                              prev ? { ...prev, actualResult: event.target.value } : prev,
                            )
                          }
                        />
                      </label>
                      <label>
                        <span>证据资源</span>
                        <Select<string>
                          ariaLabel="测试运行证据资源"
                          value={runDraft.evidenceAssetId}
                          options={[
                            { value: "", label: "不引用资源" },
                            ...assets.map((asset) => ({
                              value: asset.id,
                              label: `${asset.name} · ${asset.pathExists ? "可用" : "文件不可读"}`,
                            })),
                          ]}
                          onChange={(value) =>
                            setRunDraft((prev) =>
                              prev ? { ...prev, evidenceAssetId: value } : prev,
                            )
                          }
                          size="sm"
                          block
                        />
                      </label>
                      <label>
                        <span>证据时间点</span>
                        <input
                          value={runDraft.evidenceTimecode}
                          maxLength={40}
                          aria-label="测试运行证据时间点"
                          placeholder="视频/日志时间点，如 00:42"
                          onChange={(event) =>
                            setRunDraft((prev) =>
                              prev ? { ...prev, evidenceTimecode: event.target.value } : prev,
                            )
                          }
                        />
                      </label>
                      <label>
                        <span>来源</span>
                        <Select<GameTestRunSource>
                          ariaLabel="测试运行来源"
                          value={runDraft.source}
                          options={GAME_TEST_RUN_SOURCES.map((row) => ({
                            value: row.value,
                            label: row.label,
                          }))}
                          onChange={(value) =>
                            setRunDraft((prev) => (prev ? { ...prev, source: value } : prev))
                          }
                          size="sm"
                          block
                        />
                      </label>
                      <label>
                        <span>执行人</span>
                        <input
                          value={runDraft.executedBy}
                          maxLength={120}
                          aria-label="测试运行执行人"
                          onChange={(event) =>
                            setRunDraft((prev) =>
                              prev ? { ...prev, executedBy: event.target.value } : prev,
                            )
                          }
                        />
                      </label>
                      <label>
                        <span>执行时间 *</span>
                        <input
                          type="datetime-local"
                          value={runDraft.executedAt}
                          aria-label="测试运行执行时间"
                          onChange={(event) =>
                            setRunDraft((prev) =>
                              prev ? { ...prev, executedAt: event.target.value } : prev,
                            )
                          }
                        />
                      </label>
                      <label>
                        <span>环境</span>
                        <input
                          value={runDraft.environment}
                          maxLength={200}
                          aria-label="测试运行环境"
                          placeholder="如 PC / 手柄 / 60fps"
                          onChange={(event) =>
                            setRunDraft((prev) =>
                              prev ? { ...prev, environment: event.target.value } : prev,
                            )
                          }
                        />
                      </label>
                      <label>
                        <span>修复/缺陷事项</span>
                        <Select<string>
                          ariaLabel="测试运行关联事项"
                          value={runDraft.itemId}
                          options={[
                            { value: "", label: "不关联事项" },
                            ...activeItems.map((item) => ({
                              value: item.id,
                              label: `${item.title} · ${itemStatusLabel(item.status)}`,
                            })),
                          ]}
                          onChange={(value) =>
                            setRunDraft((prev) => (prev ? { ...prev, itemId: value } : prev))
                          }
                          size="sm"
                          block
                        />
                      </label>
                      <label className="gc-form-full">
                        <span>运行备注</span>
                        <textarea
                          rows={2}
                          value={runDraft.note}
                          maxLength={2000}
                          aria-label="测试运行备注"
                          onChange={(event) =>
                            setRunDraft((prev) =>
                              prev ? { ...prev, note: event.target.value } : prev,
                            )
                          }
                        />
                      </label>
                    </div>
                    {runFormError ? (
                      <p className="gc-quality-error" role="alert">
                        <AlertTriangle size={13} /> {runFormError}
                      </p>
                    ) : null}
                    <div className="gc-quality-form-actions">
                      <button
                        type="button"
                        className="ws-btn ws-btn-primary"
                        onClick={() => void saveRun()}
                        disabled={busy || builds.length === 0}
                      >
                        <Play size={13} /> 保存运行
                      </button>
                      <button
                        type="button"
                        className="ws-btn ws-btn-quiet"
                        onClick={() => {
                          setRunCaseId(null);
                          setRunDraft(null);
                          setRunFormError(null);
                        }}
                        disabled={busy}
                      >
                        取消
                      </button>
                    </div>
                  </div>
                ) : null}

                {historyOpen && caseRuns.length > 0 ? (
                  <ul className="gc-quality-run-history" aria-label={`${testCase.title} 运行历史`}>
                    {caseRuns.map((run) => (
                      <li key={run.id}>
                        <div className="gc-quality-run-head">
                          <span className={`gc-quality-result gc-quality-result-${runTone(run.result)}`}>
                            {run.result === "failed" ? <XCircle size={12} /> : <CheckCircle2 size={12} />}
                            {testResultLabel(run.result)}
                          </span>
                          <span>{run.executedAt || "未填时间"}</span>
                          <span>revision {run.caseRevision}</span>
                          {!run.buildExists ? <span className="gc-quality-warn">构建已失效</span> : null}
                          {run.evidenceAssetStatus === "missing" ? (
                            <span className="gc-quality-warn">证据文件不可读</span>
                          ) : null}
                        </div>
                        <p className="gc-quality-copy">
                          <b>实际：</b>
                          {run.actualResult || "未填写"}
                        </p>
                        <p className="gc-quality-meta">
                          构建 {run.buildTarget || run.buildId}
                          {run.source ? ` · ${gameTestRunSourceLabel(run.source)}` : ""}
                          {run.executedBy ? ` · ${run.executedBy}` : ""}
                          {run.environment ? ` · ${run.environment}` : ""}
                        </p>
                        {run.evidenceAssetName ? (
                          <p className="gc-quality-meta">
                            证据 {run.evidenceAssetName}
                            {run.evidenceTimecode ? ` @ ${run.evidenceTimecode}` : ""}
                          </p>
                        ) : null}
                        {run.itemExists ? (
                          <p className="gc-quality-meta">
                            关联事项 {run.itemTitle}
                            {run.itemStatus ? ` · ${itemStatusLabel(run.itemStatus)}` : ""}
                          </p>
                        ) : run.itemId ? (
                          <p className="gc-quality-warn">关联事项已失效</p>
                        ) : null}
                        {run.note ? <p className="gc-quality-copy gc-muted">{run.note}</p> : null}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      {cases.length > 0 && canWrite ? (
        <p className="gc-muted">
          运行历史只追加；要修改用例定义，请编辑用例后继续追加新运行，旧运行不会被重写。
        </p>
      ) : null}
    </section>
  );
}
