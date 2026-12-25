# 质量门禁（QUALITY GATES）

| 项目 | 内容 |
|---|---|
| 文档状态 | Active（Phase 1 规则；工具落地状态单独记录） |
| 文档类型 | Engineering Standard |
| 责任模块 | 工程质量 / CI |
| 维护角色 | 工程治理负责人 |
| 最后更新 | 2026-12-12 |
| 最后源码核对 | 2026-12-12（§3、§5） |
| 核对基准 | `99fa79f` 附近工作树，包含本次守卫、定位器和对应测试 |
| 适用范围 | 全项目 CI/本地提交前检查 |
| 事实依据 | `package.json`、`scripts/architecture/architecture-guard.mjs`、`scripts/architecture/architecture-rules.json`、`scripts/docs-check.mjs` |
| 替代关系 | 无 |

---

## 1. 门禁分层

**原则：门禁强度与风险匹配。** Release 构建**不是**每个普通任务的强制门禁；
日常开发在 Dev 实例上就能完成真实的功能验证。

| 门禁 | 触发 | 当前策略 |
|---|---|---|
| 类型检查 | 提交前 | `npm run typecheck`（strict）强制 |
| 单元测试 | 提交前 | `npm test` 强制；`cargo test` 强制 |
| 格式 | 提交前 | `cargo fmt --check` 强制；前端格式工具待引入 |
| Lint | 提交前 | ESLint/Biome 待评估引入 |
| 架构守卫 | 提交前 | **报告模式 → 逐步强制**（见 §3）；当前只做架构与有限文档数字检查 |
| 文档结构检查 | 文档改动 / 提交前 | `npm run docs:check` 报告；`npm run docs:check:strict` 在历史债务清理后作为门禁 |
| 契约测试 | 提交前 | 待建立（Phase 2/3） |
| Dev 功能验证 | 日常开发 / 模块交付 | `npm run tauri dev` 真实桌面实例（**默认门禁**，不需安装包） |
| 集成/真机 | 按功能风险 | 走 Integration Snapshot，真机按 ACCEPTANCE_ROUTING |

### 1.1 四级门禁（按交付层级）

| 层级 | 何时触发 | 必须做什么 | 不要求做什么 |
|---|---|---|---|
| **日常开发** | 每次改动 | 定向自动化测试（受影响范围）+ 类型检查 + **Dev 实例功能验证** | 安装包、Release 构建、`buildId` |
| **模块交付** | 模块完成、`task ready` 前 | 在交付提交上**真实执行**模块级检查（`task verify`）+ Dev 实例完整链路验证 + 证据记录 | 为单个模块单独打安装包 |
| **集成验收** | 需要跨模块结论或 Release 专属结论时 | 按功能风险选择 Dev 或 Release：跨模块链路可在 Dev 上验证；安装/升级/卸载、生产资源加载、正式性能必须走 Release | 无关模块的全量端到端 |
| **正式发布** | 里程碑 / 正式交付版本 | Release 构建（Integration Snapshot → Build → Accept）+ 对应正式验收 | — |

**规则**：

- **不得把 Release 构建设为每个普通任务的强制门禁**；"要做验收"不构成先出安装包的理由。
- Dev 验收**不修改** `verifying` / `accept-passed` / `accept-failed`，**不生成** `buildId`；
  结论只写「Dev 功能验收通过 / 部分通过 / 不通过 / 证据不足」。
- 需要 Release 专属结论时**不得**用 Dev 结果顶替，反之亦然。
- 一次 Release 构建应尽量覆盖多个已完成任务；不允许每个 Agent 为自己的模块单独出包。
- 门禁不通过就修，不降级为"记录在案"。

## 2. 已有守卫（保留）

`build-guard.mjs`（产物/磁盘）、`worktree-guard.mjs`（隔离）、`rail-contract.mjs`（导航契约）、`check-entry-css.mjs`（CSS 作用域）、`on-demand-audit.mjs`（首屏体积）、`visual-audit.mjs`（视觉）。

## 3. 架构守卫三阶段（新增，核心交付）

### 阶段一：报告模式（当前，已落地）
- 统计现状、建立基线、只报告违规、不阻断构建。
- 基线：`tmp/acceptance/architecture-governance/baseline.json`（head 7485d92，25 违规 / 23 例外 / 2 有效）。
- [历史 V1–V7](../architecture/MODULE_DEPENDENCIES.md#2-已观测的违规例外phase-0-基线) 记录基线问题，不自动豁免。
- 使用命令：

```bash
npm run arch:guard          # 报告模式（人类可读）
npm run arch:guard:json     # 机器可读
npm run arch:deps           # 依赖图 Mermaid
npm run arch:boundary       # 仅 src/features，零文件属于未覆盖
npm run arch:dupes          # 重复源码树检查
node --test scripts/architecture/architecture-guard.test.mjs   # 守卫自测
node scripts/architecture/ipc-context.mjs --check              # 桌面静态命令对照两处注册
node --test scripts/architecture/ipc-context.test.mjs          # 定位器自测
```

- `FEAT-001` 依据页面注册与页面路径检查外壳、导航和注册表的静态值依赖，默认页例外仅限 `FullView → TasksPanel`。`CIRC-001` 检查 `lib`、`store`、`services` 之间的静态值依赖环。按 `--changed-file` 筛选时，环上任一文件命中就报告。两者均剔除动态加载和纯类型引用，使用启发式扫描，不能据此证明实际首包大小。`arch:deps` 仍展示包含类型和动态引用的宽口径关系。
- `LAYER-001` 同时检查基础库对 store 的依赖和指向 `src/services/` 的相对导入，含类型引用。共享类型应放在契约或领域模型中，防止应用服务又被基础库反向调用。
- [IPC 检查](../architecture/IPC_ARCHITECTURE.md#1-现状事实)是独立命令，需要已安装的项目依赖。[契约工作流](../../.github/workflows/architecture-contracts.yml)在 PR 和主干推送时运行检查器自测、静态注册对照及搜索参数和结果测试。增加其他命令时仍须跑对应领域测试。工作流配置与远端执行成功分开核验。
- 规则与例外在 `scripts/architecture/architecture-rules.json`；每个例外必须有 `reason` 与 `exitWhen`（单测保证）。
- 2026-11-29：诊断模式同步已绕过业务 bridge，移除对应旧环豁免并补防回归测试。
  重复源码检测自测使用临时 Git 仓库验证已跟踪/未跟踪两种状态，不要求真实仓库维持某种历史布局。
- 阶段升级：改 `architecture-rules.json` 的 `stage` 为 `staged`/`enforced`。

### 阶段二：新代码禁止新增违规
- 对新增/修改文件强制检查（按 git diff 范围）。
- 已治理模块启用强制检查（路径白名单）。
- 基线违规冻结，不允许增长。

### 阶段三：全局强制
- 逐模块清理历史违规，完成后升级为全局强制。
- 违规数归零或仅剩带退出条件的例外。

**禁止**：为让检查通过而大量添加忽略规则。每个例外必须有理由 + 退出条件，记入 `architecture-rules.json`。

## 4. 新增依赖评估

引入 ESLint/Prettier/Biome/dependency-cruiser 等前必须评估：维护成本、体积、兼容性、与现有工具重叠。优先复用现有依赖。不为引入工具做大范围格式化。

## 5. 文档一致性门禁

### 5.1 架构守卫的文档检查边界

`DOC-001` 只检查根 `README.md` 是否再次出现历史数字 `v33` 和 `43 张`。旧豁免已撤销，默认仍只报告。文档链接、命令作用域和数据库基准由下面的独立检查器核对。

### 5.2 独立的文档结构检查

[文档检查器](../../scripts/docs-check.mjs)只读扫描根目录 `*.md` 和 `docs/**/*.md`。具体语法和检查边界见[文档治理规范 §11.1](DOCUMENTATION_GOVERNANCE.md#111-自动化检查能力与边界)。

- 本地链接按文档所在目录解析。npm 脚本按文档所属项目、`cd` 和 `--prefix` 确定执行目录，分别核对根项目与移动端的脚本。
- 本仓库还检查核心入口、指定文档元数据、ADR 索引与正文状态、历史提示词标识，并对照[数据库事实表 §1.1](../architecture/DATABASE_ARCHITECTURE.md)核对 HEAD 与工作树的桌面迁移、移动端迁移和备份登记。标题锚点只计数，源码符号与运行行为须另行验证。
- 移动迁移或备份登记报告 `HEAD/工作区` 差异时，先核对报错指向的源码和在途改动。检查器将这类差异与文档值错误分开归因，两者均保留严格检查。
- `npm run docs:check` 报告问题，常规检查错误仍退出 0。`npm run docs:check:strict` 遇到错误或待确认的命令作用域退出 1。两种模式遇到配置错误或致命异常均退出 2。
- 已标记 `Archived` 的历史失效链接计入 `historicalBrokenLinks`，只告警。重新作为当前依据前须移除归档标记并修复链接。

最低要求为核心文档与检查器自测通过，严格模式无错误、无待确认命令。

### 5.3 源码事实

迁移版本、备份表数、接口命令等关键数字以源码和实际测试为准；文档只记录核对日期与 commit，不把历史验收结果写成当前通过。当前数据库事实见 [DATABASE_ARCHITECTURE](../architecture/DATABASE_ARCHITECTURE.md)。


## 6. 真机与性能门禁

- 真实窗口/通知/剪贴板/DPI/多显示器/贴边必须原生验收；jsdom/单测/预览截图不能替代。
- **Dev 实例即真实运行环境**：Dev 模式跑的是真实 Tauri Debug 桌面应用（真实 WebView2、真实
  SQLite、真实 IPC、真实 Win32 窗口），可直接用于功能验收与原生验收（通道 C/E）。
- 但**正式性能结论必须走 Release**：Debug 未优化，不能出性能、内存、动画流畅度、启动耗时结论；
  安装/升级/卸载、签名与更新、生产资源加载同样只能由 Release 验收证明。
- 性能结论附可复核条件；`#[ignore]` 套件不计普通通过。
- 环境失败记 `ENVIRONMENT BLOCKED`，不标通过也不臆断为代码缺陷。

## 7. 代码规模与模块拆分门禁

### 7.1 当前实现状态（必须如实）

截至 2026-11-28 对当前工作区的相关源码核对：

- 阶段 A 只读检查已落地：`scripts/architecture/size-guard.mjs`（规则 `size-rules.json`、基线 `size-baseline.json`，命令 `npm run size:guard` / `size:guard:json`），默认 `stage=report`、退出码 0。
- 规模检查使用独立文件枚举，覆盖手写 `.ts`、`.tsx`、`.rs`、`.css` 与测试源码（`__tests__`、`test`、`tests`、`*.test.*`、`*.spec.*`），不复用架构守卫排除测试的 `allFiles`。
- 基线由已提交树 `eb3c576` 生成，记录 >400 行文件（含 401–500 预警区），其中 >500 行文件冻结净增长；工作树相对基线的变化在报告中单列，报告模式不阻断。
- 阶段 B 提交前与 CI 工具已就绪：`size-guard-staged.mjs` 以 `--source index` 读取暂存内容、`--base HEAD` 比较；`size-guard-ci.mjs` 取 base/head 的 merge-base 并只检查变更文件，`.github/workflows/code-size-guard.yml` 已入库。共享工作区未启用钩子（不代改 Git 配置），CI 工作流尚未在远端实际执行。
- `scripts/architecture/architecture-rules.json` 仍没有文件规模规则；ESLint/Biome 也未配置为现行门禁。
- 函数、组件、圈复杂度未自动化：没有可靠静态工具前不做正则估算，按 §7.2 人工评审。
- 因此，**当前提供阶段 A 报告与阶段 B 提交前/CI 工具，但默认未强制**：`npm run size:guard` 只报告现状与相对基线的变化，`npm run size:guard:staged` 只在手动或启用钩子时阻断暂存改动，`npm run size:guard:ci` 供 CI 按 base/head 区间阻断；钩子未启用、CI 工作流无远端执行证据，不能宣称强制门禁已验收。`npm run arch:guard` 也不包含规模检查。

- 2026-12-13 治理记录：文件工作区三处历史超限文件已按职责拆分，仅移动代码，公开契约与运行行为不变——`components/files/FilePane.tsx` 4221 → 1326 行（`pane/` 37 个模块）、`components/files/FilesWorkspacePanel.tsx` 3896 → 980 行（`panel/` 22 个模块）、`components/files/files.css` 5396 → 27 行 `@import` 入口（`css/` 22 个域文件，最大 472 行）。每个拆分提交都跑 `npm run size:guard:staged`，结论为「有效违规 0」。`size-baseline.json` 中的旧行数（2533 / 3429 / 3929）保留未下调，仍作上限；本次拆分只产生净减少。

### 7.2 规模指标与判定

文件物理行数按 [编码规范 §11](CODING_STANDARDS.md#11-代码规模与模块拆分) 的统计口径计算。

| 检查项 | 报告阶段 | 强制阶段 |
|---|---|---|
| 新增手写源码文件 ≤ 400 行 | 正常 | 正常 |
| 新增手写源码文件 401–500 行 | Warning，要求评审职责 | Warning，要求评审职责 |
| 新增手写源码文件 > 500 行 | Error，要求拆分或例外 | 阻断 |
| 原有 ≤ 500 行文件在本次修改后超过 500 行 | Warning / Error，要求说明拆分判断 | 阻断，除非批准例外 |
| 原有 > 500 行文件 | 建立历史基线 | 默认禁止净增长；例外需评审 |
| 原有 > 800 行文件 | 高优先级治理提示 | 禁止无理由扩张，按模块逐步治理 |
| 函数、组件、复杂度指标 | 先报告/人工评审 | 有稳定工具后再启用自动门禁 |

函数和组件规模属于设计评审指标。未引入可靠静态分析工具前，不得用脆弱的正则表达式冒充准确的函数长度或圈复杂度检查。

### 7.3 渐进式落地

#### 阶段 A：建立基线（报告模式）

1. 先增加只读规模检查能力，扫描手写源码并输出文件路径、物理行数、阈值等级和历史基线。
2. 新旧文件分别统计；对已有超过 500 行的文件建立基线，不要求本阶段一次性重构。
3. 测试代码应纳入规模检查；若复用现有 `architecture-guard.mjs`，必须为规模规则建立独立文件集合，不能沿用当前排除测试文件的 `allFiles` 集合。
4. 明确排除生成代码、vendor、构建产物、压缩文件和纯数据 fixture；排除项必须具体、可审查。
5. 输出人类可读报告和机器可读 JSON；报告阶段不阻断构建。

**当前状态（2026-11-28）**：阶段 A 已由 `scripts/architecture/size-guard.mjs` 实现——独立枚举手写源码与测试源码、400/500/800 分级、`size-baseline.json` 历史基线（登记 >400 行文件，>500 行冻结净增长）、人类可读与 `--json` 输出；`--changed-file` 保留 Windows 路径规范化，`--base <sha>` 读取提交版本比较行数；例外强制 `reason`/`exitWhen`/`approvedBy`，并支持 `expiresOn` 过期判定。尚未接入提交前/CI 门禁，未启用 `staged`/`enforced`。

#### 阶段 B：阻止新债务

1. 新增手写源码文件超过 500 行时阻断，除非存在经过评审的路径级例外。
2. 本次修改使原本不超过 500 行的文件跨越阈值时阻断，除非先完成合理拆分或获批例外。
3. 对历史超过 500 行的文件冻结基线；默认不允许净增长。必要 Bug 修复可以提出例外，但必须解释为什么不能把新增逻辑迁出或同时提取相关职责。
4. 只检查新增/修改文件和受影响的基线文件，不因历史存量违规要求每次提交全仓重构。
5. 将检查接入提交前/CI 门禁，明确比较的 base SHA 与 head SHA，不依赖隐式分支假设。

**当前状态（2026-11-29，部分落地）**：`size-guard-staged.mjs` 只取暂存文件，读取 index（`git show :path`）并与 `HEAD` 比较；默认 `--stage enforced` 阻断新增超限、跨阈值与历史净增长，`--stage staged` 只阻断前两类。`.githooks/pre-commit` 已入库但共享工作区未启用，启用命令 `git config core.hooksPath .githooks` 由使用者执行。CI 入口 `size-guard-ci.mjs` 与工作流 `.github/workflows/code-size-guard.yml` 已入库：base 取 merge-base、head 取 CI 提交、只检查区间内变更文件；本环境无法触发远端 Actions，第 5 条的“CI 实际执行”仍未完成。

#### 阶段 C：逐步治理历史债务

1. 按业务模块、风险和修改频率排序治理超过 800 行的文件。
2. 优先在自然功能变更中提取职责，不单独发起无收益的大规模拆分。
3. 某模块的历史违规清理完成并有测试证据后，再提升该模块的强制等级。
4. 不以大量添加例外的方式制造“全绿”。

### 7.4 与现有架构守卫的集成要求

优先复用现有架构守卫的规则配置和阶段机制，避免再造一套重复的例外登记体系；实施时必须处理以下差异：

- 规模检查需要独立的文件枚举范围，至少覆盖手写 `.ts`、`.tsx`、`.rs`、`.css` 和测试源码。
- 现有 `ignoreDirs` 包含 `__tests__`、`test`、`tests`，现有 `allFiles` 还会排除 `.test.*` / `.spec.*`；规模检查不能直接复用该过滤结果。
- 检查器必须能读取指定 base SHA 的文件版本，比较本次变更前后行数；不能只检查工作树当前总行数。
- `--changed-file` 等过滤能力必须保留路径规范化，兼容 Windows 路径分隔符。
- 例外必须限定具体文件，并包含 `reason` 与 `exitWhen`；禁止无理由的 `ALL` 例外或宽泛目录豁免。
- 如果扩展现有架构守卫会显著增加复杂度，可以独立实现只读规模检查脚本，但阈值、例外和报告格式必须只有一个事实源。

**当前实现（2026-11-28）**：采用独立只读脚本，未扩展现有守卫；规模枚举含测试源码；`--base` 模式必须配合 `--changed-file`，避免全量读取 Git 对象；阈值、例外与报告只有 `size-rules.json` 一个事实源。

### 7.5 自动化测试要求

规模检查器实施时至少覆盖：

- 400、401、500、501、800 行边界。
- 新文件、普通既有文件、历史超限文件的不同判定。
- 修改前后净增长、净减少和跨阈值场景。
- 测试源码被纳入、生成文件和明确排除项被排除。
- LF / CRLF、无末尾换行、Windows 路径分隔符。
- 具体文件例外、缺少 `reason`、缺少 `exitWhen`、过期例外。
- `--changed-file` 过滤与 JSON 输出稳定性。
- 基线缺失、base SHA 不存在、Git 命令失败时明确失败或报告阻塞，不得静默跳过检查。

**当前覆盖（阶段 A/B）**：`scripts/architecture/size-guard.test.mjs` 已覆盖上述边界、基线判定、净增长/净减少/跨阈值、测试源码与排除项、LF/CRLF、Windows 路径、例外缺失/过期、`--changed-file`、JSON 稳定性、基线缺失与无效 base SHA 的阻塞；阶段 B 另覆盖 `--source index` 读取暂存内容、`size:guard:staged` 无改动跳过与暂存跨阈值阻断，以及 CI 入口无改动跳过、merge-base 区间跨阈值阻断、新增超限、零 SHA 父提交回退与无效 base 阻塞。当前共 22 条测试，已纳入 `npm run test:scripts`。

### 7.6 例外治理

例外不是默认豁免。每条例外至少记录：

- 文件路径及当前物理行数。
- 超限原因和业务/技术约束。
- 已考虑的拆分方案及不采用的理由。
- 评审负责人。
- `exitWhen`：明确何时移除例外。
- 必要时记录预计治理阶段或目标版本。

实施者不得自行批准自己的例外；由任务负责人或架构治理负责人评审。文件职责变化或拆分完成后必须移除例外。

### 7.7 验收标准

自动门禁完成后，必须证明：

1. 新增超过 500 行的手写业务源码会被可靠阻断。
2. 历史超限文件不会因无关功能持续增长。
3. 测试源码不会因现有架构守卫的测试排除规则而漏检。
4. 例外具备明确原因、负责人和退出条件。
5. 报告能区分新增违规、历史债务、已批准例外和环境阻塞。
6. 边界测试、守卫自身测试和 CI 实际执行均有证据。
7. 既有架构检查、模块边界检查和正常构建/测试不受破坏。

**当前验收状态（2026-11-29）**：第 1–5 条已由 `size-guard.test.mjs`（22 条）在临时仓库与真实仓库覆盖；第 6 条“CI 实际执行”尚未完成——工作流已入库但本环境无法触发远端 Actions，第 7 条全量既有检查也尚未完成。钩子未启用、CI 无运行证据前，不得把 `size:guard` / `size:guard:staged` / `size:guard:ci` 的手动结果当作强制门禁通过。

阶段 A 报告与阶段 B 提交前/CI 工具实现后，仍按 [编码规范 §11](CODING_STANDARDS.md#11-代码规模与模块拆分) 人工复核例外；在钩子/CI 启用并有实际执行证据前，交付报告须注明“代码规模强制门禁尚未启用”。
