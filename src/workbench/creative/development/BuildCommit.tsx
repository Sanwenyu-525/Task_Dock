import { useEffect, useState } from "react";
import { InlineDisclosure } from "../../../components/ui";
import type { BuildCommitVerification } from "../../../lib/developmentEvidence";
import { errorMessage } from "../../../lib/errors";
import { dwsBuildCommit, type BuildCommitRequest } from "./ipc";
import type { DwsLedgerBuild } from "./types";
import { formatDateTime } from "./ui";
import "./buildCommit.css";

const fullSha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const labels = {
  verified: "提交一致",
  dirty: "含未提交改动",
  incomplete: "信息不全",
  conflict: "提交冲突",
  unavailable: "无法核验",
};

export function BuildCommitEvidence({ verification }: { verification: BuildCommitVerification }) {
  const { declaredCommit, snapshotId, snapshotCommit, gitCommit, observedAt } = verification;
  const sameSnapshot = !!declaredCommit && snapshotCommit === declaredCommit;
  const inconsistent = verification.state === "verified" && (!sameSnapshot || !snapshotId ||
    !fullSha.test(declaredCommit ?? "") || gitCommit?.sha !== declaredCommit);
  const state = inconsistent ? "conflict" : verification.state;
  return <div className="dws-commit-evidence" data-state={state}>
    <div className="dws-commit-heading">
      <strong>{labels[state]}</strong>
      {gitCommit && <span>{gitCommit.subject || "无提交标题"}</span>}
    </div>
    {declaredCommit && <code>{declaredCommit}</code>}
    {snapshotCommit && !sameSnapshot && <div>快照提交 <code>{snapshotCommit}</code></div>}
    {gitCommit && gitCommit.sha !== declaredCommit && <div>Git 提交 <code>{gitCommit.sha}</code></div>}
    {state !== "verified" && <div>{inconsistent ? "提交证据不一致，请刷新记录。" : verification.reason}</div>}
    <InlineDisclosure title="提交详情">
      {gitCommit && <p>提交时间 {formatDateTime(gitCommit.committedAt)}</p>}
      <p>快照 {snapshotId || "未登记"}{snapshotId && (sameSnapshot ? " · 与构建提交一致" :
        snapshotCommit ? " · 与构建提交不同" : " · 未核实提交")}</p>
      {state === "verified" && <p>{verification.reason}。仅核对提交来源，构建结果和验收结论另见记录。</p>}
      <p>核验时间 {formatDateTime(observedAt)}</p>
    </InlineDisclosure>
  </div>;
}

interface Props {
  projectId: string;
  devProjectId: string | null;
  build: DwsLedgerBuild;
}

export function BuildCommit({ projectId, devProjectId, build }: Props) {
  const { id: buildId, ledgerDigest, commit } = build;
  if (!devProjectId?.trim() || !ledgerDigest?.trim() || !commit || !fullSha.test(commit)) {
    return <div className="dws-build-commit">
      {(commit || build.shortCommit) && <code>{commit || build.shortCommit}</code>}
      <div>无法核验 · {!devProjectId?.trim() ? "请先确认构建所属仓库。" :
        !ledgerDigest?.trim() ? "缺少台账摘要，请刷新构建记录。" : "构建记录缺少完整提交号。"}</div>
    </div>;
  }
  const request = { projectId, devProjectId, buildId, ledgerDigest };
  return <CommitLookup key={JSON.stringify([request, commit, build.snapshot, build.dirty])}
    request={request} commit={commit.toLowerCase()} snapshot={build.snapshot} dirty={build.dirty} />;
}

function CommitLookup({ request, commit, snapshot, dirty }: {
  request: BuildCommitRequest;
  commit: string;
  snapshot: string | null;
  dirty: boolean | null;
}) {
  const { projectId, devProjectId, buildId, ledgerDigest } = request;
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<BuildCommitVerification | string | null>(null);
  useEffect(() => {
    let active = true;
    dwsBuildCommit({ projectId, devProjectId, buildId, ledgerDigest }).then(response => {
      if (!active) return;
      const { verification } = response;
      if (response.projectId !== projectId || response.devProjectId !== devProjectId ||
        response.buildId !== buildId || response.ledgerDigest !== ledgerDigest ||
        verification.declaredCommit !== commit || verification.snapshotId !== snapshot ||
        (verification.state === "verified" && dirty !== false)) {
        setResult("核验结果与当前构建不符，请刷新构建记录。");
        return;
      }
      setResult(verification);
    }).catch(error => {
      if (active) setResult(errorMessage(error));
    });
    return () => { active = false; };
  }, [projectId, devProjectId, buildId, ledgerDigest, commit, snapshot, dirty, attempt]);

  return <div className="dws-build-commit" aria-live="polite">
    {result && typeof result !== "string" ? <BuildCommitEvidence verification={result} /> :
      <div><code>{commit}</code><div>{result === null ? "正在核验提交…" : `无法核验 · ${result}`}</div></div>}
    <button type="button" className="d1-btn" data-size="sm" data-variant="ghost"
      disabled={result === null} onClick={() => { setResult(null); setAttempt(value => value + 1); }}>
      重新核验
    </button>
  </div>;
}
