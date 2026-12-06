export const STATUS_DEFINITIONS: Record<string, readonly (readonly [string, string])[]> = {
  issue: [["open", "待处理"], ["triaged", "已分诊"], ["in_progress", "进行中"],
    ["resolved", "已解决"], ["verified", "已验证"], ["closed", "已关闭"], ["archived", "已归档"]],
  feature: [["planned", "待开始"], ["in_progress", "进行中"], ["review", "评审中"],
    ["completed", "已完成"], ["blocked", "受阻"], ["paused", "已暂停"]],
  task: [["pending", "待办"], ["completed", "已完成"]],
  collab_plan: [["draft", "草稿"], ["in_review", "待审阅"], ["changes_requested", "待修改"],
    ["approved", "已批准"], ["developing", "进行中"], ["accepting", "待验收"],
    ["completed", "已完成"], ["archived", "已归档"]],
};
export const LIFECYCLE_NATIVE_STATUS_LABELS: Readonly<Record<string, string>> = Object.fromEntries(Object.values(STATUS_DEFINITIONS).flat());
