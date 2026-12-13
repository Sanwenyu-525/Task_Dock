//! 对比对话框的左右两侧：来源目录、目标窗格切换与扫描深度。

import { useLocale } from "../../hooks/useLocale";
import { Select } from "../ui";
import type { CompareRequest, CompareTarget } from "./folderCompareTypes";

interface Props {
  request: CompareRequest;
  target: CompareTarget | null;
  depth: string;
  depthOptions: Array<{ value: string; label: string }>;
  onSelectTarget: (paneId: string) => void;
  onDepthChange: (value: string) => void;
}

export default function FolderCompareTargets(props: Props) {
  const { request, target, depth, depthOptions, onSelectTarget, onDepthChange } = props;
  const { t } = useLocale();

  return (
      <div className="fw-compare-panes">
        <div className="fw-compare-pane">
          <span className="fw-compare-label">{t("fw.compare.left")}</span>
          <span className="fw-compare-name">{request.sourceLabel}</span>
          <span className="fw-compare-path" title={request.sourceDir}>
            {request.sourceDir}
          </span>
        </div>
        <div className="fw-compare-pane">
          <span className="fw-compare-label">{t("fw.compare.right")}</span>
          <div className="fw-compare-targets">
            {request.targets.map((item) => (
              <button
                key={item.paneId}
                type="button"
                className={`fw-compare-target${target?.paneId === item.paneId ? " is-active" : ""}`}
                onClick={() => onSelectTarget(item.paneId)}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div className="fw-compare-depth">
            <span>{t("fw.compare.depth")}</span>
            <Select
              value={depth}
              options={depthOptions}
              onChange={onDepthChange}
              ariaLabel={t("fw.compare.depth")}
              size="sm"
            />
          </div>
          <span className="fw-compare-path" title={target?.dir}>
            {target?.dir}
          </span>
        </div>
      </div>
  );
}
