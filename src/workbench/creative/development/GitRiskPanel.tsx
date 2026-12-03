//! 仓库与风险（2026-11-28 按效果图重构）。
//!
//! 数据来源只读：`dws_git_risk_probe`（分支 / HEAD / 脏计数 / 逐文件 porcelain 状态 /
//! 风险标记 / 本机探测留痕）。本页不写 Git、不建 clone、不触发任何命令。
//!
//! 口径说明（与效果图的差异，均为模型/接口缺失，不用假数据凑）：
//! - 已暂存 / 未暂存 / 未跟踪由 porcelain 两位状态码（X=暂存区、Y=工作区）推导，真实。
//! - 提交历史、`git diff` 文本、upstream 领先 / 落后、worktree 清单属于**本轮未接入**
//!   的只读接口：对应区域给出明确原因与入口状态，不渲染伪造的提交号、行数或 diff。
//! - 安全检查（密钥泄漏 / 依赖漏洞 / 许可证）由独立工具承担，D1 只登记入口状态。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import {
  AlertTriangle,
  ChevronRight,
  CircleDot,
  FileDiff,
  FileText,
  FolderGit2,
  GitBranch,
  GitCommitVertical,
  History,
  Info,
  Layers,
  Loader2,
  RefreshCw,
  ScanLine,
  Search,
  ShieldAlert,
  ShieldCheck,
  X,
} from "lucide-react";
import type { CreativeModuleProps } from "../types";
import { errorMessage } from "../../../lib/errors";
import { dwsGitRiskProbe, dwsRevealPath } from "./ipc";
import type { DwsChangedFile, DwsProbeSnapshot, DwsRiskFlag, DwsRepoRisk } from "./types";
import { D1Card, D1Chip, D1Empty, D1Note, relativeTime } from "./ui";
import "./d1.css";

type TabKey = "files" | "commits" | "branch";

interface FileBucket {
  key: string;
  label: string;
  tone: "success" | "warning" | "info" | "danger";
  files: DwsChangedFile[];
}

/** porcelain 两位状态码：X = 暂存区，Y = 工作区，`??` = 未跟踪。 */
function splitStatus(status: string): { x: string; y: string; untracked: boolean; conflict: boolean } {
  const raw = status.padEnd(2, " ").slice(0, 2);
  const untracked = raw === "??";
  const conflict = /^(UU|AA|DD|AU|UA|DU|UD)$/.test(raw);
  return { x: raw[0] ?? " ", y: raw[1] ?? " ", untracked, conflict };
}

function bucketFiles(files: DwsChangedFile[]): FileBucket[] {
  const buckets: Record<string, DwsChangedFile[]> = {
    conflict: [],
    staged: [],
    unstaged: [],
    untracked: [],
  };
  for (const file of files) {
    const { x, y, untracked, conflict } = splitStatus(file.status);
    if (conflict) buckets.conflict.push(file);
    else if (untracked) buckets.untracked.push(file);
    else if (x !== " ") buckets.staged.push(file);
    else if (y !== " ") buckets.unstaged.push(file);
    else buckets.unstaged.push(file);
  }
  const out: FileBucket[] = [
    { key: "conflict", label: "未解决冲突", tone: "danger", files: buckets.conflict },
    { key: "staged", label: "已暂存", tone: "success", files: buckets.staged },
    { key: "unstaged", label: "未暂存", tone: "warning", files: buckets.unstaged },
    { key: "untracked", label: "未跟踪", tone: "info", files: buckets.untracked },
  ];
  return out.filter((bucket) => bucket.files.length > 0);
}

function statusLetter(status: string): string {
  const { x, y, untracked } = splitStatus(status);
  if (untracked) return "??";
  const pick = y !== " " ? y : x;
  const map: Record<string, string> = { M: "M", A: "A", D: "D", R: "R", C: "C", U: "U", T: "T" };
  return map[pick] ?? pick.trim() ?? "·";
}

/** porcelain 字母 → 中文状态（图标列保留字母，便于对照 git 输出）。 */
function statusWord(letter: string): string {
  const map: Record<string, string> = {
    M: "修改",
    A: "新增",
    D: "删除",
    R: "重命名",
    C: "复制",
    U: "冲突",
    T: "类型变更",
    "??": "未跟踪",
  };
  return map[letter] ?? (letter === "·" ? "未识别" : letter);
}

function statusToneClass(letter: string): "success" | "warning" | "danger" | "info" | "neutral" {
  if (letter === "A" || letter === "??") return "success";
  if (letter === "D") return "danger";
  if (letter === "U") return "danger";
  if (letter === "M") return "warning";
  return "neutral";
}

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

export default function RepoRiskPanel({
  projectId,
  projectName,
  archived,
  onNotice,
  devProjectId,
  onOpenDevWorkbench,
  switchModule,
}: CreativeModuleProps) {
  const [repos, setRepos] = useState<DwsRepoRisk[] | null>(null);
  const [risks, setRisks] = useState<DwsRiskFlag[]>([]);
  const [advice, setAdvice] = useState("");
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const [history, setHistory] = useState<DwsProbeSnapshot[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<TabKey>("files");
  const [repoIndex, setRepoIndex] = useState(0);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [riskFilter, setRiskFilter] = useState<RiskBucket>("all");
  const [selectedRiskId, setSelectedRiskId] = useState<string | null>(null);
  const seqRef = useRef(0);
  const mountedRef = useRef(true);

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
        setRepoIndex((prev) => (prev < risk.repos.length ? prev : 0));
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
  }, [projectId, onNotice]);

  useEffect(() => {
    load();
  }, [load]);

  const repo = repos && repos.length > 0 ? repos[Math.min(repoIndex, repos.length - 1)] : null;
  const git = repo?.git ?? null;
  const gitOk = Boolean(repo?.exists && git?.status === "ok");
  const buckets = useMemo(() => bucketFiles(repo?.changedFiles ?? []), [repo]);
  const fileCount = repo?.changedFiles.length ?? 0;
  const stagedCount = buckets.find((b) => b.key === "staged")?.files.length ?? 0;
  const unstagedCount = buckets.find((b) => b.key === "unstaged")?.files.length ?? 0;
  const untrackedCount = buckets.find((b) => b.key === "untracked")?.files.length ?? 0;
  const conflictCount = buckets.find((b) => b.key === "conflict")?.files.length ?? 0;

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
    { key: "info", label: `提示 ${riskCounts.info}` },
    { key: "unknown", label: `未知 ${riskCounts.unknown}` },
  ];
  const selectedRisk = allRisks.find((r) => r.id === (selectedRiskId ?? allRisks[0]?.id ?? null)) ?? null;
  const selectedFile = repo?.changedFiles.find((f) => f.path === selectedPath) ?? null;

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
    if (!devProjectId) {
      onNotice("error", "该项目还没有关联开发项目；请先到「项目设置」关联开发仓库。");
      return;
    }
    if (!onOpenDevWorkbench) {
      onNotice("error", "当前模块未拿到开发工作台导航回调，无法跳转。");
      return;
    }
    try {
      onOpenDevWorkbench(devProjectId);
    } catch (e) {
      // 壳层导航事务失败必须可见，不能静默吞掉。
      onNotice("error", `打开开发工作台失败：${errorMessage(e)}`);
    }
  };

  if (!repos && loading) {
    return (
      <div className="d1-page">
        <div className="d1-note" data-tone="brand">
          <Loader2 size={15} /> 正在只读探测 Git 状态…
        </div>
      </div>
    );
  }

  if (error && !repos) {
    return (
      <div className="d1-page">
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

  if (repos && repos.length === 0) {
    return (
      <div className="d1-page">
        <D1Card title="仓库与风险" ariaLabel="仓库与风险">
          <D1Empty
            actions={
              <button type="button" className="d1-btn" data-variant="primary" onClick={() => switchModule("settings")}>
                去设置关联仓库
              </button>
            }
          >
            尚未关联开发仓库。关联后这里展示分支、HEAD、逐文件改动、风险清单与安全检查入口。
          </D1Empty>
          <div className="d1-card-foot" style={{ justifyContent: "flex-start" }}>
            <button type="button" className="d1-btn" data-size="sm" onClick={() => switchModule("settings")}>
              去项目设置
            </button>
            <button type="button" className="d1-btn" data-size="sm" onClick={() => switchModule("settings")}>
              去项目设置关联仓库
            </button>
            <button type="button" className="d1-btn" data-size="sm" onClick={openWorkbench}>
              <History size={12} /> 打开开发工作台
            </button>
          </div>
          <D1Card title={`本机探测快照（${history.length}）`} ariaLabel="本机探测快照" pad="tight">
            {history.length === 0 ? (
              <D1Empty>还没有本机探测快照。</D1Empty>
            ) : (
              history.map((snap) => (
                <div className="d1-commit" key={snap.id}>
                  <span className="d1-commit-dot" aria-hidden="true" />
                  <span className="d1-commit-sha">{snap.gitStatus}</span>
                  <span className="d1-commit-subject">
                    {snap.branch ?? "未读取"}
                    {snap.headSha ? ` · ${snap.headSha.slice(0, 7)}` : ""}
                    {snap.dirtyCount !== null ? ` · 改动 ${snap.dirtyCount}` : " · 改动未读取"}
                    {snap.truncated ? "（改动已截断）" : ""}
                    {` · 收录仓库 ${snap.repoCount} 个`}
                  </span>
                  <span className="d1-commit-time">{relativeTime(snap.probedAt)}</span>
                </div>
              ))
            )}
            <span style={{ fontSize: "var(--font-size-caption)", color: "var(--color-text-muted)" }}>
              只反映本机当次探测，不跨机同步，也不作为验收依据。
            </span>
          </D1Card>
        </D1Card>
      </div>
    );
  }

  return (
    <div className="d1-page" aria-label="仓库与风险">
      <div className="d1-cols" data-cols="4" aria-label="仓库统计">
        <D1Card
          ariaLabel="仓库状态"
          pad="tight"
          title="仓库状态"
          icon={FolderGit2}
          headExtra={repo && !repo.exists ? <D1Chip tone="danger" plain size="sm">路径失效</D1Chip> : undefined}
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
                {git?.headSha ? git.headSha.slice(0, 8) : "未读取"}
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

        <D1Card ariaLabel="工作区变更" pad="tight" title="工作区变更" icon={FileDiff}>
          <span className="d1-stat-value" style={{ fontSize: 26 }}>
            {repo?.changedFilesKnown ? `${fileCount} 个文件` : "未读取"}
          </span>
          <div className="d1-card-sub">
            {repo?.changedFilesKnown
              ? `已暂存 ${stagedCount} · 未暂存 ${unstagedCount} · 未跟踪 ${untrackedCount}`
              : "改动清单未读取 ≠ 没有改动"}
          </div>
          <div className="d1-toolbar" style={{ gap: 5 }}>
            <D1Chip tone="success" size="sm">已暂存 {stagedCount}</D1Chip>
            <D1Chip tone="warning" size="sm">未暂存 {unstagedCount}</D1Chip>
            <D1Chip tone="info" size="sm">未跟踪 {untrackedCount}</D1Chip>
          </div>
        </D1Card>

        <D1Card ariaLabel="分支同步" pad="tight" title="分支同步" icon={GitBranch}>
          <span className="d1-stat-value" style={{ fontSize: "var(--font-size-page-title)" }}>
            {gitOk ? (git?.detached ? "detached" : git?.branch || "未读取") : "未读取"}
          </span>
          <div className="d1-card-sub">upstream 领先 / 落后需要新的只读接口，本轮不猜数字</div>
          <div className="d1-toolbar" style={{ gap: 5 }}>
            <D1Chip tone="neutral" plain size="sm">
              工作树 {gitOk ? (git?.isWorktree ? "linked" : "主") : "未读取"}
            </D1Chip>
            <D1Chip tone="neutral" plain size="sm">领先/落后 未读取</D1Chip>
          </div>
        </D1Card>

        <D1Card ariaLabel="风险待处理" pad="tight" title="风险待处理" icon={AlertTriangle}>
          <span className="d1-stat-value" style={{ fontSize: 26 }}>{allRisks.length} 项</span>
          <div className="d1-card-sub">
            {riskCounts.blocker > 0
              ? "存在必须先处理的阻断项"
              : riskCounts.high + riskCounts.medium > 0
                ? "存在需要人工确认的高/中风险项"
                : "没有高危命中"}
          </div>
          <div className="d1-toolbar" style={{ gap: 5 }}>
            {riskCounts.blocker > 0 ? <D1Chip tone="danger" size="sm">阻断 {riskCounts.blocker}</D1Chip> : null}
            <D1Chip tone="danger" size="sm">高 {riskCounts.high}</D1Chip>
            <D1Chip tone="warning" size="sm">中 {riskCounts.medium}</D1Chip>
            <D1Chip tone="info" size="sm">提示 {riskCounts.info}</D1Chip>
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

      {repos && repos.length > 1 ? (
        <div className="d1-toolbar">
          {repos.map((entry, index) => (
            <button
              key={entry.devProjectId ?? entry.rootPath}
              type="button"
              className="d1-btn"
              data-variant={index === repoIndex ? "soft" : "ghost"}
              data-size="sm"
              onClick={() => {
                setRepoIndex(index);
                setSelectedPath(null);
              }}
            >
              <FolderGit2 size={12} /> {entry.name}
            </button>
          ))}
          <span className="d1-toolbar-spacer" />
          <button type="button" className="d1-btn" data-size="sm" onClick={load} disabled={loading}>
            <RefreshCw size={12} /> {loading ? "探测中…" : "重新探测"}
          </button>
        </div>
      ) : null}

      <div className="d1-cols-12">
        <div className="d1-col-8">
          <D1Card
            title="Git 工作区变更"
            ariaLabel="Git 工作区变更"
            headExtra={
              <D1Chip tone="neutral" plain size="sm">
                {repo?.changedFilesKnown ? `改动文件（${fileCount}）` : "改动文件（未读取）"}
              </D1Chip>
            }
            actions={
              <button type="button" className="d1-btn" data-size="sm" onClick={load} disabled={loading}>
                <RefreshCw size={12} /> 重新探测
              </button>
            }
          >
            <div className="d1-viewswitch" role="tablist" aria-label="Git 工作区视图">
              <button type="button" data-active={tab === "files" ? "true" : "false"} onClick={() => setTab("files")}>
                <FileDiff size={13} /> 变更文件
              </button>
              <button type="button" data-active={tab === "commits" ? "true" : "false"} onClick={() => setTab("commits")}>
                <GitCommitVertical size={13} /> 提交历史
              </button>
              <button type="button" data-active={tab === "branch" ? "true" : "false"} onClick={() => setTab("branch")}>
                <GitBranch size={13} /> 分支与 Worktree
              </button>
            </div>

            {tab === "files" ? (
              <>
                <div className="d1-filterbar" style={{ padding: "var(--space-2) var(--space-2-5)" }}>
                  <div className="d1-search">
                    <Search size={14} aria-hidden="true" />
                    <input placeholder="搜索文件路径…" aria-label="搜索变更文件" readOnly value="" onClick={() => onNotice("info", "文件搜索将在 Git 变更清单接口扩展后提供")} />
                  </div>
                  <D1Chip tone="neutral" plain size="sm">全部 {fileCount}</D1Chip>
                  <D1Chip tone="success" size="sm">已暂存 {stagedCount}</D1Chip>
                  <D1Chip tone="warning" size="sm">未暂存 {unstagedCount}</D1Chip>
                  <D1Chip tone="info" size="sm">未跟踪 {untrackedCount}</D1Chip>
                </div>

                {!repo?.changedFilesKnown ? (
                  <D1Note tone="warning" icon={AlertTriangle}>
                    改动清单未读取（详见右侧风险提示）；这不代表没有改动，也不代表工作区干净。
                  </D1Note>
                ) : fileCount === 0 ? (
                  <D1Empty>
                    当前没有未提交改动。
                    <button type="button" className="d1-card-link" onClick={() => setTab("commits")}>
                      查看提交历史
                    </button>
                  </D1Empty>
                ) : (
                  <div>
                    {buckets.map((bucket) => (
                      <section className="d1-filegroup" key={bucket.key} aria-label={`${bucket.label} ${bucket.files.length} 个文件`}>
                        <header className="d1-filegroup-head">
                          <ChevronRight size={12} aria-hidden="true" />
                          <strong>{bucket.label}</strong>
                          <span className="d1-count">({bucket.files.length})</span>
                        </header>
                        {bucket.files.map((file) => {
                          const letter = statusLetter(file.status);
                          return (
                            <button
                              type="button"
                              className="d1-file-row"
                              key={`${file.status}:${file.path}`}
                              aria-selected={selectedPath === file.path}
                              onClick={() => setSelectedPath(file.path)}
                            >
                              <span className="d1-file-status" data-tone={statusToneClass(letter)}>{letter}</span>
                              <span className="d1-file-path" title={file.path}>{file.path}</span>
                              <span className="d1-file-time">{file.group || "—"}</span>
                              <span className="d1-file-time">{statusWord(letter)}</span>
                            </button>
                          );
                        })}
                      </section>
                    ))}
                    {repo?.truncated ? (
                      <div className="d1-card-sub">
                        改动条目超过探测上限，仅列出前 {fileCount} 项；请以仓库内 `git status` 为准。
                      </div>
                    ) : null}
                    {conflictCount > 0 ? (
                      <D1Note tone="danger" icon={AlertTriangle}>
                        有 {conflictCount} 个文件存在未解决冲突，必须先人工解决并确认文件所有权后再提交。
                      </D1Note>
                    ) : null}
                  </div>
                )}
              </>
            ) : tab === "commits" ? (
              <D1Empty
                actions={
                  <button type="button" className="d1-btn" data-size="sm" onClick={() => switchModule("git")}>
                    重新探测
                  </button>
                }
              >
                提交历史需要 `git log` 只读接口（本轮未接入）。当前只读取分支、HEAD、脏计数与逐文件状态；
                不渲染伪造的提交号、作者与时间。
              </D1Empty>
            ) : (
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
                    {git?.headSha ? git.headSha.slice(0, 8) : "未读取"}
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
                  分支领先 / 落后（upstream 计数）与 worktree 清单需要新的只读接口；本轮只展示探测到的分支与工作树类型。
                </D1Note>
              </div>
            )}
          </D1Card>
        </div>

        <div className="d1-col-4">
          <D1Card
            title="风险清单"
            ariaLabel="风险清单"
            headExtra={<D1Chip tone="danger" size="sm">{allRisks.length} 项</D1Chip>}
            actions={
              <button type="button" className="d1-btn" data-size="sm" onClick={load} disabled={loading}>
                <ScanLine size={12} /> 重新扫描
              </button>
            }
          >
            <div className="d1-toolbar" style={{ gap: "var(--space-1-5)" }}>
              {riskFilters.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className="d1-btn"
                  data-size="sm"
                  data-variant={riskFilter === item.key ? "soft" : "ghost"}
                  onClick={() => setRiskFilter(item.key)}
                >
                  {item.label}
                </button>
              ))}
            </div>
            {visibleRisks.length === 0 ? (
              <D1Empty>
                {repo?.changedFilesKnown
                  ? "本次探测没有命中风险规则（公共文件触碰、冲突、跨任务重叠等）。"
                  : "风险规则未命中，但改动清单本身未读取，不能当成无风险。"}
              </D1Empty>
            ) : (
              <div>
                {visibleRisks.map((risk) => (
                  <button
                    key={risk.id}
                    type="button"
                    className="d1-flag"
                    style={{ background: "transparent", border: "none", borderBottom: "1px solid var(--color-border-subtle)", width: "100%", textAlign: "left", cursor: "pointer" } as CSSProperties}
                    onClick={() => setSelectedRiskId(risk.id)}
                    aria-pressed={selectedRisk?.id === risk.id}
                  >
                    <span className="d1-sev" data-level={risk.bucket === "blocker" || risk.bucket === "high" ? "high" : risk.bucket === "medium" ? "mid" : "low"}>{risk.severity}</span>
                    <span className="d1-flag-main">
                      <span className="d1-flag-title">{risk.title}</span>
                      <span className="d1-flag-sub">
                        规则 {risk.code}
                        {risk.files.length > 0 ? ` · ${risk.files.length} 个文件` : ""}
                      </span>
                    </span>
                    <ChevronRight size={14} style={{ color: "var(--color-text-disabled)", alignSelf: "center" }} />
                  </button>
                ))}
              </div>
            )}
          </D1Card>

          <D1Card title="风险详情" ariaLabel="风险详情" pad="tight">
            {selectedRisk ? (
              <>
                <div style={{ display: "flex", gap: "var(--space-2)", alignItems: "center" }}>
                  <D1Chip tone={selectedRisk.bucket === "blocker" || selectedRisk.bucket === "high" ? "danger" : selectedRisk.bucket === "medium" ? "warning" : "info"} size="sm">{selectedRisk.severity}风险</D1Chip>
                  <span style={{ fontSize: "var(--font-size-caption)", color: "var(--color-text-muted)" }}>规则 {selectedRisk.code}</span>
                </div>
                <div style={{ fontSize: "var(--font-size-secondary)", lineHeight: 1.7, color: "var(--color-text-secondary)" }}>{selectedRisk.title}</div>
                {selectedRisk.files.length > 0 ? (
                  <div className="d1-fields">
                    {selectedRisk.files.slice(0, 6).map((file) => (
                      <div className="d1-field" key={file}>
                        <span className="d1-field-label"><FileText size={14} /> 命中</span>
                        <span className="d1-field-value" data-mono="true" title={file}>{file}</span>
                      </div>
                    ))}
                    {selectedRisk.files.length > 6 ? (
                      <span style={{ fontSize: "var(--font-size-caption)", color: "var(--color-text-muted)" }}>
                        另有 {selectedRisk.files.length - 6} 个文件未展开
                      </span>
                    ) : null}
                  </div>
                ) : null}
                <div className="d1-card-foot" style={{ justifyContent: "flex-start" }}>
                  <button type="button" className="d1-btn" data-size="sm" onClick={() => setTab("files")}>
                    查看变更文件
                  </button>
                  <button type="button" className="d1-btn" data-size="sm" onClick={() => switchModule("items")}>
                    关联开发事项
                  </button>
                </div>
              </>
            ) : (
              <D1Empty>选择左侧一条风险查看规则说明与命中文件。</D1Empty>
            )}
          </D1Card>

          <D1Card
            title={`本机探测快照（${history.length}）`}
            ariaLabel="本机探测快照"
            pad="tight"
            headExtra={<D1Chip tone="neutral" plain size="sm">只作核对</D1Chip>}
          >
            {history.length === 0 ? (
              <D1Empty>还没有本机探测快照。</D1Empty>
            ) : (
              history.map((snap) => (
                <div className="d1-commit" key={snap.id}>
                  <span className="d1-commit-dot" aria-hidden="true" />
                  <span className="d1-commit-sha">{snap.gitStatus}</span>
                  <span className="d1-commit-subject" title={snap.branch ?? ""}>
                    {snap.branch ?? "未读取"}
                    {snap.headSha ? ` · ${snap.headSha.slice(0, 7)}` : ""}
                    {snap.dirtyCount !== null ? ` · 改动 ${snap.dirtyCount}` : " · 改动未读取"}
                    {snap.truncated ? "（改动已截断）" : ""}
                    {` · 收录仓库 ${snap.repoCount} 个`}
                  </span>
                  <span className="d1-commit-time">{relativeTime(snap.probedAt)}</span>
                </div>
              ))
            )}
            <span style={{ fontSize: "var(--font-size-caption)", color: "var(--color-text-muted)" }}>
              只反映本机当次探测，不跨机同步，也不作为验收依据。
            </span>
          </D1Card>

          <D1Card title="安全检查" ariaLabel="安全检查" pad="tight" headExtra={<D1Chip tone="neutral" plain size="sm">由独立工具执行</D1Chip>}>
            {[
              { name: "密钥泄漏扫描", state: "未接入" },
              { name: "依赖漏洞审计", state: "未接入" },
              { name: "许可证检查", state: "未接入" },
            ].map((check) => (
              <div className="d1-setting-row" key={check.name}>
                <span className="d1-setting-label">
                  <span className="d1-setting-name">{check.name}</span>
                  <span className="d1-setting-desc">D1 只登记入口；扫描由独立工具运行，不在本页触发</span>
                </span>
                <D1Chip tone="neutral" plain size="sm">{check.state}</D1Chip>
                <button type="button" className="d1-btn" data-size="sm" disabled data-tip="安全检查工具尚未接入，按钮不可用">
                  运行
                </button>
              </div>
            ))}
            <D1Note tone="brand" icon={ShieldCheck}>
              本页只做只读探测。需要真实扫描时请在独立安全工具中执行，并把结论登记到「构建与验收」。
            </D1Note>
          </D1Card>
        </div>
      </div>

      {selectedFile ? (
        <D1Card
          title="文件详情"
          ariaLabel="文件详情"
          pad="tight"
          actions={
            <button type="button" className="d1-icon-btn" aria-label="关闭文件详情" onClick={() => setSelectedPath(null)}>
              <X size={14} />
            </button>
          }
        >
          <div className="d1-fields">
            <div className="d1-field">
              <span className="d1-field-label"><FileText size={14} /> 路径</span>
              <span className="d1-field-value" data-mono="true" title={selectedFile.path}>{selectedFile.path}</span>
            </div>
            <div className="d1-field">
              <span className="d1-field-label"><FileDiff size={14} /> porcelain</span>
              <span className="d1-field-value" data-mono="true">{selectedFile.status}</span>
            </div>
            <div className="d1-field">
              <span className="d1-field-label"><FolderGit2 size={14} /> 所属目录</span>
              <span className="d1-field-value">{selectedFile.group || "—"}</span>
            </div>
          </div>
          <D1Note tone="warning" icon={Info}>
            diff 文本与增删行数需要 `git diff` 只读接口（本轮未接入）。这里只展示 porcelain 状态码，
            不生成假的代码 diff。
          </D1Note>
          <div className="d1-card-foot" style={{ justifyContent: "flex-start" }}>
            <button type="button" className="d1-btn" data-size="sm" onClick={() => reveal(repo?.rootPath ?? "")} disabled={!repo?.exists}>
              打开仓库目录
            </button>
          </div>
        </D1Card>
      ) : null}

      {advice ? (
        <D1Note tone="info" icon={ShieldAlert}>{advice}</D1Note>
      ) : null}

      <div className="d1-toolbar">
        <button type="button" className="d1-btn" data-size="sm" onClick={() => reveal(repo?.rootPath ?? "")} disabled={!repo?.exists}>
          <FolderGit2 size={12} /> 打开仓库目录
        </button>
        <button type="button" className="d1-btn" data-size="sm" onClick={openWorkbench}>
          <History size={12} /> 打开开发工作台
        </button>
        {!devProjectId ? (
          <button type="button" className="d1-btn" data-size="sm" onClick={() => switchModule("settings")}>
            <FolderGit2 size={12} /> 去项目设置
          </button>
        ) : null}
        <span className="d1-toolbar-spacer" />
        {loading ? (
          <span style={{ fontSize: "var(--font-size-caption)", color: "var(--color-text-muted)", display: "inline-flex", alignItems: "center", gap: "var(--space-1-5)" }}>
            <Loader2 size={12} /> 探测中
          </span>
        ) : (
          <span style={{ fontSize: "var(--font-size-caption)", color: "var(--color-text-muted)" }}>
            {git?.probedAt ? `探测于 ${new Date(git.probedAt).toLocaleTimeString()}` : "—"}
            {projectName ? ` · ${projectName}` : ""}
          </span>
        )}
      </div>

      {loadStatusNote(loading, error, repos)}
    </div>
  );
}

/** 顶部无错误但刷新失败时的补充说明：保留旧结果，不静默。 */
function loadStatusNote(loading: boolean, error: string | null, repos: DwsRepoRisk[] | null) {
  if (error && repos) {
    return (
      <D1Note tone="warning" icon={AlertTriangle}>
        本次刷新失败：{error}；上方仍是上一次成功探测的结果，不是本次事实。
      </D1Note>
    );
  }
  if (!error && !loading && (repos?.length ?? 0) > 0 && !repos?.[0]?.changedFilesKnown) {
    return (
      <D1Note tone="warning" icon={AlertTriangle}>
        改动清单未读取时，不能把「0 个文件」当成工作区干净；风险规则同样可能漏判。
      </D1Note>
    );
  }
  return null;
}
