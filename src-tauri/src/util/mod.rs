//! 跨模块通用工具。
//!
//! 只收「语义唯一、口径必须一致」的小函数。同名不同义的**不进这里**：
//!
//! - `now_iso` 有四种输出口径（UTC 纳秒 / UTC 毫秒 `Z` / UTC 毫秒偏移 / 本地时区毫秒），
//!   落库字符串格式不同，合并会静默改变历史数据格式；
//! - `map_row` 七处返回类型全不同，各对应一张表，抽宏收益低于维护成本。
//!
//! `validate_text` 只收真的字符级相同的两族（严格 / 长度），另两族（`collab` 的
//! `required` 版、`commands::life` 的不 trim 版）文案与返回值不同，留在原模块。
//!
//! 判定过程与份数见 `docs/GLOBAL_REUSE_INVENTORY.md` 的 P0-6。

pub mod time;
pub mod validation;
