import { useEffect, useState } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { errorMessage } from "../../../../lib/errors";
import { Layers, Undo2 } from "lucide-react";
import Select from "../../../../components/ui/Select";
import {
  gameContentDesignVersionCreate,
  gameContentDesignVersionApprove,
  gameContentDesignVersionRestore,
  gameContentDesignVersionCompare,
} from "../ipc";
import type {
  GameContentDetail,
  GameContentDesignVersion,
  GameContentDesignCompare,
} from "../types";
import type { ObjectDesignVersions } from "./useObjectDesignVersions";
import { designVersionDiff } from "./designVersionDiff";

export default function ContentDesignVersions({
  detail,
  readonly,
  versions,
  onDetailChanged,
  onChanged,
  onBusyChange,
}: {
  detail: GameContentDetail;
  readonly: boolean;
  versions: ObjectDesignVersions;
  onDetailChanged: () => void;
  onChanged: () => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const projectId = detail.object.projectId;
  const canWriteLinks =
    !readonly && detail.object.lifecycleStatus !== "archived";
  const {
    designVersions,
    designTotal,
    designLoading,
    designError,
    refreshDesignVersions,
  } = versions;
  const [actionError, setActionError] = useState<string | null>(null);
  const [versionSummary, setVersionSummary] = useState("");
  const [versionAuthor, setVersionAuthor] = useState("");
  const [versionBusy, setVersionBusy] = useState(false);
  const [versionNotice, setVersionNotice] = useState<string | null>(null);
  const [compareLeft, setCompareLeft] = useState("");
  const [compareRight, setCompareRight] = useState("");
  const [comparison, setComparison] = useState<GameContentDesignCompare | null>(
    null,
  );
  const [compareBusy, setCompareBusy] = useState(false);
  useEffect(() => {
    if (designVersions.length < 2) return;
    if (compareLeft && compareRight && compareLeft !== compareRight) return;
    setCompareLeft(designVersions[1]?.id ?? "");
    setCompareRight(designVersions[0]?.id ?? "");
  }, [designVersions, compareLeft, compareRight]);

  async function handleCreateDesignVersion() {
    if (versionBusy || compareBusy) return;
    setVersionBusy(true);
    onBusyChange(true);
    setActionError(null);
    setVersionNotice(null);
    try {
      const version = await gameContentDesignVersionCreate({
        projectId,
        objectId: detail.object.id,
        summary: versionSummary.trim() || null,
        author: versionAuthor.trim() || null,
      });
      setVersionSummary("");
      setVersionNotice(
        `已保存 v${version.versionNo} 设计快照；内容哈希 ${version.contentHash.slice(0, 12)}…`,
      );
      refreshDesignVersions();
      onChanged();
    } catch (cause) {
      setActionError(errorMessage(cause));
    } finally {
      setVersionBusy(false);
      onBusyChange(false);
    }
  }

  async function handleApproveDesignVersion(version: GameContentDesignVersion) {
    if (versionBusy || compareBusy) return;
    setVersionBusy(true);
    onBusyChange(true);
    setActionError(null);
    setVersionNotice(null);
    try {
      const approved = await gameContentDesignVersionApprove(version.id);
      setVersionNotice(
        `已批准 v${approved.versionNo}；该快照此后不可原地改写。`,
      );
      refreshDesignVersions();
    } catch (cause) {
      setActionError(errorMessage(cause));
    } finally {
      setVersionBusy(false);
      onBusyChange(false);
    }
  }

  async function handleRestoreDesignVersion(version: GameContentDesignVersion) {
    if (versionBusy || compareBusy) return;
    setVersionBusy(true);
    onBusyChange(true);
    setActionError(null);
    setVersionNotice(null);
    try {
      const result = await gameContentDesignVersionRestore({
        id: version.id,
        expectedRevision: detail.object.revision,
      });
      setVersionNotice(
        `已从 v${version.versionNo} 恢复设计内容，并生成 v${result.version.versionNo} 新草案；旧版本未被覆盖。`,
      );
      onDetailChanged();
      refreshDesignVersions();
      onChanged();
    } catch (cause) {
      setActionError(errorMessage(cause));
    } finally {
      setVersionBusy(false);
      onBusyChange(false);
    }
  }

  async function handleCompareDesignVersions() {
    if (!compareLeft || !compareRight) {
      setActionError("请选择两个设计版本进行对比");
      return;
    }
    if (compareBusy || versionBusy) return;
    setCompareBusy(true);
    onBusyChange(true);
    setActionError(null);
    try {
      setComparison(
        await gameContentDesignVersionCompare(compareLeft, compareRight),
      );
    } catch (cause) {
      setComparison(null);
      setActionError(errorMessage(cause));
    } finally {
      setCompareBusy(false);
      onBusyChange(false);
    }
  }

  const designVersionSection = detail ? (
    <section className="gc-section" aria-label="设计版本">
      <h4>
        <Layers size={14} /> 设计版本
        <span className="gc-muted">共 {designTotal} 个快照</span>
        <button
          type="button"
          className="ws-btn ws-btn-quiet"
          aria-label="刷新设计版本"
          onClick={refreshDesignVersions}
          disabled={designLoading || versionBusy || compareBusy}
        >
          <RefreshCw size={13} /> 刷新
        </button>
      </h4>
      <p className="gc-muted">
        快照记录当时的字段与机制参数，不复制实现/验证状态；批准后不可原地改写，恢复旧版会生成新草案。
      </p>

      {designError ? (
        <div className="gc-alert" role="alert">
          <AlertTriangle size={14} />
          <span>{designError}</span>
          <button
            type="button"
            className="ws-btn ws-btn-quiet"
            onClick={refreshDesignVersions}
          >
            <RefreshCw size={13} /> 重试
          </button>
        </div>
      ) : designLoading ? (
        <p className="gc-muted" role="status">
          正在读取设计版本…
        </p>
      ) : designVersions.length === 0 ? (
        <p className="gc-muted">
          还没有设计快照；先保存一次当前设计，作为后续对比与恢复的基线。
        </p>
      ) : (
        <ul className="gc-design-versions" aria-label="设计版本列表">
          {designVersions.map((version) => (
            <li key={version.id} data-testid="game-content-design-version">
              <span className="gc-type">v{version.versionNo}</span>
              <span className="gc-impl-main">
                <strong>{version.summary || "未填写版本说明"}</strong>
                <span className="gc-muted">
                  {[
                    version.status === "approved" ? "已批准" : "草案",
                    version.author || "未填写作者",
                    version.createdAt,
                    `哈希 ${version.contentHash.slice(0, 12)}…`,
                  ].join(" · ")}
                </span>
              </span>
              <span
                className="gc-badge gc-impl-status"
                data-status={
                  version.status === "approved" ? "available" : "unknown"
                }
              >
                {version.status === "approved" ? "已批准" : "草案"}
              </span>
              {canWriteLinks ? (
                <>
                  {version.status === "draft" ? (
                    <button
                      type="button"
                      className="ws-btn ws-btn-quiet"
                      aria-label={`批准设计版本 v${version.versionNo}`}
                      onClick={() => void handleApproveDesignVersion(version)}
                      disabled={versionBusy || compareBusy}
                    >
                      批准
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="ws-btn ws-btn-quiet"
                    aria-label={`恢复设计版本 v${version.versionNo}`}
                    onClick={() => void handleRestoreDesignVersion(version)}
                    disabled={versionBusy || compareBusy}
                  >
                    <Undo2 size={13} /> 恢复
                  </button>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {versionNotice ? (
        <p
          className="gc-muted"
          role="status"
          data-testid="design-version-notice"
        >
          {versionNotice}
        </p>
      ) : null}

      {designVersions.length > 1 ? (
        <div className="gc-design-compare" aria-label="设计版本对比">
          <Select
            ariaLabel="对比基准版本"
            value={compareLeft || null}
            options={designVersions.map((version) => ({
              value: version.id,
              label: `v${version.versionNo} · ${version.status === "approved" ? "已批准" : "草案"}`,
            }))}
            placeholder="选择基准版本"
            onChange={setCompareLeft}
            size="sm"
          />
          <span className="gc-muted">→</span>
          <Select
            ariaLabel="对比目标版本"
            value={compareRight || null}
            options={designVersions.map((version) => ({
              value: version.id,
              label: `v${version.versionNo} · ${version.status === "approved" ? "已批准" : "草案"}`,
            }))}
            placeholder="选择目标版本"
            onChange={setCompareRight}
            size="sm"
          />
          <button
            type="button"
            className="ws-btn"
            onClick={() => void handleCompareDesignVersions()}
            disabled={
              compareBusy || versionBusy || !compareLeft || !compareRight
            }
          >
            {compareBusy ? "对比中…" : "对比"}
          </button>
        </div>
      ) : null}

      {comparison ? (
        <div className="gc-design-diff" data-testid="design-version-diff">
          <p className="gc-muted">
            对比 v{comparison.left.versionNo} → v{comparison.right.versionNo}：
            {designVersionDiff(comparison.left, comparison.right).length === 0
              ? "设计内容一致。"
              : `${designVersionDiff(comparison.left, comparison.right).length} 处变更。`}
          </p>
          {designVersionDiff(comparison.left, comparison.right).length > 0 ? (
            <ul>
              {designVersionDiff(comparison.left, comparison.right).map(
                (row) => (
                  <li key={row.label}>
                    <span className="gc-diff-label">{row.label}</span>
                    <span className="gc-diff-values">
                      <span>{row.left}</span>
                      <span aria-hidden="true">→</span>
                      <span>{row.right}</span>
                    </span>
                  </li>
                ),
              )}
            </ul>
          ) : null}
        </div>
      ) : null}

      {canWriteLinks ? (
        <div className="gc-design-form">
          <input
            className="gc-link-role"
            value={versionSummary}
            maxLength={500}
            aria-label="版本说明"
            placeholder="版本说明（可选，如：第二轮降低闪避冷却）"
            onChange={(event) => setVersionSummary(event.target.value)}
          />
          <input
            className="gc-link-role"
            value={versionAuthor}
            maxLength={120}
            aria-label="版本作者"
            placeholder="作者（可选）"
            onChange={(event) => setVersionAuthor(event.target.value)}
          />
          <button
            type="button"
            className="ws-btn"
            onClick={() => void handleCreateDesignVersion()}
            disabled={versionBusy || compareBusy}
          >
            保存设计快照
          </button>
        </div>
      ) : (
        <p className="gc-muted">
          {readonly
            ? "项目已归档，设计版本只读。"
            : "对象已归档，恢复为草稿后才能保存设计版本。"}
        </p>
      )}
    </section>
  ) : null;

  return (
    <>
      {actionError && (
        <p className="gc-alert" role="alert">
          {actionError}
        </p>
      )}
      {designVersionSection}
    </>
  );
}
