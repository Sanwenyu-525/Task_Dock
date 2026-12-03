# 浏览器应用安全规范

> 最后更新：2026-12-01
> 适用范围：网址保存、外部浏览器启动、Favicon 抓取
> 事实依据：`src-tauri/src/shelf/url_download.rs`、`src-tauri/src/navigation/router.rs`、
> `src-tauri/src/navigation/target_resolver.rs`、`src-tauri/src/navigation/favicon.rs`

## 1. 威胁模型

| 威胁 | 入口 | 处理 |
|---|---|---|
| SSRF（访问本机/内网服务） | Favicon 抓取 | 解析并校验所有地址，私有/回环/链路本地/CGNAT/保留段拒绝 |
| DNS rebinding | Favicon 抓取 | 校验结果钉扎到 `resolve_to_addrs`，禁用系统代理 |
| 重定向绕过 | Favicon 抓取 | 不自动跟随；逐跳重新校验，最多 5 跳，禁止 https→http |
| 恶意图标文件 | Favicon 展示 | 魔数白名单；拒绝 SVG/HTML；仅 `data:` 图片展示 |
| 超大响应耗尽内存 | Favicon 抓取 | HTML 128 KiB、图标 256 KiB 硬上限 |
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
| 目标地址钉扎 | 同上 | 禁用系统代理，避免代理重解析 |
| 每次重定向重新验证 | `get` 循环 + `next_redirect` | 每跳重新解析/校验 |
| 请求超时 | `TIMEOUT` / `CONNECT_TIMEOUT` | 20s 总超时、6s 连接 |
| 响应体大小限制 | `get(max_bytes)` | `content_length` + 读取截断双保险 |
| Content-Type/内容校验 | `favicon.rs::sniff_image` | 以魔数为准，不信任头 |
| 并发限制 | `favicon.rs` 信号量 | 全局最多 4 个网络请求 |
| 恶意 HTML/SVG | `favicon.rs` | 只解析 `<link>` 属性；SVG 拒绝 |

> 注意：安全判定不能只靠域名字符串；必须使用解析后的 IP。也不能因为网站声明了
> 私有地址就放行后端访问——内网地址一律拒绝抓取。

## 3. 打开网址的安全路径

1. `nav_navigate(target_id)` 只接受 ID；
2. 后端读 `navigation_targets`，执行前 `validate_url`（再次校验 scheme、凭证、主机）；
3. 指定浏览器来自 `browser_target_id`，必须是 `application` 行且 exe 通过
   `validate_exe_path`（绝对路径、`.exe`、存在、非解释器）；
4. 使用 `std::process::Command::new(exe).arg(url).spawn()`；
5. 失败写 `navigation_log`（不含完整 URL），前端 Toast 显示原因；
6. 不在任何路径执行 shell、`cmd /c start`、`powershell -Command` 拼接字符串。

## 4. Favicon 内容处理

- 后端只回传 `data:<mime>;base64,...`，前端 `<img>` 渲染；
- 不使用 `dangerouslySetInnerHTML`、不注入 `<object>`/`<iframe>`；
- 拒绝以下内容：SVG（`<svg`/`<?xml`）、HTML（`<` 开头）、空文件、未知魔数；
- ICO/PNG/JPEG/GIF/WebP/BMP 以外一律拒绝；
- 缓存文件仅存储字节，不保留扩展名语义，不执行。

## 5. 缓存与本地数据

- 缓存目录 `<应用数据目录>/favicon-cache/`，随用户配置目录权限；
- 不缓存失败结果，避免把错误页当成图标；
- 删除网址后按 origin 引用计数清理；
- 缓存不含 HTML、Cookie、认证头、URL 查询串正文（metadata 只存 origin 与最终图标地址，
  用于诊断；如含签名参数，仅在本地文件，不写日志）。

## 6. 日志与错误文案

| 场景 | 允许写 | 禁止写 |
|---|---|---|
| 图标抓取失败 | 错误类别、HTTP 状态、origin 哈希 | 完整 URL、HTML 片段 |
| 浏览器启动失败 | `launch_error_reason`（不含本地路径细节） | 完整 exe 路径到用户提示 |
| 导航日志 | 目标名称、请求/实际动作、回退原因 | URL 查询串、凭证 |

## 7. 用户授权边界

- 添加/删除网址是配置行为，不需要额外授权；
- 打开外部浏览器属于启动其他应用：只在用户点击时执行，不做后台自动打开；
- 内网网址的图标抓取被拒绝时，界面必须说明「图标不可用（内网地址不抓取）」，
  不能静默或伪造成功。
