# 浏览器应用安全规范

> 最后更新：2026-12-05（V2）
> 适用范围：网址保存/修改、外部浏览器启动、Favicon 抓取、浏览器分区
> 事实依据：`src-tauri/src/shelf/url_download.rs`、`src-tauri/src/navigation/router.rs`、
> `src-tauri/src/navigation/target_resolver.rs`、`src-tauri/src/navigation/favicon.rs`

## 1. 威胁模型

| 威胁 | 入口 | 处理 |
|---|---|---|
| SSRF（访问本机/内网服务） | Favicon 抓取 | 解析并校验所有地址，私有/回环/链路本地/CGNAT/保留段拒绝 |
| DNS rebinding | Favicon 抓取 | 直连钉扎到本次解析且全部通过校验的地址。仅在直连发生连接故障时，系统代理才可通过 CONNECT 连接同一批地址中的数字 IP 和端口 |
| 重定向绕过 | Favicon 抓取 | 不自动跟随；逐跳重新校验，最多 5 跳，禁止 https→http |
| 恶意图标文件 | Favicon 展示 | 魔数白名单 + 真实解码；拒绝 SVG/HTML；仅 `data:` 图片展示 |
| 超大响应耗尽内存 | Favicon 抓取 | HTML 前缀 128 KiB、图标 256 KiB 硬上限；发现任务 25s 预算 |
| 解码炸弹/超大像素 | Favicon 展示 | `image` 解码 + 4096 边长上限 |
| 批量归组伪造成员 | 分区服务 | 事务内校验全部成员为 url、目标存在；任一非法整批回滚 |
| 修改网址绕过唯一性 | URL 更新 | 专用 `nav_update_url` + 事务内唯一冲突检查，不先删后建 |
| 剪贴板后台采集 | 快捷添加 | 只在用户点击时 `readText`；不后台监听、不自动保存 |
| 命令注入 | 打开网址 | 不拼 shell；`Command::new(exe).arg(url)` 结构化参数 |
| 打开错误程序 | 单网址覆盖 | 只接受 `application` 目标 + `validate_exe_path`；删除时 FK 置空 |
| 前端伪造路径 | 所有导航 | 前端只传目标 ID，后端读库并重新校验 |
| 敏感 URL 泄漏 | 日志/Toast | 错误文案不含 URL；图标失败只说「图标不可用」 |

## 2. SSRF 检查清单（逐项对应实现）

| 要求 | 实现位置 | 说明 |
|---|---|---|
| 仅 http/https | `url_download::validate_http_url` | 其他 scheme 直接 Validation |
| 禁止 URL 凭证 | 同上 | 检查 username/password |
| 私有 IP 拒绝 | `url_download::is_public_ip` / `is_public_v4` | RFC1918、CGNAT、保留段 |
| 回环地址拒绝 | 同上 | `127.0.0.0/8`、`::1` |
| 链路本地拒绝 | 同上 | `169.254/16`、`fe80::/10` |
| DNS 解析结果校验 | `resolve_target` | 任一地址非公网即拒绝，不发请求 |
| DNS 重绑定防护 | `build_client` | `resolve_to_addrs` 钉扎 |
| 代理目的地址与 TLS | `url_download/proxy_fetch.rs` | CONNECT 指定已校验 IP；隧道内发送原始 Host，HTTPS 使用原域名验证站点证书 |
| 手动刷新时的备用解析 | `url_download/manual_dns.rs`、`doh_config.rs`、`doh_wire.rs` | 普通连接失败后，才用已配置且有 HTTPS 模板的系统 DNS。固定解析器 IP 并验证其证书，核对问题、CNAME 和 A/AAAA 归属，拒绝非公网目标。HTTP 错误、超限和被禁止的目标不触发这项查询 |
| 每次重定向重新验证 | `get` 循环 + `next_redirect` | 每跳重新解析/校验 |
| 请求超时 | `TIMEOUT` / `CONNECT_TIMEOUT` | 20s 总超时、6s 连接 |
| 响应体大小限制 | `get(max_bytes)` / `get_prefix` | 图标与文件严格全量限制；HTML 只读前缀并在 `</head>` 停止 |
| Content-Type/内容校验 | `favicon.rs::sniff_image_mime` | 以魔数为准，不信任头 |
| 真实图片校验 | `favicon.rs::normalize_decodable_icon` | 解码成功 + 尺寸上限后才算成功 |
| 并发限制 | `favicon.rs` 信号量 | 全局最多 4 个网络请求 |
| 恶意 HTML/SVG | `favicon.rs` | 只解析 `<link>`/manifest 属性；SVG 拒绝 |

> 注意：安全判定不能只靠域名字符串；必须使用解析后的 IP。也不能因为网站声明了
> 私有地址就放行后端访问——内网地址一律拒绝抓取。

`get_prefix` 只读取 HTML 元数据（最大 128 KiB，读到 `</head>` 即停止）。文件下载与图标下载的 `get` 均严格限制完整响应大小。代理和备用 DNS 的端点只取自系统配置，网页和前端 IPC 不能指定；请求不携带浏览器 Cookie，日志不记录代理地址、DNS 服务器地址或站点查询参数。

## 3. 分区安全

- `assign_browser_urls` 在写事务内校验目标分区存在、全部成员为 `target_type='url'`；
  任一非法整批回滚，不采用「部分拒绝」；
- `reorder_browser_urls` 校验成员属于同一分区；不接受 application 或其他类型；
- `reorder_browser_groups` 校验完整集合（无重复、无未知、无遗漏、无未分组伪 ID）；
- 名称/图标/颜色在 Rust 与 TS 双端白名单校验；数据库不写任意 HEX/SVG；
- 删除分区只置 NULL，不执行任何文件删除或网址删除；
- 浏览器不得直接引用 `shelf_groups` 或暂存架 Store。

## 4. 打开网址的安全路径

1. `nav_navigate(target_id)` 只接受 ID；
2. 后端读 `navigation_targets`，执行前 `validate_url`（再次校验 scheme、凭证、主机）；
3. 指定浏览器来自 `browser_target_id`，必须是 `application` 行且 exe 通过
   `validate_exe_path`（绝对路径、`.exe`、存在、非解释器）；
4. 使用 `std::process::Command::new(exe).arg(url).spawn()`；
5. 失败写 `navigation_log`（不含完整 URL），前端 Toast 显示原因；
6. 不在任何路径执行 shell、`cmd /c start`、`powershell -Command` 拼接字符串。

## 5. Favicon 内容处理

- 后端只回传 `data:<mime>;base64,...`，前端 `<img>` 渲染；
- 不使用 `dangerouslySetInnerHTML`、不注入 `<object>`/`<iframe>`；
- 拒绝以下内容：SVG（`<svg`/`<?xml`）、HTML（`<` 开头）、空文件、未知魔数；
- ICO/PNG/JPEG/GIF/WebP/BMP 以外一律拒绝；
- 缓存文件仅存储字节，不保留扩展名语义，不执行。

## 6. 缓存与本地数据

- 缓存目录 `<应用数据目录>/favicon-cache/`，随用户配置目录权限；
- 不缓存失败结果，避免把错误页当成图标；
- 删除网址后按 origin 引用计数清理；
- 缓存不含 HTML、Cookie、认证头、URL 查询串正文（metadata 只存 origin 与最终图标地址，
  用于诊断；如含签名参数，仅在本地文件，不写日志）。

## 7. 日志与错误文案

| 场景 | 允许写 | 禁止写 |
|---|---|---|
| 图标抓取失败 | 错误类别、HTTP 状态、origin 哈希 | 完整 URL、HTML 片段 |
| 浏览器启动失败 | `launch_error_reason`（不含本地路径细节） | 完整 exe 路径到用户提示 |
| 导航日志 | 目标名称、请求/实际动作、回退原因 | URL 查询串、凭证 |

## 8. 用户授权边界

- 添加/删除网址是配置行为，不需要额外授权；
- 打开外部浏览器属于启动其他应用：只在用户点击时执行，不做后台自动打开；
- 内网网址的图标抓取被拒绝时，界面必须说明「图标不可用（内网地址不抓取）」，
  不能静默或伪造成功。
