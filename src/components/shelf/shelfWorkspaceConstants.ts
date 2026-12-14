// 暂存架的固定标识与口径常量。
//
// `UNGROUPED_BOARD_ID` 同时是前端 board id 与后端「未分组」逻辑分区的镜像，
// 两处必须一致；拖放路由快照上限也在这里，便于一次性看清内存边界。
/** 分区看板里「未分组」虚拟区域的 DOM 标识；Store 侧对应 `group_id = "none"`。 */
export const UNGROUPED_BOARD_ID = "__none__";
export const DEFAULT_SHELF_GROUP_ID = "shelf-default";
/** 拖入路由快照只保留最近几次，避免迟到载荷永久占内存。 */
export const MAX_DROP_ROUTE_SNAPSHOTS = 8;
