# 网站图标（Favicon）获取与缓存规范

> 最后更新：2026-12-05
> 事实依据：`src-tauri/src/navigation/favicon.rs`、
> `src-tauri/src/shelf/url_download.rs`、`src/components/apps/browser/WebsiteFavicon.tsx`

## 1. 目标

卡片展示尽量与浏览器标签页一致的真实图标，而不是统一字母图标。成功时使用网站
自身声明的图标；失败时回退统一默认图标，且**不影响打开网址**。

## 2. 获取顺序（严格按序）

1. 用独立前缀读取模式抓取 HTML，最多读 128 KiB，读到头部结束即停止。文件和图标下载继续执行完整响应大小校验；
2. 解析 `<link>` 的 `rel` / `href`，按优先级：
   - `rel` 含 `icon`（含 `shortcut icon`）；
   - `rel` 含 `apple-touch-icon`；
   - 跳过 `mask-icon` 与其他非图片 rel；
3. `href` 支持绝对路径、协议相对（`//host/icon.png`）、根相对、相对路径；
   一律以**重定向后的最终 URL** 为基准解析；
4. 合并 HTML 与 Web App Manifest 的声明并去重。最多尝试六个地址，其中最后一个名额保留给最终 origin 的 `/favicon.ico`；
5. 仍失败 → 返回错误，前端显示默认图标（不缓存失败结果）。

不使用第三方公共 Favicon 服务，不猜测 CDN 地址。

## 3. 请求边界

| 项目 | 值 |
|---|---|
| 协议 | 仅 `http` / `https` |
| URL 凭证 | 禁止（`user:pass@`） |
| HTML 上限 | 128 KiB |
| 图标上限 | **256 KiB** |
| 重定向 | 最多 5 跳，每跳重新校验 URL 与 DNS 结果；禁止 https→http |
| 超时 | 复用 20s 总超时 / 6s 连接超时 |
| 代理 | 禁用系统代理，保证 DNS 钉扎不被绕过 |
| 响应校验 | 识别字节魔数并实际解码，失败后尝试下一候选 |
| SVG | **拒绝**（`<svg` / `<?xml` 视为不安全文本，不做渲染） |

## 4. 允许的图片格式

| 魔数 | 格式 | MIME |
|---|---|---|
| `89 50 4E 47` | PNG | `image/png` |
| `FF D8 FF` | JPEG | `image/jpeg` |
| `GIF8` | GIF | `image/gif` |
| `RIFF….WEBP` | WebP | `image/webp` |
| `00 00 01 00` | ICO | `image/x-icon` |
| `42 4D` | BMP | `image/bmp` |

栅格图片最大边长为 4096。ICO 按声明面积从大到小尝试，选用尺寸吻合且可解码的第一张子图。PNG 子图直接返回，DIB 子图以单图 ICO 返回。损坏缓存视为未命中。

其他一律拒绝（包括 HTML 错误页、SVG、字体、脚本）。前端只通过 `<img src="data:…">`
展示，不使用 `dangerouslySetInnerHTML`，不把图标写入 DOM 以外的地方。

## 5. 缓存

| 项目 | 设计 |
|---|---|
| 位置 | `<应用数据目录>/favicon-cache/` |
| 键 | URL **origin**（scheme + host + port）的 SHA-256 |
| 文件 | `<hash>.bin`（校验后的图标字节）+ `<hash>.json`（origin、mime、source_url、fetched_at） |
| 有效期 | **7 天**（读取时判断，过期视为未命中并重抓） |
| 同 origin | 多个网址共享同一份缓存（同一站点只请求一次） |
| 手动刷新 | `force=true` 跳过 TTL，重抓并覆盖 |
| 失败 | 不写缓存；前端保留默认图标；下次进入页面可重试 |
| 上限 | 单图标 256 KiB；超出拒绝缓存 |
| 原子写 | 先写临时文件再重命名，避免半截文件 |

缓存目录属于本机瞬时数据，不进入备份包，不写入数据库。

## 6. 清理与引用计数

删除网址后：

1. 解析被删网址的 origin；
2. 查询剩余 `target_type='url'` 目标中是否存在同 origin；
3. 只有**没有任何剩余引用**时才删除该 origin 的 `.bin` / `.json`；
4. 其他网址仍在使用时保留缓存，避免误删。

删除浏览器应用目标与缓存无关；隐藏网址不触发清理（仍可能被恢复显示）。

## 7. 并发与性能

- 后端全局同时最多 **4 个**图标网络请求（信号量），避免一次打开页面打爆网络；
- 前端按 origin 去重，同一 origin 的多张卡片共享一个结果；
- 命中缓存不占用网络并发额度；
- 页面卸载/切换视图后，迟到的图标结果不得写入已卸载组件的状态；
- 不做后台轮询，不做定时刷新。

## 8. 前端状态机

```text
idle → loading → ready      （data URL 可直接展示）
             ↘ fallback     （后端明确失败：默认图标）
             ↘ aborted      （组件卸载/请求被新请求取代：不展示错误）
```

- `loading`：固定尺寸占位（骨架），不发散布局；
- `ready`：`<img>` + `alt=""`（名称已在卡片文本中），`draggable=false`；
- `fallback`：统一 Globe 图标，提供 `data-tip="图标不可用"`；
- 手动刷新：卡片菜单「刷新图标」→ `force=true` → 成功/失败均有 Toast 反馈。

## 9. 安全与隐私

- 不在日志、Toast、导航记录中输出完整图标 URL（可能含签名参数）；
- 不把抓取到的 HTML 片段写入日志；
- 私有/内网/回环地址由 `url_download` 直接拒绝，前端只显示默认图标；
- 内网网址仍可通过用户指定的外部浏览器正常打开；
- 图标内容不执行、不解析为脚本、不写入可执行扩展名。
