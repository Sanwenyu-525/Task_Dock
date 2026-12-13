//! 对比结果表：加载/空态与逐行状态、左右大小；只有「仅左/仅右」可勾选复制。

import { Checkbox } from "../ui";
import { useLocale } from "../../hooks/useLocale";
import { formatSize } from "../../lib/filesWorkspace/fileMeta";
import type { CompareItem } from "../../lib/filesWorkspace/folderCompare";
import { STATUS_KEY } from "./folderCompareTypes";

interface Props {
  loading: boolean;
  complete: boolean;
  items: CompareItem[];
  selected: ReadonlySet<string>;
  onToggleItem: (name: string, checked: boolean) => void;
}

export default function FolderCompareTable(props: Props) {
  const { loading, complete, items, selected, onToggleItem } = props;
  const { t } = useLocale();

  return (
    <>
    {loading ? (
      <p className="fw-compare-empty">{t("fw.compare.loading")}</p>
    ) : items.length === 0 ? (
      complete ? <p className="fw-compare-empty">{t("fw.compare.empty")}</p> : null
    ) : (
      <div className="fw-compare-table" role="table" aria-label={t("fw.compare.tableAria")}>
        <div className="fw-compare-row is-head" role="row">
          <span role="columnheader" aria-label={t("fw.compare.select")} />
          <span role="columnheader">{t("fw.compare.columnName")}</span>
          <span role="columnheader">{t("fw.compare.columnStatus")}</span>
          <span role="columnheader">{t("fw.compare.columnLeft")}</span>
          <span role="columnheader">{t("fw.compare.columnRight")}</span>
        </div>
        {items.map((item) => {
          const selectable = complete && (item.status === "leftOnly" || item.status === "rightOnly");
          return (
            <div key={item.name} className={`fw-compare-row is-${item.status}`} role="row">
              <span role="cell">
                {selectable ? (
                  <Checkbox
                    checked={selected.has(item.name)}
                    ariaLabel={t("fw.compare.selectItem", { name: item.name })}
                    onChange={(checked) => onToggleItem(item.name, checked)}
                  />
                ) : null}
              </span>
              <span className="fw-compare-name-cell" role="cell" title={item.detail ?? item.name}>
                {item.name}
                {item.detail && item.detail !== item.name ? (
                  <span className="fw-compare-detail"> · {item.detail}</span>
                ) : null}
              </span>
              <span className="fw-compare-status" role="cell">
                <span className={`fw-compare-dot is-${item.status}`} aria-hidden="true" />
                {t(STATUS_KEY[item.status])}
              </span>
              <span className="fw-compare-size" role="cell">
                {item.left ? formatSize(item.left.size) : "—"}
              </span>
              <span className="fw-compare-size" role="cell">
                {item.right ? formatSize(item.right.size) : "—"}
              </span>
            </div>
          );
        })}
      </div>
    )}
    </>
  );
}
