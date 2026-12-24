//! 从 `models.ts` 拆出的统一工作台导航协议契约。
//!
//! 本文件只含类型，不放运行时代码；由 `models.ts` barrel 汇总，外部继续从 `contracts/models` 导入。

/** 全局搜索结果定位载荷（跨窗）：导航提交后工作台复用搜索定位链路（pendingLocate）。 */
export interface WorkbenchNavLocate {
  category: string;
  id: string;
  kind?: string | null;
  parentId?: string | null;
  workspaceProjectId?: string | null;
  keyword?: string | null;
}

/** 目标功能 ID：与导航注册中心/Tab 一致；`home` 为工作台首页。 */
export interface WorkbenchNavTarget {
  tab: string;
  projectId?: string | null;
  taskId?: string | null;
  objectId?: string | null;
  /** Agent 通知的精确定位上下文。 */
  sourceId?: string | null;
  sessionId?: string | null;
  refId?: string | null;
  /** 开发项目 ID，与工作空间 projectId 独立。 */
  devProjectId?: string | null;
  /**
   * 合并入口子页（如 collection 的 inbox/shelf/notes）；roadmap 可用 plan:<计划 ID> 精确定位；
   * workspace 可用 `new-project` 让工作台在导航成功后自动打开「新建项目」弹层。
   */
  sub?: string | null;
  /** 胶囊全局搜索等跨窗入口的结果定位：导航成功后由工作台消费。 */
  locate?: WorkbenchNavLocate | null;
}

export interface WorkbenchNavRequest {
  requestId: number;
  target: WorkbenchNavTarget;
}

/** 导航回执终态；`pending` 之后工作台还会再发一条最终结果。 */
export type WorkbenchNavStatus = "succeeded" | "pending" | "cancelled" | "failed";

export interface WorkbenchNavAck {
  requestId: number;
  status: WorkbenchNavStatus;
  error: string | null;
}

/** 跨窗口导航回执的终态；`pending` 之后主窗口还会再发一条最终回执。 */
export type OpenDevWorkbenchStatus = "pending" | "succeeded" | "cancelled" | "failed";

export interface OpenDevWorkbenchAck {
  requestId: number;
  ok: boolean;
  pending: boolean;
  status?: OpenDevWorkbenchStatus;
  error: string | null;
}
