// 暂存架分区头：固定文件夹区与文件区共用，计数与侧栏同源。
import type { ReactNode } from "react";
/** 分区头：固定文件夹 / 文件两区共用；计数由当前筛选结果得出，与侧栏同源。 */
export function ShelfSectionHead({
  icon,
  title,
  description,
  count,
  action,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  count: number;
  action?: ReactNode;
}) {
  return (
    <div className="shelf-section-head">
      <span className="shelf-section-icon" aria-hidden="true">{icon}</span>
      <h2 className="shelf-section-title">{title}</h2>
      <p className="shelf-section-desc">{description}</p>
      <span className="shelf-section-count">共 {count} 个</span>
      {action}
    </div>
  );
}
