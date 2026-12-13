# 浏览器工作台 V2 第二轮 · 源码审计与部分修复

状态：**CONDITIONAL PASS 不成立；交付未完成（BLOCKED）**。本轮只有备份名称去重进入代码，未运行领域测试，不计为通过。

## 当前事实与边界

- Windows 本地 `main@6d1e2a673b762d7615a4fb6b06e7b60e8307a655`，共享工作树约 864 项变更（动态计数）。工作区工具确认 dirty，未返回新的执行记录。浏览器、暂存架和相关服务的审计范围内 17 个已跟踪文件已有 4,599 行新增 / 1,150 行删除，另有公共分区等未跟踪目录。未触碰归属未确认的文件，未暂存或提交。
- `src-tauri/src/commands/data/parse.rs` 在开始时无暂存或未暂存差异。本轮单独修改此文件和本报告。Rust 未编译；没有运行原生实例或读写用户数据库。

## 缺陷复核

| 项 | 当前源码 | 整改状态与边界 |
| --- | --- | --- |
| P0-01 网址保存 | `WebsiteEditorDialog.tsx` 仍为多段 IPC | 未改。需由浏览器代码所有者把 URL、名称、浏览器和分区校验与更新带入一个事务；保留 target ID，URL 改动重算 app_key，按既有 favicon 缓存所有权处理旧 Origin。 |
| P0-02 网址批量操作 | `BrowserWorkspace.tsx` 的 deleteTargets、batchFavorite 逐条写入，异常路径未尝试权威刷新 | 未改。先完成全成员校验再在事务内写入；前端区分写入和刷新结果、锁住重复点击。 |
| P0-03 剪贴板 | saveClipboard 的 slice(0, MAX_ASSIGN) 确实截断，随后逐条写入再整体归组 | 未改。优先复用 P0-01 的事务验证实现有明确结果的批量写入，不能单纯把截断改成分片后吞掉结果。 |
| P1-01 查看完整网址 | viewFullUrl 调用 copyText 后将完整地址写入提示 | 未改。隔离完整地址对话框；默认文本和 Tooltip 不展示参数值。 |
| P1-02 失效分区 | browserModel 的计数和看板已按有效集合回退，单组查找仍直接判断 groupId | 未改。需给过滤和一键打开复用同一真实分区集合。 |
| P1-03 排序 | browser_groups 的分区 reorder 在严格集合校验前调用 normalize_ids | 未改。分区重排应传原数组，明确拒绝空白/重复/未知/虚拟 ID，保留原事务。 |
| P1-04 导入 | parse 已检查分区 ID 唯一性、引用、非 URL 类型和外观键，但缺名称唯一与保留名称 | 已增加基于公共 group_name_key 的去重。保留名称仍待共享该域既有 RESERVED_NAMES，避免再定义一张列表；其所在 browser_groups.rs 已有大量未确认归属的修改。 |
| P1-05 Unicode | 浏览器使用 group_name_key，暂存架创建/重命名还是 COLLATE NOCASE。公共键是 trim＋Unicode 小写，尚不含规范化等价 | 未改。需在两域协作后加同一比较规则及历史重名处理，不更改表边界。 |
| P1-06 分区交互 | 公共 GroupManager/GroupSection 存在硬编码 ARIA，管理器拖拽绑定整行 | 未改。保留暂存架原生手势边界；等公共层写入归属确认再调整。 |

浏览器和暂存架实际共用 GroupManager 与视觉映射；浏览器也使用 GroupSection、useGroupCollapseState 和 useGroupDragSession，未发现暂存架页面实际接入这些入口。暂存架是否复用应先隔离分页、默认分区和 OLE/Alt 投递，本轮不重构。原 `grouping-system.md` 为未跟踪共享文件，未覆盖。

## 事务及证据

本轮未增加事务或迁移。JSON 与分块 JSONL 均经 parse_and_validate_src 预检；验证不会写入数据库。新增测试经真正导入预检入口使用内存数据库，覆盖 ASCII/Unicode 大小写折叠、中文前后空白、不同名称及旧备份无分区。该测试尚未执行。

| 检查 | 实际结果 |
| --- | --- |
| rustfmt --edition 2021 src-tauri/src/commands/data/parse.rs | 退出 0 |
| git diff --check（本轮 tracked 文件） | 退出 0 |
| npm typecheck、浏览器/公共分区/暂存架 Vitest、arch:guard、docs:check | 本专项未运行；避免与主任务测试争用 |
| Rust 定向测试 / cargo check | NOT_RUN；未启动构建 |
| Windows 原生矩阵与截图 | NOT_RUN；无独立运行证据 |

剩余风险：在 P0 修复与回归前，网址编辑、批量操作仍可能部分提交，超过 200 条仍会静默截断。不要将本轮解析器修复视作整个浏览器工作台验收。
