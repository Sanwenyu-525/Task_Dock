# Task Dock 文档治理第二轮整改独立验收报告（DOC-GOV-2026-002）

> 文档状态：Active
> 文档类型：Acceptance Report
> 责任模块：Documentation Governance
> 维护角色：Architecture Governance Maintainer
> 最后更新：2026-11-30
> 最后源码核对：2026-11-30
> 核对基准：`main@da6d98e` + 当前工作区（在途修改单独标注）
> 适用范围：Shared
> 事实依据：本报告第 8 节命令输出与 `tmp/acceptance/doc-gov-2026-002/` 日志
> 替代关系：不替代第一轮 `DOCUMENTATION_GOVERNANCE_ACCEPTANCE.md`；历史结论保持原样

## 1. 结论

本轮七项整改的文档与检查器改动均已完成，检查器回归测试 28/28 通过，全仓脚本测试最终复跑通过；数据库文档已按 `da6d98e` 的已提交事实与当前工作区在途修改分别登记。

但工作区整体 `npm run docs:check:strict` 当前仍失败，原因是**其他 Agent 正在修改的 `docs/ai-capability-center/README.md`** 引用了两个尚未创建的目标（09 功能矩阵、2026-11-30 验收证据）。这两个错误不在本任务文件范围，不能通过扩大忽略范围、批量标 Archived 或改他人文档来消除。因此本报告提交主 Agent 独立验收，**不自行宣布治理规范生效，也不解除开发冻结**；严格检查待该文档所有者补齐目标或协调后再复跑。

建议独立验收结论：**CONDITIONAL PASS（仅剩外部并发文档阻塞）**。本报告不代替主 Agent 的最终结论。

## 2. 基线与工作区

| 项 | 值 |
|---|---|
| 仓库 | `D:\Develop\task_dock` |
| 验收基准 | `da6d98e` |
| 本轮开始时 HEAD | `da6d98e` |
| 工作区状态 | 存在其他 Agent 的未提交/未跟踪修改；本任务只暂存自己的文件 |
| 本轮写入范围 | 文档、`scripts/docs-check.mjs`、`scripts/docs-check.test.mjs`；未改业务源码、迁移、接口、UI、样式 |
| 检查器依赖 | 仅 Node 内置模块，零第三方依赖 |

## 3. 数据库文档事实同步（GOV-R2-01）

`docs/architecture/DATABASE_ARCHITECTURE.md` 已从 v101/v102、168/172 的旧口径更新为当前事实，并区分四类状态：

| 事实 | 已提交 HEAD `da6d98e` | 当前工作区 | 说明 |
|---|---|---|---|
| 桌面迁移最新版本 | v117 | v118 | 工作区 v118 为其他 Agent 未提交的能力中心 Skill 迁移，`crate::capability::schema::MIGRATION_118` |
| 桌面迁移顶层条目 | 115 | 116 | 编号 1–86、88、89、90–109、111–117；缺口 v87、v110；v89 登记在 v88 之前（兼容已落库 v88） |
| 移动端迁移最新版本 | v12 | v12 | `apps/mobile/src/db/schema.ts`，v1–v12 共 12 条 |
| 备份表登记规则 | 210 | 210 | `src-tauri/src/commands/backup.rs` 顶层 `rule!` 计数，表名无重复 |

文档明确登记：工作区在途修改未提交、未集成、未发布；已集成基线与已发布版本本轮未单独核对；本轮不修改任何迁移源码。文档 §7、§9、§10 的旧 v101/v102/168 表述已同步清除，避免同一文件出现第二套事实。

检查器通过 `git show HEAD:<path>` 与工作区文件双读区分已提交与在途事实；源码缺失、数组为空或解析失败时返回 `parse_error`，不会静默返回 0。

## 4. docs-check 解析与作用域修复（GOV-R2-02）

| 已确认问题 | 修复 | 回归测试 |
|---|---|---|
| `docs` 目录不存在仍可能成功 | 进入 `configurationErrors`，报告与严格模式均退出 2 | `missing docs directory...` |
| 根 `package.json` 缺失/解析异常被吞 | 进入 `configurationErrors`，退出 2 | `missing or invalid root package.json...` |
| 引用式链接漏检 | 解析定义、完整引用、折叠引用、快捷引用；缺定义按普通文本告警 | `reference-style links...`、`missing reference definition...` |
| 括号、空格、转义路径 | 平衡括号、`<含 空格.md>`、反斜杠转义、标题、百分号编码、图片 | `link destinations with spaces...` |
| npm 脚本名提取不完整 | 支持 `.`、`/`、`@scope`、`:`、`_`、`-`、`run-script`；支持 `npm --prefix <dir>` 与 prefix 简写；`npm install`/无 prefix 的 `npm test` 不误判 | `npm script names...`、`npm --prefix...` |
| 整行“不存在”跳过其他命令 | 只跳过相邻命令；禁止语境不跨到含其他 npm 命令的上一行；收窄“不能/不得”等误判 | `a line containing 不存在...` |
| 根目录与移动端脚本作用域混用 | 按文件位置、代码围栏 `cd`、同行 `cd`、`--prefix` 解析；跨作用域报 `npm_scope_mismatch` | `root and mobile npm scopes...`、`cd to a directory...`、`unresolvable npm --prefix...` |
| 多反引号行内代码/不同长度围栏 | 任意等长反引号闭合；关闭围栏同字符且长度不小于开启围栏；CRLF 归一化 | `multi-backtick inline code...` |
| 无法识别执行目录 | 登记 `pendingConfirmation`，严格模式失败，不声称已验证 | `cd to a directory...`、`unresolvable npm --prefix...` |
| 历史归档证据 | 坏链/历史命令降级为警告，保留原文；不批量改 Archived | `archived documents...` |

明确支持/不支持边界已写入 `DOCUMENTATION_GOVERNANCE.md §11.1`：标题锚点只计数不校验（字段 `anchorsUnchecked`）；HTML `<a href>`、MDX、脚注、跨行引用定义、嵌套链接不解析；源码符号、编译/运行行为和文档内容真实性不在检查范围。

`docs-check.test.mjs` 共 28 个用例，覆盖上述失败路径、配置错误退出码、严格模式退出 1、JSON 结构、只读性和治理检查；无删除或弱化既有断言。

## 5. 五维状态语义（GOV-R2-03）

`DOCUMENTATION_GOVERNANCE.md §4.8` 已修正：

- `unverified` 表示功能目录的验证要求尚未充分满足，不排斥已有自动化测试、执行证据或部分范围真实运行证据。
- `verified/unverified` 不自动转换为验收结论（E）。
- 维度 D 只按对应真实证据登记；`test_covered` 不得因存在测试文件自动升级为 `test_executed`。

`FEATURE_DOSSIER_TEMPLATE.md` 已移除默认 `test_covered` 预填，改为未登记、`NOT_RUN`、`NOT_ASSESSED` 等显式占位。专业工作空间中旧 `release_accepted` 保留历史记录，并在开发 README、漫剧 08、开发历史任务书补充迁移说明：正式构建验证归 D `release_verified`（需真实 `buildId`），验收结论归 E，不批量覆盖旧记录。

## 6. 长期 Agent 提示词治理（GOV-R2-04）

`docs/developer-efficiency/MASTER_PROMPT.md` 已改为长期领域规范，不构成执行授权：

- 删除“最高级任务指令”“只要还有工作就持续执行下一轮开发”“立即检查仓库并启动实际开发”等可能被理解为永久授权的表述。
- 明确当前用户授权决定是否允许修改代码；长期规范只定义领域方法、工程约束和评审口径。
- 具体开发必须绑定当前任务分配单；审查和验收默认只读；已完成任务不能重新执行；历史任务指令不得作为当前开发依据。

游戏、小说、文件、开发等 10 份长期任务提示词已补 `Historical` / `Do Not Re-run` / `执行授权` 标识；检查器 `Prompt authorization markers: 10/10`。

## 7. 专业工作空间收口与治理路线（GOV-R2-05 / R2-06 / R2-07）

- 漫剧 02 与 08 增加“R2 历史状态 vs P1 后续证据”边界；归档只读、对象导航的后续证据明确指向 08 §3.6/§4.6，不把历史验证冒充当前验证。
- 游戏 README 只保留领域介绍和跳转 00；W1–W7 详细进度、迁移版本、测试结果统一由 00、ADR 和实施记录维护。
- 小说 00 改为引用公共五维模型，不另造生命周期；开发 README、通用工作空间 06 明确不重新定义公共项目、Agent、任务和数据作用域。
- `DOCUMENTATION_GOVERNANCE.md §13` 区分：已完成基础文档体系、已完成检查能力、当前未覆盖检查能力、长期文档债务、下一阶段 P0–P4 计划；治理规范与模板保持 `Proposed`。

`§11.1` 检查规则表逐条说明检查范围、错误条件、误报风险和测试覆盖：

| 规则 | 范围 | 错误条件 | 主要误报风险 | 测试 |
|---|---|---|---|---|
| 本地链接/目录入口 | `docs/` 与根 Markdown | 目标不存在、目录无入口 | 外链前缀、未支持语法 | 行内/引用/括号/空格/转义/围栏 |
| npm 命令作用域 | `npm run`、`npm run-script`、`npm --prefix` | 未声明、跨作用域、无法解析 | 禁止/不存在引用、历史归档、注释示例 | 名称、prefix、跨行禁止、同句多命令、scope、cd |
| 配置与目录 | 根、`docs/`、根 package | docs 缺失、package 缺失/坏 | 临时 fixture 缺 package | 缺 docs、坏 package、空 docs |
| 核心入口 | 10 个核心文档 | 任一缺失 | 入口迁移未同步 | 存在/缺失 |
| 长期元数据 | 数据库、治理、Master、ADR 索引 | 缺字段、日期/状态非法、日期无 commit | 格式演进、仅选定文档 | 缺字段、坏基准、合法 |
| ADR 索引/正文 | ADR README 与正文 | 状态不一致、正文漏登记 | 未支持状态写法 | 一致/不一致/漏登记 |
| 数据库事实 | 桌面/移动迁移、备份表 | 提取失败、0 条、文档与源码不一致 | 源码格式变化 | HEAD/工作区双读、失败、数量不一致 |
| 历史提示词标识 | 登记的长期提示词 | 前 80 行缺标识 | 新文件未入清单 | 存在/缺失 |

## 8. 实际验证记录

工作目录：`D:\Develop\task_dock`；时间均为 2026-11-30（UTC+8）。

| 命令 | 开始时间 | 退出码 | 真实结果 | 日志 |
|---|---|---|---|---|
| `npm run docs:check` | 19:47:33 | 0 | 报告模式：Markdown 515、链接 1464、坏链 2、历史坏链 34、npm 811/811、pending 0、错误 2、警告 63；报告模式按设计不阻断 | `tmp/acceptance/doc-gov-2026-002/docs-check.log` |
| `npm run docs:check:strict` | 19:47:40 | 1 | 同上，`Result: FAIL (strict)`；两项错误均为 `docs/ai-capability-center/README.md` 外部坏链 | `tmp/acceptance/doc-gov-2026-002/docs-check-strict.log` |
| `node scripts/docs-check.mjs --json` | 19:47:49 | 0 | `md=515 links=1464 broken=2 npm=811 pending=0 errors=2 warnings=63 ok=false` | `tmp/acceptance/doc-gov-2026-002/docs-check.json` |
| `node --test scripts/docs-check.test.mjs` | 19:47:55 | 0 | 28 tests / 28 pass / 0 fail；耗时 7238ms | `tmp/acceptance/doc-gov-2026-002/docs-check-tests.log` |
| `npm run test:scripts` | 19:46:16 | 0 | 167 tests / 167 pass / 0 fail；583s（最终复跑） | `tmp/acceptance/doc-gov-2026-002/test-scripts.log` |
| `git diff --check` | 19:56:34 | 2 | 仅外部文件空白错误：component-library 04/05/08、novel ui-governance README、SectionNavigation；无本任务文件 | `tmp/acceptance/doc-gov-2026-002/git-diff-check.log` |
| `git diff --check -- <本任务文件>` | 19:56:34 | 0 | 本任务文件无空白错误 | `tmp/acceptance/doc-gov-2026-002/git-diff-check-scoped.log` |
| `git diff --cached --check` | 19:43:30 | 0 | 暂存区无空白错误 | 本机命令输出 |

`docs-check` 对数据库事实的实际输出：HEAD v117（115 条，缺口 87、110）、工作区 v118（116 条）、移动端 v12、备份 210；治理检查：核心入口 10/10、元数据 4/4、ADR 25/26（0001 本身无状态）、提示词 10/10。

## 9. 外部并发阻塞与真实错误区分

严格检查的两个错误全部来自本轮开始后其他 Agent 修改/新增的 `docs/ai-capability-center` 文档：

1. `docs/ai-capability-center/README.md:13` → `验收证据/2026-11-30/report.md` 不存在。
2. `docs/ai-capability-center/README.md:33` → `TaskDock_AI能力中心工程文档体系/09-功能实现矩阵（四态台账）.md` 不存在。

这两个目标在本轮核对时均不存在，相关目录只有其他 Agent 新增的 00、07、08 等文件。按任务权限边界，本任务不创建、不修改、不忽略这些文件；因此严格检查如实失败，不能用报告模式的退出码 0 冒充通过。

`git diff --check` 的 5 个空白错误同样位于其他 Agent 的未提交文件（component-library 04/05/08、novel ui-governance README、`src/components/ui/SectionNavigation.tsx`），本任务文件单独检查为 0。全仓测试通过不掩盖这些工作区外部问题。

## 10. 修改范围与未修改项

本任务暂存 21 个文件：检查器 2 个、治理/数据库/模板/长期提示词 4 个、漫剧 2 个、游戏 3 个、小说 4 个、文件 1 个、开发 2 个（README、IMPLEMENTATION_PROMPT）、TESTING 1 个、共享沉浸 1 个、本报告 1 个。共享文件 `docs/immersive-workspace/06` 仅暂存本任务新增的“状态口径”一行，其他 Agent 的导航重写保留在工作区，不进入本提交。

未修改：业务源码、数据库迁移、业务接口、UI、样式、产品功能；未修改第一轮验收报告；未批量改 Archived 状态；未新增第三方依赖；未启动桌面应用、未执行全量 Rust 构建、未生成安装包。

## 11. 残余风险与移交

| 项 | 状态 | 说明 |
|---|---|---|
| 工作区整体严格检查 | **BLOCKED（外部）** | 待 `docs/ai-capability-center` 所有者补齐 09 与 2026-11-30 证据，或协调后复跑 |
| `docs/ARCHITECTURE.md` 旧迁移注释 | 他人未提交文件，未触碰 | 仍含 v95–v101/v102 历史示意；数据库唯一事实源已收口到 `DATABASE_ARCHITECTURE.md`，建议该文件所有者同步 |
| `docs/immersive-workspace/09` 旧状态阶梯 | 他人未提交文件，未触碰 | 仍有 `release_accepted` 旧阶梯；本任务已在开发/漫剧历史记录加迁移说明，未批量覆盖 |
| 标题锚点真实性 | 未覆盖 | 只计数不校验；需要时单独评估标题解析 |
| 已集成/已发布版本 | 本轮未核对 | 数据库文档已显式标注，不冒充已验证 |

治理规范与模板仍为 `Proposed`；本轮检查能力通过不等于规范获批。最终结论、是否解除冻结由主 Agent 独立验收决定。
