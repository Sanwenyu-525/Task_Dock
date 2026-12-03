# 浏览器应用验收矩阵

> 最后更新：2026-12-01
> 口径：代码/单测/运行态三档证据分别记录；未执行写「未执行」，环境阻塞写 `ENVIRONMENT BLOCKED`，
> 历史结果不代表当前通过。

## 1. 功能矩阵

| ID | 场景 | 代码位置 | 自动化 | 运行态 | 结论 |
|---|---|---|---|---|---|
| BR-01 | 应用页进入浏览器视图 / 返回应用库 | `AppsPanel.tsx` | 已测试 | 未执行 | 通过（组件） |
| BR-02 | 网址列表只显示未隐藏 url 目标 | `BrowserWorkspace.tsx` | 已测试 | 未执行 | 通过（组件） |
| BR-03 | 左栏 全部/收藏/最近 计数与筛选 | `BrowserWorkspace.tsx` | 已测试 | 未执行 | 通过（组件） |
| BR-04 | 搜索名称/域名/URL | 同上 | 已测试 | 未执行 | 通过（组件） |
| BR-05 | 添加网址（URL/名称/打开方式） | `WebsiteEditorDialog.tsx` | 已测试 | 未执行 | 通过（组件） |
| BR-06 | 名称默认从域名生成且可修改 | 同上 | 已测试 | 未执行 | 通过（组件） |
| BR-07 | 非法 URL / 账号密码拒绝并提示 | 前端 + 后端 `validate_url` | 已测试（前端） | 未执行 | 部分通过（后端运行态未执行） |
| BR-08 | 编辑名称/收藏/打开方式 | 同上 + `nav_update_target` | 已测试 | 未执行 | 通过（组件） |
| BR-09 | 删除二次确认并刷新列表 | 同上 | 已测试 | 未执行 | 通过（组件） |
| BR-10 | 复制网址 | 卡片菜单 | 未测试 | 未执行 | 代码审查 |
| BR-11 | 点击卡片用指定浏览器打开 | `router.rs::navigate_url` | 已测试（导航调用） | 未执行 | 部分通过（真实启动未执行） |
| BR-12 | 跟随默认：修改全局默认后立即生效 | 同上 | 未测试 | 未执行 | 代码审查（动态读设置） |
| BR-13 | 指定浏览器被删除 → 自动回退默认 | FK `ON DELETE SET NULL` | 已验证（SQLite 复现） | 未执行 | 通过（数据层） |
| BR-14 | 指定浏览器已卸载 → 回退 + 原因提示 | `navigate_url` | **ENVIRONMENT BLOCKED** | 未执行 | 单测已写，测试二进制无法加载 |
| BR-15 | 浏览器候选只来自 `category='browser'` | 前端 + `app_discovery` | 已测试 | 未执行 | 通过（组件） |
| BR-16 | 打开成功后最近打开排序更新 | `bump_use` | 未测试 | 未执行 | 既有逻辑，代码审查 |
| BR-17 | 重启后网址/收藏/打开方式恢复 | 数据库 | 未测试 | 未执行 | 既有持久化，代码审查 |
| BR-18 | 空态/加载/错误/搜索无结果 | 页面组件 | 已测试（空/搜索） | 未执行 | 部分通过 |

## 2. Favicon 矩阵

| ID | 场景 | 证据点 | 自动化 | 运行态 | 结论 |
|---|---|---|---|---|---|
| FV-01 | 解析 `link rel="icon"` | `favicon.rs` 单测 | **ENVIRONMENT BLOCKED** | — | 单测已写，无法执行 |
| FV-02 | `shortcut icon` / `apple-touch-icon` | 同上 | **ENVIRONMENT BLOCKED** | — | 同上 |
| FV-03 | 相对/绝对/协议相对路径 | 同上 | **ENVIRONMENT BLOCKED** | — | 同上 |
| FV-04 | 重定向后基于最终 URL 解析 | `Fetched.final_url` | **ENVIRONMENT BLOCKED** | — | 同上 |
| FV-05 | 无声明回退 `/favicon.ico` | `favicon.rs` | **ENVIRONMENT BLOCKED** | — | 同上 |
| FV-06 | 失败回退默认图标 | `WebsiteFavicon.tsx` | 已测试 | 未执行 | 通过（组件） |
| FV-07 | 7 天缓存命中不重复请求 | 缓存读取 | **ENVIRONMENT BLOCKED** | 未执行 | 单测已写 |
| FV-08 | 同 origin 共享缓存 | origin 键 | 已测试（前端去重） | 未执行 | 部分通过 |
| FV-09 | 手动刷新强制重抓 | `force=true` | 已测试（前端传参） | 未执行 | 部分通过 |
| FV-10 | 删除网址后无引用才清理缓存 | 引用计数 | **ENVIRONMENT BLOCKED** | 未执行 | 单测已写 |
| FV-11 | 图标 >256 KiB 拒绝 | 大小上限 | **ENVIRONMENT BLOCKED** | — | 代码审查 |
| FV-12 | SVG/HTML 内容拒绝 | 魔数校验 | **ENVIRONMENT BLOCKED** | — | 单测已写 |
| FV-13 | 并发上限 4 | 信号量 + 前端队列 | 代码审查 | 未执行 | 代码审查 |
| FV-14 | 图标加载/失败视觉态 | 组件 | 已测试 | 未执行 | 通过（组件） |

**自动化证据（2026-12-01）**：`npx vitest run src/components/apps src/App.test.tsx src/capture src/components/files/FilesWorkspacePanel.previewPane.test.tsx src/components/files/FilePreviewPane.test.tsx` → **12 files / 222 tests passed**。
Rust 新测试（`favicon::tests`、`url_override`）编译成功，但测试二进制启动失败：
`0xc0000139 STATUS_ENTRYPOINT_NOT_FOUND`（新二进制额外导入 `api-ms-win-crt-private-l1-1-0.dll`；
旧测试二进制可正常运行并已完成 `quick_capture::store::tests` 18 例）。属于共享工作区/工具链阻塞，
不是本轮代码断言失败，统一标记 **ENVIRONMENT BLOCKED**。

## 3. 安全矩阵

| ID | 场景 | 证据点 | 结论 |
|---|---|---|---|
| SC-01 | `file://` / `javascript:` / `ftp://` 拒绝 | `validate_http_url` | 复用既有实现；本轮未重跑 |
| SC-02 | URL 内嵌账号密码拒绝 | 同上 | 复用既有实现；本轮未重跑 |
| SC-03 | 回环/私有/链路本地/CGNAT/保留段拒绝 | `is_public_ip` 系列 | 复用既有实现（历史自动化 27 例）；本轮未重跑 |
| SC-04 | 任一解析地址非公网即拒绝 | `resolve_target` | 同上 |
| SC-05 | DNS 钉扎 + 禁代理 | `build_client` | 同上 |
| SC-06 | 每跳重定向重新校验、禁止降级 | `get` / `next_redirect` | 同上 |
| SC-07 | 响应大小上限 | `get` | 同上 |
| SC-08 | 不用 shell 启动浏览器 | `Command::new` | 代码审查通过 |
| SC-09 | 内网网址可外部打开、图标拒绝 | 页面 + 后端 | 代码审查通过；运行态未执行 |
| SC-10 | 错误文案不泄漏完整 URL | `favicon.rs` / router | 代码审查通过 |

## 4. 回归

| ID | 场景 | 结论 |
|---|---|---|
| RG-01 | 应用库原有网格/搜索/收藏/运行态不回归 | 已测试（AppsPanel 40 例） |
| RG-02 | 任务关联的目标选择器（AppPicker）不回归 | 未执行 |
| RG-03 | 设置页默认浏览器选择不回归 | 未执行 |
| RG-04 | 导航日志与运行态查询不回归 | 未执行 |
| RG-05 | 旧库升级后既有网址行为不变 | 迁移纯追加 + 代码审查；未在真实旧库回放 |

## 5. 未执行项 / 环境阻塞

- **ENVIRONMENT BLOCKED**：Rust 测试二进制无法加载（`0xc0000139`，新二进制导入
  `api-ms-win-crt-private-l1-1-0.dll`）；`cargo check --lib` 编译通过。旧测试二进制
  可运行（`quick_capture::store::tests` 18 例通过），证明收集层未回归。
- 真实外部浏览器启动、系统默认浏览器回退需要 Windows 桌面运行态授权；
- 公共网站图标抓取需要真实网络，且不同站点声明差异大，本轮未抽样；
- 迁移在真实旧库上的回放未执行（仅内存库 FK 行为复现）。
- 本章按实际执行结果回填，不提前写 PASS。
