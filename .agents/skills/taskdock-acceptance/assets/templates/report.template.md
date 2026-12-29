# task_dock｜<任务名> 验收

- 结论：通过 / 部分通过 / 不通过 / 证据不足（附对应机器标签）
- 集成操作：未变更 / pass / fail（仅已授权且满足构建条件的 Release 可写入，部分通过或证据不足保持原状态）
- 验收模式：Dev 功能验收 / Release 正式验收（二选一，勿混写）
- 范围 / 版本 / 原始需求：
- 工作树状态 / 并行修改：
- Git HEAD / 运行模式（Debug/Release）/ 实际运行 exe：
- 隔离数据目录（TASK_DOCK_DATA_DIR / WEBVIEW2_USER_DATA_FOLDER）：
- 证据落点：tmp/acceptance/<task-name>/（原始证据）。Release 正式登记另记 <构建目录>/acceptance/<任务>.json 和 buildId

## 主要发现（按 P0–P3）
- 问题：
- 内部状态：UNIMPLEMENTED / PARTIAL / IMPLEMENTED_UNVERIFIED / AUTOMATED_VERIFIED / NATIVE_VERIFIED / DEFECT / ENVIRONMENT BLOCKED
- 触发条件 / 预期 / 实际：
- 文件或命令证据：
- 根因：已确认 / 待查
- 修复建议与回归用例：

## 验证
| 目标 | A–F 通道 | 实际命令 / 动作 | 结果 | 证据路径 | 未覆盖边界 |
|---|---|---|---|---|---|

## 未验证项与遗留风险
- 未执行、ENVIRONMENT BLOCKED：
- 产物路径：
