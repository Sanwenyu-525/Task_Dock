//! 任务统计与效率分析（`tasks.stats-trends`）。
//!
//! 设计边界（验收时必须如实披露，不扩大口径）：
//! - 只统计**可精确计算**的事实：真实发生的完成动作（完成事件）、本期到期发生次数。
//! - 不产出「效率评分」「AI 评分」等没有数据支撑的指标；完成数量不等于效率。
//! - 完成率 / 逾期率的分母固定为**本期到期任务数**，口径原文随响应返回给前端展示。
//! - 完成事实的唯一来源是 `task_completion_events`：普通任务完成时写入；
//!   重复任务完成后任务保持 `pending` 并推进到下一期，只有事件表能还原
//!   「哪一期在何时被完成」。重复任务的历史期次在升级前不可还原，**不做伪造回填**。
//! - 本地时区：日历边界在 Rust 用 `Local` 计算成 UTC 瞬间后下推 SQL，
//!   不依赖 SQLite `date()`（它是 UTC），跨日 / 跨月 / 跨年不会错位。
//! - 查询范围有界：只读取趋势窗口内的事件与本期/趋势窗口内到期的任务，
//!   不做全表扫描、不轮询；前端只在统计子视图打开时按需调用。

use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Datelike, Duration, Local, MappedLocalTime, NaiveDate, TimeZone, Utc};

use rusqlite::Connection;

use serde::Serialize;

use crate::db::Db;

use crate::error::{AppError, AppResult};

/// 指标口径（唯一来源：前端原样展示）。
pub const DEFINITIONS: AnalyticsDefinitions = AnalyticsDefinitions {
    completed: "完成数量：范围内真实发生的完成动作。普通任务每次勾选完成记 1 次；重复任务每完成一期记 1 次（任务本身保持未完成并推进到下一期）；同一任务的同一期次只计 1 次。",
    completion_rate: "完成率 = 本期到期任务中已完成的数量 / 本期到期任务数。分母含本期尚未到期的任务，因此本期未结束时它是「当前进度」而不是最终结果；分母只统计仍可还原的到期期次，history_complete=false 时实际到期期次可能更多、完成率可能偏高。",
    overdue_rate: "逾期率 = 本期到期任务中逾期的数量 / 本期到期任务数。逾期指：完成时间晚于截止时间，或仍未完成且截止时间已过（本期尚未到期的任务不算逾期）；分母只统计仍可还原的到期期次，history_complete=false 时可能偏高。",
    trend: "趋势按本地日历分桶：日视图近 14 天、周视图近 12 周（周一为一周起点）、月视图近 12 个月。完成与逾期同为计数，共用刻度；历史分桶同样受下面「历史限制」影响。",
    distribution: "分类 / 优先级分布按「完成事件发生时的快照」统计；分类为空显示为「未分类」。这是完成分布，不代表各分类的整体效率。",
    history: "历史限制：完成数量来自真实完成事件（普通任务每次完成记 1 次，重复任务每完成一期记 1 次）；到期分母只统计仍可还原的期次。重复任务被调度器自动推进、停机/休眠后补偿跳过、或用户主动改期时，被跳过的期次没有独立记录，无法可靠还原，也不会伪造回填；检测到这类缺失时 history_complete=false，前端会标注「不完整统计」。升级前重复任务的历史完成期次同样无法还原；升级前已完成的普通任务按数据库中真实的 completed_at 回填。",
};

#[cfg(test)]
mod tests;

mod part_01;
mod part_02;

pub use part_01::*;
pub use part_02::*;
