//! 事项 ↔ 需求/Bug 关联（FLOW-02 方案 A）。
//!
//! 定位：事项是「跟进容器」，关系固定 `tracked_by`，只回答「这条事项在跟进哪个需求/Bug」。
//! 边界：关系不参与功能验收（验收仍看 feature/task），也不改写任何一端的状态。
//! 数据：关系行由 `development_lifecycle_item_links` 直接带标题/状态/revision，前端不拼第二套读取。

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, Link2, RefreshCw, X } from "lucide-react";
import type { WorkspaceItem } from "../../../lib/bridge";
import { errorMessage } from "../../../lib/errors";
import { ISSUE_KIND_LABEL } from "../../../components/collab/IssueFields";
import {
  linkLifecycleObjects,
  queryItemIssueLinks,
  unlinkLifecycleObjects,
  type ItemIssueLink,
} from "../../../lib/developmentLifecycleTrace";
import { queryLifecycleItems, type WorkItem } from "../../../lib/developmentLifecycle";
import { createRequestId, emptyRequestIdState, resolveRequestId, type RequestIdState } from "../../../lib/projectHub/requestId";
import { D1Chip, D1Note } from "./ui";
import Select from "../../../components/ui/Select";
import Spinner from "../../../components/ui/Spinner";

/** 工作项状态文案：与 Collab 面板保持一致，这里只列 Issue 会用到的状态。 */
const ISSUE_STATUS_LABEL: Record<string, string> = {
  open: "待处理",
  triaged: "已分诊",
  in_progress: "处理中",
  resolved: "已解决",
  verified: "已验证",
  closed: "已关闭",
  archived: "已归档",
};

function kindTone(kind: string): "danger" | "info" {
  return kind === "bug" ? "danger" : "info";
}

interface ItemIssueLinksProps {
  workspaceProjectId: string;
  item: WorkspaceItem;
  archived: boolean;
  onNotice: (kind: "ok" | "error" | "info", text: string) => void;
}

export default function ItemIssueLinks({ workspaceProjectId, item, archived, onNotice }: ItemIssueLinksProps) {
  const [links, setLinks] = useState<ItemIssueLink[] | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [picking, setPicking] = useState(false);
  const [candidates, setCandidates] = useState<WorkItem[] | null>(null);
  const [candidatesError, setCandidatesError] = useState<string | null>(null);
  const [picked, setPicked] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const requestRef = useRef<RequestIdState>(emptyRequestIdState());
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    setStatus("loading");
    setError(null);
    try {
      const page = await queryItemIssueLinks(workspaceProjectId, item.id, 50);
      if (!mounted.current) return;
      // 只接受本项目事项的关系行：避免外部数据把标题错配到当前事项。
      setLinks(page.links.filter((link) => link.relation === "tracked_by"));
      setTruncated(page.truncated);
      setStatus("ready");
    } catch (cause) {
      if (!mounted.current) return;
      setError(errorMessage(cause));
      setLinks([]);
      setStatus("error");
    }
  }, [workspaceProjectId, item.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const openPicker = useCallback(async () => {
    setPicking(true);
    setActionError(null);
    if (candidates) return;
    try {
      const page = await queryLifecycleItems({ workspaceProjectId, planScope: "history", limit: 100 });
      if (!mounted.current) return;
      setCandidates(page.items.filter((row) => row.ref.kind === "issue" && !row.archived));
      setCandidatesError(null);
    } catch (cause) {
      if (!mounted.current) return;
      setCandidates([]);
      setCandidatesError(errorMessage(cause));
    }
  }, [candidates, workspaceProjectId]);

  const linkedIds = new Set((links ?? []).map((link) => link.issueId));
  const options = (candidates ?? [])
    .filter((row) => !linkedIds.has(row.ref.id))
    .map((row) => ({
      value: row.ref.id,
      label: `${row.displayKind === "bug" ? "Bug" : "需求"} · ${row.title}`,
    }));
  const target = (candidates ?? []).find((row) => row.ref.id === picked);

  async function connect() {
    if (busy || archived || !target) return;
    const revision = target.nativeRevision;
    if (typeof revision !== "number") {
      setActionError("这条工作项没有可用的修订号，请刷新后重试。");
      return;
    }
    const signature = JSON.stringify(["item-link", item.id, target.ref.id]);
    const identity = resolveRequestId(requestRef.current, signature, createRequestId);
    requestRef.current = identity.state;
    setBusy(true);
    setActionError(null);
    try {
      await linkLifecycleObjects({
        workspaceProjectId,
        issueId: target.ref.id,
        targetKind: "item",
        targetId: item.id,
        relation: "tracked_by",
        expectedIssueRevision: revision,
        // 事项侧 revision 用 `workspace_items.updated_at`，与后端 guard 的取值口径一致。
        expectedTargetRevision: item.updatedAt,
        operationId: identity.id,
      });
      requestRef.current = emptyRequestIdState();
      if (!mounted.current) return;
      setPicked("");
      setPicking(false);
      onNotice("ok", `已关联「${target.title}」`);
      await load();
    } catch (cause) {
      if (!mounted.current) return;
      setActionError(errorMessage(cause));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  async function disconnect(link: ItemIssueLink) {
    if (busy || archived) return;
    const signature = JSON.stringify(["item-unlink", link.linkId]);
    const identity = resolveRequestId(requestRef.current, signature, createRequestId);
    requestRef.current = identity.state;
    setBusy(true);
    setActionError(null);
    try {
      await unlinkLifecycleObjects({
        workspaceProjectId,
        linkId: link.linkId,
        expectedIssueRevision: link.issueRevision,
        operationId: identity.id,
      });
      requestRef.current = emptyRequestIdState();
      if (!mounted.current) return;
      onNotice("ok", `已解除「${link.title}」`);
      await load();
    } catch (cause) {
      if (!mounted.current) return;
      setActionError(errorMessage(cause));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  const count = links?.length ?? 0;

  return (
    <section className="d1-drawer-section" aria-label="关联需求与 Bug">
      <span className="d1-section-title">
        关联需求 / Bug <span className="d1-count">({count})</span>
        <button
          type="button"
          className="d1-icon-btn"
          aria-label="关联需求或 Bug"
          disabled={archived || busy || status === "error"}
          data-tip={archived ? "项目已归档，恢复后可关联" : "把这条事项挂到一个需求或 Bug 上（只作跟进，不作为验收依据）"}
          onClick={() => void openPicker()}
        >
          <Link2 size={14} />
        </button>
      </span>

      {status === "loading" ? (
        <span style={{ display: "flex", alignItems: "center", gap: "var(--space-1-5)", fontSize: "var(--font-size-12-5)", color: "var(--color-text-muted)" }}>
          <Spinner size={12} /> 正在读取关联…
        </span>
      ) : null}

      {status === "error" ? (
        <D1Note tone="danger" icon={AlertCircle}>
          {error ?? "关联读取失败。"}
          <button type="button" className="d1-btn" data-size="sm" style={{ marginTop: "var(--space-1-5)" }} onClick={() => void load()}>
            <RefreshCw size={12} /> 重试
          </button>
        </D1Note>
      ) : null}

      {status === "ready" && count === 0 ? (
        <span style={{ fontSize: "var(--font-size-12-5)", color: "var(--color-text-muted)" }}>
          {archived ? "没有关联的需求或 Bug。" : "还没有关联；点「关联」把这条事项挂到需求或 Bug 上。"}
        </span>
      ) : null}

      {status === "ready" && count > 0 ? (
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-1-5)" }}>
          {links?.map((link) => (
            <div className="d1-subtask-row" key={link.linkId} data-done="false">
              <D1Chip tone={kindTone(link.issueKind)} size="sm">
                {ISSUE_KIND_LABEL[link.issueKind as keyof typeof ISSUE_KIND_LABEL] ?? link.issueKind}
              </D1Chip>
              <span className="d1-subtask-text" data-tip={link.title}>{link.title}</span>
              <D1Chip tone="neutral" size="sm">
                {ISSUE_STATUS_LABEL[link.status] ?? link.status}
              </D1Chip>
              <button
                type="button"
                className="d1-icon-btn"
                aria-label={`解除与「${link.title}」的关联`}
                disabled={archived || busy}
                data-tip={archived ? "项目已归档，恢复后可解除" : "解除关联（不删除需求或事项本身）"}
                onClick={() => void disconnect(link)}
              >
                <X size={12} />
              </button>
            </div>
          ))}
          {truncated ? (
            <span style={{ fontSize: "var(--font-size-12-5)", color: "var(--color-text-muted)" }}>
              关联较多，只显示最近 50 条。
            </span>
          ) : null}
        </div>
      ) : null}

      {picking ? (
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-1-5)", marginTop: "var(--space-1-5)" }}>
          {candidates === null ? (
            <span style={{ display: "flex", alignItems: "center", gap: "var(--space-1-5)", fontSize: "var(--font-size-12-5)", color: "var(--color-text-muted)" }}>
              <Spinner size={12} /> 正在读取本项目的需求与 Bug…
            </span>
          ) : (
            <>
              <Select
                value={picked}
                onChange={setPicked}
                options={[{ value: "", label: options.length ? "选择需求或 Bug" : "没有可关联的工作项" }, ...options]}
                ariaLabel="选择关联的需求或 Bug"
                size="sm"
              />
              <div style={{ display: "flex", gap: "var(--space-1-5)", alignItems: "center" }}>
                <button
                  type="button"
                  className="d1-btn"
                  data-size="sm"
                  data-variant="primary"
                  disabled={busy || !picked}
                  onClick={() => void connect()}
                >
                  {busy ? <Spinner size={12} /> : <Link2 size={12} />} 建立关联
                </button>
                <button
                  type="button"
                  className="d1-btn"
                  data-size="sm"
                  onClick={() => {
                    setPicking(false);
                    setPicked("");
                    setActionError(null);
                  }}
                >
                  取消
                </button>
              </div>
              {candidatesError ? (
                <D1Note tone="danger" icon={AlertCircle}>
                  读取工作项失败：{candidatesError}
                </D1Note>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      {actionError ? (
        <D1Note tone="danger" icon={AlertCircle}>
          {actionError}
        </D1Note>
      ) : null}
    </section>
  );
}