import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { errorMessage } from "../../../../lib/errors";
import { gameContentImpactAnalysis } from "../ipc";
import {
  gameContentImplementationKindLabel,
  type GameContentImpact,
} from "../types";
import { itemStatusLabel } from "../common";
import { implementationStatusText, linkStatusText } from "./contentLabels";

export default function ContentImpact({
  projectId,
  objectId,
  revision,
}: {
  projectId: string;
  objectId: string;
  revision: number;
}) {
  const [impact, setImpact] = useState<GameContentImpact | null>(null);
  const [impactLoading, setImpactLoading] = useState(true);
  const [impactError, setImpactError] = useState<string | null>(null);
  const [impactToken, setImpactToken] = useState(0);

  const handleRefreshImpact = useCallback(
    () => setImpactToken((n) => n + 1),
    [],
  );
  useEffect(() => {
    if (!objectId) {
      setImpact(null);
      setImpactError(null);
      return;
    }
    let cancelled = false;
    setImpactLoading(true);
    setImpactError(null);
    gameContentImpactAnalysis({ projectId, objectId })
      .then((res) => {
        if (!cancelled) setImpact(res);
      })
      .catch((cause) => {
        if (cancelled) return;
        setImpact(null);
        setImpactError(errorMessage(cause));
      })
      .finally(() => {
        if (!cancelled) setImpactLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, objectId, impactToken, revision]);

  const impactSection = (
    <section className="gc-section" aria-label="影响分析">
      <h4>
        <AlertTriangle size={14} /> 影响分析
        <button
          type="button"
          className="ws-btn ws-btn-quiet"
          aria-label="刷新影响分析"
          onClick={handleRefreshImpact}
          disabled={impactLoading}
        >
          <RefreshCw size={13} /> 刷新
        </button>
      </h4>
      <p className="gc-muted">
        只读当前对象的直接关联：事项、资源、实现引用、构建与测试；未关联记录不推测纳入。
      </p>
      {impactError ? (
        <div className="gc-alert" role="alert">
          <AlertTriangle size={14} />
          <span>{impactError}</span>
          <button
            type="button"
            className="ws-btn ws-btn-quiet"
            onClick={handleRefreshImpact}
          >
            <RefreshCw size={13} /> 重试
          </button>
        </div>
      ) : impactLoading ? (
        <p className="gc-muted" role="status">
          正在汇总影响面…
        </p>
      ) : impact ? (
        <>
          <div
            className="gc-impact-counts"
            data-testid="game-content-impact-counts"
          >
            <span>设计版本 {impact.designVersionCount}</span>
            <span>事项 {impact.itemCount}</span>
            <span>资源 {impact.assetCount}</span>
            <span>实现引用 {impact.implementationCount}</span>
            <span>构建 {impact.buildCount}</span>
            <span>测试 {impact.testCount}</span>
          </div>
          <div className="gc-impact-grid">
            <div>
              <strong>关联事项</strong>
              {impact.items.length === 0 ? (
                <p className="gc-muted">无</p>
              ) : (
                <ul>
                  {impact.items.map((row) => (
                    <li key={row.id}>
                      {row.targetTitle}
                      <span className="gc-muted">
                        {" "}
                        · {itemStatusLabel(row.targetStatus)}
                        {row.role ? ` · ${row.role}` : ""}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <strong>关联文件</strong>
              {impact.assets.length + impact.implementations.length === 0 ? (
                <p className="gc-muted">无</p>
              ) : (
                <ul>
                  {impact.assets.map((row) => (
                    <li key={row.id}>
                      {row.targetTitle}
                      <span className="gc-muted"> · {linkStatusText(row)}</span>
                    </li>
                  ))}
                  {impact.implementations.map((row) => (
                    <li key={row.id}>
                      {row.targetTitle}
                      <span className="gc-muted">
                        {" "}
                        · {gameContentImplementationKindLabel(row.kind)} ·{" "}
                        {implementationStatusText(row.targetStatus)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <strong>构建记录</strong>
              {impact.builds.length === 0 ? (
                <p className="gc-muted">无</p>
              ) : (
                <ul>
                  {impact.builds.map((row) => (
                    <li key={row.id}>
                      {row.target}
                      <span className="gc-muted">
                        {" "}
                        · {row.status} · {row.builtAt}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <strong>测试记录</strong>
              {impact.tests.length === 0 ? (
                <p className="gc-muted">无</p>
              ) : (
                <ul>
                  {impact.tests.map((row) => (
                    <li key={row.id}>
                      {row.title}
                      <span className="gc-muted">
                        {" "}
                        · {row.result} · 缺陷 {row.defectCount}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </>
      ) : (
        <p className="gc-muted">暂无影响面数据。</p>
      )}
    </section>
  );

  return impactSection;
}
