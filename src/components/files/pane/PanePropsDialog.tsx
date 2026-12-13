//! 文件属性对话框：名称、类型、大小/子项数、三个时间、属性代码与完整路径。
//! 从 FilePane.tsx 抽出（2026-12-13 巨型文件拆分）：纯展示，数据由窗格按需拉取。

import type { FsStat } from "../../../lib/bridge";
import { CATEGORY_LABEL, formatSize } from "../../../lib/filesWorkspace/fileMeta";
import { useLocale } from "../../../hooks/useLocale";
import { Dialog } from "../../ui/Dialog";
import FolderSizeSummary from "../FolderSizeSummary";
import { ATTRIBUTE_LABEL_KEYS } from "./paneTypes";

export interface PanePropsDialogProps {
  open: boolean;
  propsData: FsStat | null;
  pageActive: boolean;
  onClose: () => void;
}

export default function PanePropsDialog({ open, propsData, pageActive, onClose }: PanePropsDialogProps) {
  const { t } = useLocale();
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("fw.props.title")}
      size="sm"
      ariaLabel={t("fw.props.title")}
      footer={
        <button type="button" className="btn" onClick={onClose}>
          {t("common.close")}
        </button>
      }
    >
      {propsData && (
        <>
          <dl className="fw-props">
            <div>
              <dt>{t("fw.props.name")}</dt>
              <dd>{propsData.path.split(/[\\/]/).filter(Boolean).pop()}</dd>
            </div>
            <div>
              <dt>{t("fw.props.kind")}</dt>
              <dd>
                {propsData.kind === "dir"
                  ? CATEGORY_LABEL.folder
                  : propsData.kind === "link"
                    ? CATEGORY_LABEL.link
                    : CATEGORY_LABEL.other}
              </dd>
            </div>
            <div>
              <dt>{t("fw.props.size")}</dt>
              <dd>
                {propsData.kind === "dir"
                  ? propsData.childCount == null
                    ? t("fw.props.childCountUnavailable")
                    : t("fw.props.childCount", { count: propsData.childCount })
                  : formatSize(propsData.size)}
              </dd>
            </div>
            <div>
              <dt>{t("fw.props.modified")}</dt>
              <dd>{propsData.modifiedMs ? new Date(propsData.modifiedMs).toLocaleString() : "—"}</dd>
            </div>
            <div>
              <dt>{t("fw.props.accessed")}</dt>
              <dd>{propsData.accessedMs ? new Date(propsData.accessedMs).toLocaleString() : "—"}</dd>
            </div>
            <div>
              <dt>{t("fw.props.created")}</dt>
              <dd>{propsData.createdMs ? new Date(propsData.createdMs).toLocaleString() : "—"}</dd>
            </div>
            <div>
              <dt>{t("fw.props.attributes")}</dt>
              <dd>
                {/* 旧夹具/后端缺字段时按空数组兜底：一个缺失字段不得让整个对话框崩进 error boundary。 */}
                {(propsData.attributes ?? []).length > 0
                  ? (propsData.attributes ?? [])
                      .map((attr) => {
                        const key = ATTRIBUTE_LABEL_KEYS[attr as keyof typeof ATTRIBUTE_LABEL_KEYS];
                        return key ? t(key) : attr;
                      })
                      .join("、")
                  : t("fw.props.attributesEmpty")}
              </dd>
            </div>
            <div>
              <dt>{t("fw.props.path")}</dt>
              <dd className="fw-props-path">{propsData.path}</dd>
            </div>
          </dl>
          {propsData.kind === "dir" && <FolderSizeSummary key={propsData.path} path={propsData.path} active={pageActive} />}
        </>
      )}
    </Dialog>
  );
}
