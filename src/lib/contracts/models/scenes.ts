//! 从 `models.ts` 拆出的场景工作区契约。
//!
//! 本文件只含类型，不放运行时代码；由 `models.ts` barrel 汇总，外部继续从 `contracts/models` 导入。

/** 场景内的应用目标：优先引用已登记导航目标，否则用 exe 路径直启。 */
export interface ScenarioAppTarget {
  targetId?: string;
  exePath?: string;
  args?: string;
  displayName?: string;
}

/** 场景摘要（列表用）。 */
export interface ScenarioSummary {
  id: string;
  name: string;
  icon: string | null;
  appCount: number;
  urlCount: number;
  folderCount: number;
  linkedWorkflowId: string | null;
  lastEnteredAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 场景详情（编辑 / 进入前确认用）。 */
export interface ScenarioDetail extends ScenarioSummary {
  apps: ScenarioAppTarget[];
  urls: string[];
  folders: string[];
  snapshotId: string | null;
  /** 暂存架文件/文件夹的稳定条目 ID；不保存或回传文件路径。 */
  shelfItemIds: string[];
}

/** 场景保存载荷：id 为空表示新建；name 必填。 */
export interface ScenarioSaveInput {
  id?: string;
  name: string;
  icon?: string | null;
  apps: ScenarioAppTarget[];
  urls: string[];
  folders: string[];
  linkedWorkflowId?: string | null;
  snapshotId?: string | null;
  /** 整体替换当前场景关联的暂存架文件/文件夹 ID。 */
  shelfItemIds?: string[];
}

/** 一键进入的逐项结果：单失败不阻断，缺失降级 skipped。 */
export interface ScenarioEnterItemResult {
  kind: "app" | "url" | "folder" | "snapshot" | "workflow";
  label: string;
  status: "ok" | "skipped" | "failed";
  detail?: string;
}

export interface ScenarioEnterResult {
  items: ScenarioEnterItemResult[];
  startedAt: string;
  /** 计划项总数（含未执行的剩余项）；items 只包含已处理项。 */
  total: number;
  /** 因用户取消提前停止；已启动的应用/网页/目录/工作流/现场恢复不回滚。 */
  cancelled: boolean;
  /** 超过整体预算（120s）提前停止；已启动项不回滚。 */
  timedOut: boolean;
}
