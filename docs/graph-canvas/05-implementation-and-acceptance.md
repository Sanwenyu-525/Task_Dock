# 公共画布与小说知识图谱实施与验收

> 执行基线：本地 main @76a432c4216012099e1bd44deead2a963f70b2f2，共享工作树有其他任务改动。
> 工程包 SHA-256：`df7a42621300923082cccc0ddbb67927650004223e10cd97b0b134c6894b593d`。
> ADR-0030 记录实施决策，不等于功能上线；ADR-0029 不变。

## 进度

P0 工程包已按白名单并入仓库并链接文档索引。后续按 `04` 分阶段核验，未验证项不得标记通过。原包事实基线与当前执行基线分开。

## 实施记录（当前验收范围）

| 阶段 | 状态和边界 |
|---|---|
| P0 文档与基线 | 已并入，并更新总文档、ADR、Visual Workbench 与小说归属目录。改动前四套定向测试 45 项通过。 |
| P1 公共画布 | 公共 Hook/组件提供受控 CSS 像素 pan、world 坐标、滚轮锚点缩放、适应画布和指针生命周期；GraphEditor 保留编辑、草稿、保存、撤销重做、AI 提议、主题节点语义和 Rust SVG。GraphContent/IPC/数据库未改。 |
| P2 小说只读全局子图 | 人物/世界观名称空间、方向边、同端点多边、仅唯一且库存可核对时派生成员边、确定性布局。保留列表和层级图。可选择边看来源、方向与说明，清楚区分没有数据、无边、筛选无结果和失败。 |
| P3 人物关系分页 | 同名 novel_character_relation_list；无 limit/offset 的旧调用输出仍只有 relations；分页响应附 limit、offset、total、hasMore，使用同一 SQLite 读事务的列表和计数。小说面板独立游标、请求代次和错误恢复；Rust 实际测试尚未运行。 |
| P4 叙事来源 | 显式启用，分别读取场景、时间线、故事规划、章节元数据。使用真实 ID 映射场景视角/地点/link、时间事件地点/实体 link/事件关系/叙事呈现、大纲父节点/章节/剧情线。不同来源错误/重试隔离。未加载或不可解析的引用计入提示，不伪造对象。读取章节列表摘要，不读取正文。 |
| P5 对象跳转与路径 | 可见子图默认有向，支持反向探索并标记反向；选择章节用项目壳既有正文精确定位，人物、设定、场景、事件、剧情线、大纲暂仅切换模块且明确说明。更广泛对象定位需要另行接入目标面板，不声称已完成。 |
| P6 原生矩阵 | 未通过最终门禁：两次原生脚本预演使用的是改动前 Debug，分别遇到项目导航、主窗就绪超时，不能当作本轮验收。当前 Debug 构建排队时主动撤销。400级别图、DPI、多主题与正式原生矩阵以后由同一产物串行验证。 |

## 验证与退出码

- [原定向基线](evidence/20261204/initial-vitest.log)：45/45，0。
- [GraphEditor / 公共画布定向集合](evidence/p1-shared-20261204/final.log)：30/30，0；[P1 TypeScript](evidence/p1-shared-20261204/typecheck.log) 0。
- [小说面板/纯投影/来源回归](evidence/20261204/novel-graph-final-vitest.log)：52/52，0。其后补全了两处测试夹具类型，尚未重跑该集。独立[叙事来源](evidence/20261204/narrative-providers-vitest.log) 3/3，0，与 52 项有交集，不相加。
- [关系 IPC 和既有前端调用方](evidence/20261204/relation-paging-legacy-vitest.log)：69/69，0。
- [三个画布样式文件](evidence/20261204/styles-graph-guard.log)：0，无新增字面量。
- [最近一次全仓 TypeScript](evidence/20261204/typecheck.log)：2，两个新增测试夹具类型错误已改为完整类型，未重跑最终组合。
- [Rust 定向测试命令](evidence/20261204/relation-paging-cargo.log)：编译时为减轻资源压力取消，退出 1，**0 项执行**，不计通过。现有用户 Dev 构建没有停止。
- [Debug 排队记录](evidence/20261204/debug-build.log)：为避免与用户 Dev 重复构建，在实际编译前取消，退出 1。
- [文档检查](evidence/20261204/docs-check.log)：报告模式 0；[严格模式](evidence/20261204/docs-check-strict.log) 1。报告保留全仓实际诊断。
- [原生预演 1](evidence/20261204/native-harness-preflight-1.log)、[原生预演 2](evidence/20261204/native-harness-preflight-2.log)：1，不是生产验收。正式脚本在 [native-graph.mjs](evidence/20261204/native-graph.mjs)。

## 修改边界与下一步

- 共享视口代码与测试在 src/components/graph-canvas/，Visual Workbench 适配只改 GraphEditor 与相应样式/测试。
- 小说图谱在 SettingsGraphPanel、settingsGraph.css、novelGraph/ 及测试；Rust/Bridge 分页限定在 novel_workspace 与 relationIpc。没有新命令路由、迁移、关系表或依赖。
- 本地 main 未暂存、提交或推送这些改动；保留共享树其他文件。当前后端完工以实际测试为准，不把出现编译警告视为测试已执行。
- 在用户 Dev 仍工作时不再起另一份 Cargo 或原生 WebView；先核实其 Debug 产物与实际后端源码。此工作树不保证可复现的全量快照，新增验证必须记录 HEAD、受影响源码与二进制 SHA。最终 TypeScript、Rust 新分页测试、原生矩阵及更广泛对象导航均不能推断为通过。Release 未测。

## 2026-12-04：复用产物的续验

- 同一份 Windows MSVC Rust 测试产物，小说域 27/27 通过，明确包含兼容旧响应和完整分页的专项用例，exit 0：[Rust 日志](evidence/20261204/rust-shared.log)。先前取消的尝试仍保留。
- 复用 `206125578507…` Windows Debug，真实 Tauri 分页 2/2/1、键盘选点与选边、缩放与适应画布，以及明暗各 5 档 CSS 宽度，合计 13/13，0 页面异常、10 张截图：[原生结果](evidence/20261204/current-dev/evidence.json)、[日志](evidence/20261204/native-current.log)。验收过程中取证代码指纹不变。
- 全仓类型检查已在同一工作树的串行联合验收中复跑，exit 0：[日志](../visual-workbench/evidence/round3-final-20261204/typecheck-rerun.log)。这是当时工作树结果，不覆盖之后新增的布局改动。
- 400 对象压力、额外系统 DPI、其他对象的精确导航、Release 仍未验证或不在本轮实现范围；不能把 6 人合成原生数据当成 400 对象压力测试。

## 大数据续验

隔离 Windows Debug 通过真实 IPC 写入 400 人物、399 条人物关系；分页无重复，界面读完后为 401 节点、400 条边（含势力投影）。缩放、适应画布、键盘选中末尾人物通过。2 项通过，退出 0：[日志](evidence/20261204/native-400.log)、[结果](evidence/20261204/scale-400-dev-verified/evidence.json)、[截图](evidence/20261204/scale-400-dev-verified/400-people-native.png)。初次未翻完关系分页的日志保留。额外 DPI 与 Release 未测。
