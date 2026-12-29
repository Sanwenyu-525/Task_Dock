//! 仓库与风险（2026-11-28 按效果图重构）。
//!
//! 数据来源只读：`dws_git_risk_probe`（分支 / HEAD / 脏计数 / 逐文件 porcelain 状态 /
//! 风险标记 / 本机探测留痕）。本页不写 Git、不建 clone、不触发任何命令。
//!
//! 口径说明（与效果图的差异，均为模型/接口缺失，不用假数据凑）：
//! - 已暂存 / 未暂存 / 未跟踪由 porcelain 两位状态码（X=暂存区、Y=工作区）推导，真实。
//! - 提交历史、`git diff` 文本、upstream 领先 / 落后、worktree 清单没有对应数据：
//!   不渲染伪造的提交号、行数或 diff，也不摆永远点不动的入口。
//! - 安全检查（密钥泄漏 / 依赖漏洞 / 许可证）由独立工具承担，本页不提供运行入口。

import { createPortal } from "react-dom";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  FileDiff,
  FileText,
  FolderGit2,
  GitBranch,
  History,
  Info,
  Layers,
  RefreshCw,
  ScanLine,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import type { CreativeModuleProps } from "../types";
import { errorMessage } from "../../../lib/errors";
import Spinner from "../../../components/ui/Spinner";
import LoadingState from "../../../components/ui/LoadingState";
import SectionTabs, { type SectionTabItem } from "../../../components/ui/SectionTabs";
import { dwsGitRiskProbe, dwsRevealPath } from "./ipc";
import { bucketFiles, GitChangedFiles, statusLetter, statusToneClass } from "./GitChangedFiles";
import type { DwsProbeSnapshot, DwsRiskFlag, DwsRepoRisk } from "./types";
import { D1Card, D1Chip, D1Empty, D1Note, relativeTime } from "./ui";
import { DevModuleHead } from "./DevModuleHead";
import "./d1.css";
import "./gitRisk.css";

type TabKey = "files" | "branch";
const GIT_VIEW_TABS: readonly SectionTabItem<TabKey>[] = [
  { id: "files", label: "变更文件", icon: FileDiff },
  { id: "branch", label: "分支与 Worktree", icon: GitBranch },
];

const SEVERITY_LABEL: Record<string, string> = {
  blocker: "阻断",
  high: "高",
  medium: "中",
  low: "低",
  info: "提示",
  unknown: "未知",
};

type RiskBucket = "all" | "blocker" | "high" | "medium" | "low" | "info" | "unknown";

function riskBucket(severity: string | undefined): Exclude<RiskBucket, "all"> {
  return severity && severity in SEVERITY_LABEL ? (severity as Exclude<RiskBucket, "all">) : "unknown";
}

/** 探测降级原因：与 DevGitStatus 一一对应，不把「非仓库」写成「没有改动」。 */
function degradeReason(status: string | undefined, exists: boolean | undefined): string {
  if (exists === false) return "目录失效";
  if (status === "not_a_repo") return "非 Git 目录";
  if (status === "git_unavailable") return "Git 不可用";
  if (status === "path_missing") return "目录失效";
  return "未读取";
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString();
}

/** 关联身份和真实根路径共同标识仓库，探测数组的位置不是身份。 */
function repoKey(repo: DwsRepoRisk): string {
  return JSON.stringify([repo.devProjectId, repo.rootPath]);
}

function riskRows(risks: DwsRiskFlag[]) {
  return risks.map((flag, index) => {
    const bucket = riskBucket(flag.severity);
    return {
      id: `${flag.code}:${index}`,
      bucket,
      level: bucket === "blocker" || bucket === "high" ? "high" : bucket === "medium" ? "medium" : "low",
      severity: SEVERITY_LABEL[bucket] ?? bucket,
      title: flag.message,
      code: flag.code,
      files: flag.files,
    };
  });
}

function ProbeHistory({ history }: { history: readonly DwsProbeSnapshot[] }) {
  const groups: [DwsProbeSnapshot, ...DwsProbeSnapshot[]][] = [];
  for (const snapshot of history) {
    const group = groups[groups.length - 1];
    const previous = group?.[0];
    if (group && previous &&
      previous.gitStatus === snapshot.gitStatus && previous.branch === snapshot.branch &&
      previous.headSha === snapshot.headSha && previous.dirtyCount === snapshot.dirtyCount &&
      previous.repoCount === snapshot.repoCount && previous.truncated === snapshot.truncated) {
      group.push(snapshot);
    } else {
      groups.push([snapshot]);
    }
  }

  return <>
    {groups.length === 0 ? <D1Empty>还没有本机探测快照。</D1Empty> :
      <div className="d1-git-scroll" role="region" aria-label="探测记录" tabIndex={0}>
        <ul className="d1-git-unlinked-history" aria-label="探测快照列表">
          {groups.map((group) => {
            const snap = group[0];
            const read = snap.gitStatus === "ok";
            const meta = <>
              {snap.repoCount === 0 ? <span className="d1-git-snapshot-source">未关联仓库</span> : <>
                <span className="d1-git-snapshot-source">
                  <D1Chip tone={read ? "info" : "neutral"} size="sm" icon={ScanLine}>
                    {read ? "已读取" : degradeReason(snap.gitStatus, undefined)}
                  </D1Chip>
                  {read && <span><GitBranch size={14} aria-hidden="true" /> {snap.branch ?? "分支未读取"}</span>}
                  {read && snap.headSha && <code title={snap.headSha}>{snap.headSha.slice(0, 7)}</code>}
                </span>
                <span className="d1-git-snapshot-facts">
                  <span><FileDiff size={14} aria-hidden="true" /> {read && snap.dirtyCount !== null ? "改动 " + snap.dirtyCount : "改动未读取"}</span>
                  {snap.truncated && <D1Chip tone="warning" size="sm">改动已截断</D1Chip>}
                  <span><FolderGit2 size={14} aria-hidden="true" /> 收录仓库 {snap.repoCount} 个</span>
                </span>
              </>}
            </>;
            const time = <time className="d1-commit-time" dateTime={snap.probedAt} title={snap.probedAt}>{relativeTime(snap.probedAt)}</time>;
            return <li className="d1-git-unlinked-snapshot" key={snap.id}>
              {group.length > 1 ? (
                <details className="d1-git-snapshot-repeats">
                  <summary className="d1-git-snapshot-summary">
                    {meta}
                    <span className="d1-git-snapshot-toggle">
                      <span className="d1-git-snapshot-disclosure-icon" aria-hidden="true"><ChevronRight size={14} /></span>
                      <span>连续 {group.length} 次摘要相同 · 查看各次时间</span>
                    </span>
                    {time}
                  </summary>
                  <ol aria-label="各次探测时间">
                    {group.map(({ id, probedAt }) => {
                      const date = new Date(probedAt);
                      return <li key={id}><time dateTime={probedAt} title={probedAt}>
                        {Number.isNaN(date.getTime()) ? probedAt : date.toLocaleString()}
                      </time></li>;
                    })}
                  </ol>
                </details>
              ) : <>{meta}{time}</>}
            </li>;
          })}
        </ul>
      </div>}
    <p className="d1-git-snapshot-note">
      只反映本机当次探测，不跨机同步，也不作为验收依据。摘要相同不代表逐文件改动相同，尤其是改动被截断时。
    </p>
  </>;
}

type RepoRiskPanelProps = CreativeModuleProps & { onLinkDevProject?: () => void };

export default function RepoRiskPanel(props: RepoRiskPanelProps) {
  // 未关联时以工作目录做临时只读探测。关联身份或工作目录变化时，文件详情、
  // 风险和打开目录动作均属于新的探测范围；同一项目 ID 也不能复用旧仓库状态。
  const scope = JSON.stringify([props.projectId, props.devProjectId, props.rootPath]);
  return <RepoRiskPanelContent key={scope} {...props} />;
}

function RepoRiskPanelContent({
  projectId,
  projectName,
  archived,
  onNotice,
  devProjectId,
  onOpenDevWorkbench,
  switchModule,
  headerActionHost,
  onLinkDevProject,
}: RepoRiskPanelProps) {
  const [repos, setRepos] = useState<DwsRepoRisk[] | null>(null);
  const [risks, setRisks] = useState<DwsRiskFlag[]>([]);
  const [advice, setAdvice] = useState("");
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const [history, setHistory] = useState<DwsProbeSnapshot[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<TabKey>("files");
  const tabIdPrefix = useId();
  // undefined = 首次探测，null = 所选仓库消失，必须明确重选。
  const [selectedRepoKey, setSelectedRepoKey] = useState<string | null | undefined>(undefined);
  const selectedRepoKeyRef = useRef<string | null | undefined>(undefined);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [riskFilter, setRiskFilter] = useState<RiskBucket>("all");
  const [selectedRiskId, setSelectedRiskId] = useState<string | null>(null);
  const seqRef = useRef(0);
  const mountedRef = useRef(true);
  const fileDetailsRef = useRef<HTMLDivElement>(null);

  const selectRepo = useCallback((key: string | null) => {
    selectedRepoKeyRef.current = key;
    setSelectedRepoKey(key);
    setSelectedPath(null);
    setSelectedRiskId(null);
  }, []);

  useEffect(() => {
    if (selectedPath) fileDetailsRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [selectedPath]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      seqRef.current += 1;
    };
  }, []);

  const load = useCallback(() => {
    const seq = ++seqRef.current;
    setLoading(true);
    setError(null);
    dwsGitRiskProbe(projectId)
      .then(({ risk }) => {
        if (seq !== seqRef.current || !mountedRef.current) return;
        setRepos(risk.repos);
        setRisks(risk.risks ?? []);
        setAdvice(risk.advice ?? "");
        setPersisted(risk.persisted);
        setHistory(risk.history ?? []);
        const previousKey = selectedRepoKeyRef.current;
        if (previousKey === undefined && risk.repos.length > 0) {
          selectRepo(repoKey(risk.repos[0]));
        } else if (typeof previousKey === "string") {
          const retained = risk.repos.find((entry) => repoKey(entry) === previousKey);
          if (!retained) selectRepo(null);
          else setSelectedPath((path) => path && retained.changedFiles.some((file) => file.path === path) ? path : null);
        }
      })
      .catch((e) => {
        if (seq !== seqRef.current || !mountedRef.current) return;
        const msg = errorMessage(e);
        setError(msg);
        onNotice("error", msg);
      })
      .finally(() => {
        if (seq === seqRef.current && mountedRef.current) setLoading(false);
      });
  }, [projectId, onNotice, selectRepo]);

  useEffect(() => {
    load();
  }, [load]);

  const selectionLost = selectedRepoKey === null;
  const repo = repos?.find((entry) => repoKey(entry) === selectedRepoKey) ?? null;
  const git = repo?.git ?? null;
  const gitOk = Boolean(repo?.exists && git?.status === "ok");
  // 旧探测结果在非 Git 目录也可能将 changedFilesKnown 置为 true。
  const changesKnown = !!repo && gitOk && repo.changedFilesKnown &&
    (repo.changedFiles.length > 0 || (!repo.truncated && git?.dirtyCount === 0));
  const buckets = useMemo(() => bucketFiles(repo?.changedFiles ?? []), [repo]);
  const fileCount = repo?.changedFiles.length ?? 0;
  const stagedCount = buckets.find((b) => b.key === "staged")?.files.length ?? 0;
  const unstagedCount = buckets.find((b) => b.key === "unstaged")?.files.length ?? 0;
  const untrackedCount = buckets.find((b) => b.key === "untracked")?.files.length ?? 0;

  // 探测结果与本机快照可能各带一份同样的风险标记：按 code/level/message/files 去重，
  // 否则清单和「风险待处理」数量会翻倍，与概览的计数对不上。
  const allRisks = useMemo(() => {
    const keys = new Set<string>();
    const unique = [...risks, ...(repo?.risks ?? [])].filter((flag) => {
      const key = `${flag.code}|${flag.level}|${flag.message}|${(flag.files ?? []).join(",")}`;
      if (keys.has(key)) return false;
      keys.add(key);
      return true;
    });
    return riskRows(unique);
  }, [risks, repo]);
  const riskCounts = useMemo(() => {
    const counts: Record<Exclude<RiskBucket, "all">, number> = {
      blocker: 0,
      high: 0,
      medium: 0,
      low: 0,
      info: 0,
      unknown: 0,
    };
    for (const risk of allRisks) counts[risk.bucket] += 1;
    return counts;
  }, [allRisks]);
  const visibleRisks = riskFilter === "all" ? allRisks : allRisks.filter((r) => r.bucket === riskFilter);
  const riskFilters: Array<{ key: RiskBucket; label: string }> = [
    { key: "all", label: `全部 ${allRisks.length}` },
    { key: "blocker", label: `阻断 ${riskCounts.blocker}` },
    { key: "high", label: `高 ${riskCounts.high}` },
    { key: "medium", label: `中 ${riskCounts.medium}` },
    { key: "low", label: `低 ${riskCounts.low}` },
    { key: "info", label: `提示 ${riskCounts.info}` },
    { key: "unknown", label: `未知 ${riskCounts.unknown}` },
  ];
  const selectedRisk = visibleRisks.find((r) => r.id === selectedRiskId) ?? visibleRisks[0];
  const selectedFile = repo?.changedFiles.find((f) => f.path === selectedPath) ?? null;
  const selectedFileBucket = selectedFile
    ? buckets.find((bucket) => bucket.files.some((file) => file.path === selectedFile.path))
    : undefined;

  const reveal = useCallback(
    (path: string) => {
      if (!repo?.exists) {
        onNotice("error", "仓库目录已失效（被移动或删除），无法打开；请到「设置」重新关联。");
        return;
      }
      dwsRevealPath(path).catch((e) => onNotice("error", `打开仓库目录失败：${errorMessage(e)}`));
    },
    [onNotice, repo?.exists],
  );

  const openWorkbench = () => {
    if (!devProjectId || !onOpenDevWorkbench) return;
    try {
      onOpenDevWorkbench(devProjectId);
    } catch (e) {
      // 壳层导航事务失败必须可见，不能静默吞掉。
      onNotice("error", `打开开发工作台失败：${errorMessage(e)}`);
    }
  };

  const workbenchButton = devProjectId && onOpenDevWorkbench ? (
    <button type="button" className="d1-btn" data-size="sm" onClick={openWorkbench}>
      <History size={12} /> 打开开发工作台
    </button>
  ) : devProjectId ? <span className="d1-card-sub">当前无法打开开发工作台。</span> : null;

  const linkButton = !archived && (
    <button type="button" className="d1-btn" data-variant="primary"
      onClick={onLinkDevProject ?? (() => switchModule("settings"))}>
      去设置关联仓库
    </button>
  );

  const showLinkInWarning = !gitOk && tab === "files";

  const repoActions = repo || workbenchButton || selectionLost ? (
    <div className="d1-toolbar" role="group" aria-label="仓库操作">
      {repo && (
        <button type="button" className="d1-btn" data-size="sm" onClick={() => reveal(repo.rootPath)} disabled={!repo.exists}>
          <FolderGit2 size={12} /> 打开仓库目录
        </button>
      )}
      {!selectionLost && workbenchButton}
      {(repo || selectionLost) && (
        <button type="button" className="d1-btn" data-variant="primary" data-size="sm" onClick={load} disabled={loading}>
          <RefreshCw size={12} /> 重新探测
        </button>
      )}
      {repo && (!devProjectId || !gitOk) && !showLinkInWarning && linkButton}
    </div>
  ) : null;
  const headerActions = headerActionHost && repoActions ? createPortal(repoActions, headerActionHost) : null;
  const repoPicker = repos && (repos.length > 1 || (selectionLost && repos.length > 0)) ? (
    <div className="d1-toolbar" role="group" aria-label="选择仓库">
      {repos.map((entry) => {
        const key = repoKey(entry);
        return (
          <button key={key} type="button" className="d1-btn" data-size="sm"
            data-variant={key === selectedRepoKey ? "soft" : "ghost"}
            aria-pressed={key === selectedRepoKey} onClick={() => selectRepo(key)}>
            <FolderGit2 size={12} /> {entry.name}
          </button>
        );
      })}
    </div>
  ) : null;

  if (!repos && loading) {
    return (
      <div className="d1-page">
        {headerActions}
        <DevModuleHead title="仓库与风险" />
        <LoadingState density="block" title="正在只读探测 Git 状态…" />
      </div>
    );
  }

  if (error && !repos) {
    return (
      <div className="d1-page">
        {headerActions}
        <DevModuleHead title="仓库与风险" />
        <D1Note
          tone="danger"
          icon={AlertTriangle}
          actions={
            <button type="button" className="d1-btn" data-size="sm" onClick={load}>
              <RefreshCw size={12} /> 重试
            </button>
          }
        >
          <strong>探测失败</strong>：{error}
        </D1Note>
      </div>
    );
  }

  if (selectionLost) {
    return (
      <div className="d1-page d1-git-page" aria-label="仓库与风险">
        <DevModuleHead title="仓库与风险" actions={headerActionHost === undefined ? repoActions : undefined} />
        {headerActions}
        <D1Note tone="warning" icon={Info} actions={repos?.length === 0 ? linkButton : undefined}>
          所选仓库已不在当前关联范围，或仓库根路径已改变。请重新选择仓库。
        </D1Note>
        {repoPicker}
        <D1Card title={`本机探测快照（${history.length}）`} ariaLabel="本机探测快照"
          className="d1-git-snapshots-card" icon={History} pad="tight">
          <ProbeHistory history={history} />
        </D1Card>
        {error && <D1Note tone="warning" icon={AlertTriangle}>本次刷新失败：{error}</D1Note>}
      </div>
    );
  }

  if (repos && repos.length === 0) {
    return (
      <div className="d1-page">
        {headerActions}
        <DevModuleHead title="仓库与风险" />
        <D1Card title="仓库与风险" ariaLabel="仓库与风险" className="d1-git-unlinked">
          <D1Empty actions={linkButton}>
            尚未关联开发仓库。{archived ? "项目已归档，无法修改关联。" : "关联后可查看分支、改动文件和风险清单。"}
          </D1Empty>
          {headerActionHost === undefined && repoActions && <div className="d1-card-foot">{repoActions}</div>}
          <D1Card title={`本机探测快照（${history.length}）`} ariaLabel="本机探测快照"
            className="d1-git-unlinked-snapshots"
            icon={History}
            headExtra={<D1Chip tone="neutral" plain size="sm">仅本机</D1Chip>}>
            <ProbeHistory history={history} />
          </D1Card>
        </D1Card>
      </div>
    );
  }

  return (
    <div className="d1-page d1-git-page" aria-label="仓库与风险">
      <DevModuleHead
        title="仓库与风险"
        actions={headerActionHost === undefined ? repoActions : undefined}
      />
      {headerActionHost === undefined ? null : headerActions}
      <div className="d1-cols" data-cols="4" aria-label="仓库统计">
        <D1Card
          ariaLabel="仓库状态"
          className="d1-git-metric-card"
          pad="tight"
          title="仓库状态"
          icon={FolderGit2}
          headExtra={repo && !repo.exists ? <D1Chip tone="danger" plain size="sm">路径失效</D1Chip>
            : repo?.devProjectId === null ? <D1Chip tone="neutral" plain size="sm" title="来自项目工作目录，未写入仓库关联">工作目录 · 只读</D1Chip>
            : undefined}
        >
          <div className="d1-fields">
            <div className="d1-field">
              <span className="d1-field-label">仓库</span>
              <span className="d1-field-value">{repo?.name ?? "—"}</span>
            </div>
            <div className="d1-field">
              <span className="d1-field-label"><GitBranch size={14} /> 工作树</span>
              <span className="d1-field-value" data-muted={!gitOk}>
                {gitOk ? (git?.isWorktree ? "linked worktree" : "主工作树") : "未读取"}
              </span>
            </div>
            <div className="d1-field">
              <span className="d1-field-label"><CircleDot size={14} /> HEAD</span>
              <span className="d1-field-value" data-mono="true">
                {gitOk && git?.headSha ? git.headSha.slice(0, 8) : "未读取"}
              </span>
            </div>
          </div>
          {!gitOk ? (
            <D1Chip tone="warning" size="sm">
              {degradeReason(git?.status, repo?.exists)}
            </D1Chip>
          ) : repo?.git?.probedAt ? (
            <span style={{ fontSize: "var(--font-size-caption)", color: "var(--color-text-muted)" }}>探测于 {formatTime(repo.git.probedAt)}</span>
          ) : null}
        </D1Card>

        <D1Card ariaLabel="工作区变更" className="d1-git-metric-card d1-git-metric-warning" pad="tight" title="工作区变更" icon={FileDiff}>
          <span className="d1-stat-value" style={{ fontSize: "var(--font-size-page-title)" }}>
            {changesKnown ? `${fileCount} 个文件` : "未读取"}
          </span>
          {changesKnown ? (
            <div className="d1-toolbar">
              <D1Chip tone="success" size="sm">已暂存 {stagedCount}</D1Chip>
              <D1Chip tone="warning" size="sm">未暂存 {unstagedCount}</D1Chip>
              <D1Chip tone="info" size="sm">未跟踪 {untrackedCount}</D1Chip>
            </div>
          ) : <div className="d1-card-sub">无法判断是否有未提交改动。</div>}
        </D1Card>

        <D1Card ariaLabel="当前分支" className="d1-git-metric-card d1-git-metric-info" pad="tight" title="当前分支" icon={GitBranch}>
          <span className="d1-stat-value" style={{ fontSize: "var(--font-size-page-title)" }}>
            {gitOk ? (git?.detached ? "detached" : git?.branch || "未读取") : "未读取"}
          </span>
          <div className="d1-card-sub">未比较远程分支。</div>
        </D1Card>

        <D1Card ariaLabel="风险待处理" className="d1-git-metric-card d1-git-metric-warning" pad="tight" title="风险待处理" icon={AlertTriangle}>
          <span className="d1-stat-value" style={{ fontSize: "var(--font-size-page-title)" }}>{allRisks.length} 项</span>
          <div className="d1-card-sub">
            {riskCounts.blocker > 0
              ? "存在必须先处理的阻断项"
              : riskCounts.high + riskCounts.medium > 0
                ? "存在需要人工确认的高/中风险项"
                : riskCounts.unknown > 0 ? "部分风险范围未核对，不能据此认定无风险"
                  : changesKnown ? "没有高危命中" : "改动未读取，风险可能不完整"}
          </div>
          <div className="d1-toolbar">
            {riskCounts.blocker > 0 ? <D1Chip tone="danger" size="sm">阻断 {riskCounts.blocker}</D1Chip> : null}
            {riskCounts.high > 0 && <D1Chip tone="danger" size="sm">高 {riskCounts.high}</D1Chip>}
            {riskCounts.medium > 0 && <D1Chip tone="warning" size="sm">中 {riskCounts.medium}</D1Chip>}
            {riskCounts.low > 0 && <D1Chip tone="info" size="sm">低 {riskCounts.low}</D1Chip>}
            {riskCounts.info > 0 && <D1Chip tone="info" size="sm">提示 {riskCounts.info}</D1Chip>}
            {riskCounts.unknown > 0 ? <D1Chip tone="neutral" size="sm">未知 {riskCounts.unknown}</D1Chip> : null}
          </div>
        </D1Card>
      </div>

      {archived ? (
        <D1Note tone="warning" icon={Info}>
          项目已归档：探测结果只读展示，不写入新的关联，也不写入本机探测快照。
        </D1Note>
      ) : null}

      {!archived && persisted === false ? (
        <D1Note tone="warning" icon={Info}>
          本次探测已完成，但结果未能写入本机探测快照；只影响历史留痕，不影响上方当前结果。
        </D1Note>
      ) : null}

      {repoPicker}

      <div className="d1-git-layout">
        <div className="d1-git-layout-grid">
          <div className="d1-git-main-grid">
            <div className="d1-git-main-left">
              <D1Card
                title="Git 工作区变更"
                ariaLabel="Git 工作区变更"
                className="d1-git-files-card"
                icon={FileDiff}
                headExtra={
                  <D1Chip tone="neutral" plain size="sm">
                    {changesKnown ? `改动文件（${fileCount}）` : "改动文件（未读取）"}
                  </D1Chip>
                }
              >
                <div className="d1-git-tabs">
                  <SectionTabs
                    className="d1-viewswitch"
                    size="sm"
                    items={GIT_VIEW_TABS}
                    activeId={tab}
                    onChange={setTab}
                    idPrefix={tabIdPrefix}
                    aria-label="Git 工作区视图"
                  />
                </div>

                <div className="d1-git-tabpanel" role="tabpanel" id={`${tabIdPrefix}-panel-files`} aria-labelledby={`${tabIdPrefix}-tab-files`}
                  hidden={tab !== "files"} tabIndex={0}>
                  {tab === "files" ? (
                    !changesKnown ? (
                      <D1Note tone="warning" icon={AlertTriangle} actions={showLinkInWarning && linkButton}>
                        改动清单未读取，这不代表没有改动。请检查仓库路径和 Git 状态后重新探测。
                      </D1Note>
                    ) : fileCount === 0 ? (
                      <D1Empty>当前没有未提交改动。</D1Empty>
                    ) : (
                      <GitChangedFiles
                        key={repo.rootPath}
                        buckets={buckets}
                        fileCount={fileCount}
                        truncated={repo.truncated}
                        selectedPath={selectedPath}
                        onSelect={setSelectedPath}
                      />
                    )
                  ) : null}
                </div>
                <div className="d1-git-tabpanel" role="tabpanel" id={`${tabIdPrefix}-panel-branch`} aria-labelledby={`${tabIdPrefix}-tab-branch`}
                  hidden={tab !== "branch"} tabIndex={0}>
                  {tab === "branch" ? (
                    <div className="d1-fields">
                      <div className="d1-field">
                        <span className="d1-field-label"><GitBranch size={14} /> 当前分支</span>
                        <span className="d1-field-value" data-muted={!gitOk}>
                          {gitOk ? (git?.detached ? "detached HEAD" : git?.branch || "未知") : "未读取"}
                        </span>
                      </div>
                      <div className="d1-field">
                        <span className="d1-field-label"><CircleDot size={14} /> HEAD</span>
                        <span className="d1-field-value" data-mono="true">
                          {gitOk && git?.headSha ? git.headSha.slice(0, 8) : "未读取"}
                        </span>
                      </div>
                      <div className="d1-field">
                        <span className="d1-field-label"><Layers size={14} /> 工作树类型</span>
                        <span className="d1-field-value">
                          {gitOk ? (git?.isWorktree ? "linked worktree" : "主工作树") : "未读取"}
                        </span>
                      </div>
                      {git?.isWorktree ? (
                        <div className="d1-field">
                          <span className="d1-field-label"><FolderGit2 size={14} /> 主仓库</span>
                          <span className="d1-field-value" title={git.mainRepoPath ?? ""}>{git.mainRepoPath ?? "未知"}</span>
                        </div>
                      ) : null}
                      <div className="d1-field">
                        <span className="d1-field-label"><FileText size={14} /> 仓库根目录</span>
                        <span className="d1-field-value" title={repo?.rootPath ?? ""}>{repo?.rootPath || "未设置"}</span>
                      </div>
                      <D1Note tone="brand" icon={Info}>
                        此处只显示当前工作树。请在 Git 客户端查看其他工作树、提交历史和远程分支差异。
                      </D1Note>
                    </div>
                  ) : null}
                </div>
              </D1Card>
            </div>

            <div className="d1-git-main-side">
              {tab === "files" && changesKnown && selectedFile ? (
                <D1Card
                  title="文件改动"
                  ariaLabel="文件详情"
                  className="d1-git-file-card"
                  icon={FileDiff}
                  pad="tight"
                  actions={
                    <button type="button" className="d1-btn d1-git-back-btn" data-size="sm" data-variant="ghost"
                      aria-label="关闭文件详情" onClick={() => setSelectedPath(null)}>
                      <ChevronLeft size={13} aria-hidden="true" />风险提示
                    </button>
                  }
                >
                  <div ref={fileDetailsRef} className="d1-git-file-detail">
                    <div className="d1-git-file-meta">
                      <div className="d1-git-file-meta-row">
                        <span className="d1-file-status" data-tone={statusToneClass(statusLetter(selectedFile.status))}>
                          {statusLetter(selectedFile.status)}
                        </span>
                        <span className="d1-git-file-name" title={selectedFile.path}>
                          {selectedFile.path.split(/[\\/]/).pop()}
                        </span>
                        <D1Chip
                          tone={selectedFileBucket?.key === "staged" ? "success"
                            : selectedFileBucket?.key === "unstaged" ? "warning"
                              : selectedFileBucket?.key === "conflict" ? "danger" : "neutral"}
                          size="sm"
                        >
                          {selectedFileBucket?.label ?? "改动"}
                        </D1Chip>
                      </div>
                      <div className="d1-git-file-fullpath" title={selectedFile.path}>{selectedFile.path}</div>
                    </div>
                    <div className="d1-fields">
                      <div className="d1-field">
                        <span className="d1-field-label"><FileText size={14} /> 路径</span>
                        <span className="d1-field-value" data-mono="true" title={selectedFile.path}>{selectedFile.path}</span>
                      </div>
                      <div className="d1-field">
                        <span className="d1-field-label"><FileDiff size={14} /> Git 状态码</span>
                        <span className="d1-field-value" data-mono="true">{selectedFile.status}</span>
                      </div>
                      <div className="d1-field">
                        <span className="d1-field-label"><FolderGit2 size={14} /> 所属目录</span>
                        <span className="d1-field-value">{selectedFile.group || "—"}</span>
                      </div>
                    </div>
                    <D1Note tone="info" icon={Info}>
                      请在 Git 客户端查看文件内容差异和增删行数。
                    </D1Note>
                  </div>
                </D1Card>
              ) : (
                <D1Card
                  title="风险提示"
                  ariaLabel="风险清单"
                  className="d1-git-risk-card"
                  icon={AlertTriangle}
                  headExtra={<D1Chip tone={riskCounts.high || riskCounts.blocker ? "danger" : "neutral"} size="sm">{allRisks.length} 项</D1Chip>}
                >
                  <div className="d1-toolbar d1-git-risk-filters">
                    {riskFilters.filter(({ key }) => key === "all" || key === riskFilter || riskCounts[key] > 0).map((item) => (
                      <button
                        key={item.key}
                        type="button"
                        className="d1-btn d1-git-risk-filter-btn"
                        data-size="sm"
                        data-variant={riskFilter === item.key ? "soft" : "ghost"}
                        aria-pressed={riskFilter === item.key}
                        onClick={() => setRiskFilter(item.key)}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                  {visibleRisks.length === 0 ? (
                    <D1Empty>
                      {riskFilter !== "all" ? "没有符合筛选条件的风险。" : changesKnown
                        ? "本次探测没有命中风险规则（公共文件触碰、冲突、跨任务重叠等）。"
                        : "风险规则未命中，但改动清单本身未读取，不能当成无风险。"}
                    </D1Empty>
                  ) : (
                    <div
                      key={`${selectedRepoKey}:${riskFilter}`}
                      className="d1-git-scroll d1-git-risk-list"
                      role="region"
                      aria-label="风险条目列表"
                      tabIndex={0}
                    >
                      {visibleRisks.map((risk) => (
                        <button
                          key={risk.id}
                          type="button"
                          className="d1-flag d1-git-risk-row"
                          onClick={() => setSelectedRiskId(risk.id)}
                          aria-pressed={selectedRisk?.id === risk.id}
                        >
                          <span className="d1-sev" data-level={risk.bucket === "blocker" || risk.bucket === "high" ? "high" : risk.bucket === "medium" ? "mid" : "low"}>{risk.severity}</span>
                          <span className="d1-flag-main">
                            <span className="d1-flag-title">{risk.title}</span>
                            {risk.files.length > 0 ? (
                              <span className="d1-git-risk-files">
                                {risk.files.slice(0, 2).join("、")}{risk.files.length > 2 ? ` 等 ${risk.files.length} 个文件` : ""}
                              </span>
                            ) : null}
                            <span className="d1-flag-sub">
                              规则 <code>{risk.code}</code>
                              {risk.files.length > 0 ? ` · ${risk.files.length} 个文件` : ""}
                            </span>
                          </span>
                          <ChevronRight size={14} aria-hidden="true" className="d1-git-risk-chevron" />
                        </button>
                      ))}
                    </div>
                  )}

                  {selectedRisk && (
                    <section className="d1-git-risk-detail" aria-label="风险详情">
                      <h4>风险详情</h4>
                      <div className="d1-git-risk-detail-meta">
                        <D1Chip tone={selectedRisk.bucket === "blocker" || selectedRisk.bucket === "high" ? "danger" : selectedRisk.bucket === "medium" ? "warning" : "info"} size="sm">{selectedRisk.severity}风险</D1Chip>
                        <span className="d1-git-risk-detail-code">规则 {selectedRisk.code}</span>
                      </div>
                      <div className="d1-git-risk-detail-desc">{selectedRisk.title}</div>
                      {selectedRisk.files.length > 0 ? (
                        <div className="d1-fields d1-git-scroll d1-git-risk-files-scroll" role="region" aria-label="命中文件" tabIndex={0}>
                          {selectedRisk.files.map((file) => (
                            <div className="d1-field" key={file}>
                              <span className="d1-field-label"><FileText size={14} /> 命中</span>
                              <span className="d1-field-value" data-mono="true" title={file}>{file}</span>
                            </div>
                          ))}
                        </div>
                      ) : null}
                      <div className="d1-card-foot d1-git-risk-detail-actions">
                        <button type="button" className="d1-btn d1-git-detail-action" data-size="sm" onClick={() => setTab("files")}>
                          查看变更文件
                        </button>
                        <button type="button" className="d1-btn d1-git-detail-action" data-size="sm" onClick={() => switchModule("items")}>
                          查看开发事项
                        </button>
                      </div>
                    </section>
                  )}
                </D1Card>
              )}
            </div>
          </div>

          <D1Card
            title={`本机探测快照（${history.length}）`}
            ariaLabel="本机探测快照"
            className="d1-git-snapshots-card"
            icon={History}
            pad="tight"
            headExtra={<D1Chip tone="neutral" plain size="sm">只作核对</D1Chip>}
          >
            <ProbeHistory history={history} />
          </D1Card>

          <div className="d1-git-bottom-note">
            <D1Note tone="brand" icon={ShieldCheck}>
              安全检查需使用独立工具。密钥泄漏、依赖漏洞和许可证检查结果可在「构建与验收」登记。
            </D1Note>
          </div>
        </div>
      </div>

      {advice ? (
        <div className="d1-git-fact-note"><D1Note tone="info" icon={ShieldAlert}>{advice}</D1Note></div>
      ) : null}

      <div className="d1-toolbar">
        {loading ? (
          <span style={{ fontSize: "var(--font-size-caption)", color: "var(--color-text-muted)", display: "inline-flex", alignItems: "center", gap: "var(--space-1-5)" }}>
            <Spinner size={12} /> 探测中
          </span>
        ) : (
          <span style={{ fontSize: "var(--font-size-caption)", color: "var(--color-text-muted)" }}>
            {git?.probedAt ? `探测于 ${new Date(git.probedAt).toLocaleTimeString()}` : "—"}
            {projectName ? ` · ${projectName}` : ""}
          </span>
        )}
      </div>

      {error && <D1Note tone="warning" icon={AlertTriangle}>
        本次刷新失败：{error}。上方保留上次探测结果。
      </D1Note>}
    </div>
  );
}
