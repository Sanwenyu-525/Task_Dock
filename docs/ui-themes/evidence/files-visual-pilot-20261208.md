# 全局视觉精修 Phase 1/2：文件工作区局部试点

基线：2026-12-08 `main@66c44f2b1ae8f6af54674416308ad1698c6ae605` 共享工作树（`git status --porcelain=v1 --untracked-files=all` 共 2240 条，暂存 0）。Phase 0 记录于 [审计与方案](../视觉系统-Phase0审计与文件工作区试点-20261207.md)，其 `f1abffa` 是历史基线。已读取本机 UI/UX Skill、项目 UI 验收 Skill，并复核现行横向导航与冻结样式契约。未提交、未重置。

## 文件归属

| 范围 | 本次权限与实际处理 |
| --- | --- |
| `src/components/files/files.css` | 文件工作区私有样式，仅改标题工具栏、目录标签轨背景、窗格工具栏及状态计数的既有声明。开工复核完整零上下文 Diff：现有改动从原文件第 1196 行起，新增试点触及的 2078 附近没有在途差异；地址搜索工具区和列表头部邻接现有变更，未在这些地方写入。 |
| `src/styles-tokens.css`、`src/styles-themes.css`、`src/styles-components.css`、`src/styles.css`、`src/styles-ui/**` | 共享文件有在途改动，全部只读。未复制 CSS、增加入口或另加覆盖层。 |
| 文件工作区组件、业务逻辑、预览 CSS、已有设计规范 | 只读，保留并行工作。只新增这一份试点记录。 |

私有样式文件 SHA-256：写入前 `ACDE70CF0B1C7E83578EBD436E184408BCBC02E7E57A97B3517D4708F410E172`；写入后 `B82B3627BE767F5CA5E72F0B9E9BB8AC648E8344E30011DE1BB39EEC4270F8CA`。这不是二进制或截图的指纹。

## 改动与保留项

- 标题区不再叠加紫色图标底和两个实边框；换为次级图标色、现有中性区域面，保留边框占位和原来的图标尺寸。页面与窗格工具栏把等值间距切到共享 Token，布局密度未主动调整。
- 目录标签轨保留浅色已声明的中性背景；没有主题专属值时回退到中性表面，不再用紫色混色。目录白色/实体选中底、悬停、焦点、尺寸和拖放声明不变。
- 状态计数改用现有次级文字色，提升可读性；底条边框、行高与布局都不动。
- 项目作用域、文件/回收站两组切换保持分段选中与透明页面导航的不同语义。不改应用全局背景、侧栏配色、地址搜索、列表与列头、资源管理「概览」冻结选中态。只改文件工作区 CSS，不改文件操作、快捷键、选择与预览代码；行为回归仍须实测。

## 验证

- `git diff --check -- src/components/files/files.css` 退出 0（Git 换行提示）；`npm run styles:guard -- --files src/components/files/files.css` 退出 0（1 个样式文件）。源码范围明确取消两个可见描边并收敛非交互区域品牌紫；不将其外推为视觉层次已经通过。
- `npm run docs:check` 报告模式退出 0，当前链接 0 断链，仍报 3 项移动端数据库事实不一致，不能当作严格通过。
- 定向 Vitest、类型检查、真实用户交互 **NOT_RUN**；仍有其他 Cargo 构建占用，未发现匹配的隔离当前 Dev，本轮不另起第二路构建。
- frosted/light、frosted/dark、dream-gradient/light、dream-gradient/dark 的相同样本前后原生截图全部 **NOT_VERIFIED**；普通/窄窗、Hover/Selected/Focus-visible 同样待测。无模拟或历史图代替。

结论：**源码试点已实施，真实视觉验收阻塞（BLOCKED）。** 不提出全局推广方案。

## 续改：窗格控件与列头（2026-12-08）

本次实际基线 `main@c2c4d77`，工作树 2220 条状态记录、暂存 0。只有 `src/components/files/files.css` 的非冲突规则发生产品改动。地址栏展示态与搜索框共用 26px 高度；列表/网格切换减少外圈描边，以中性填充表示选中、独立内环表示键盘焦点；面包屑悬停改通用中性样式，列头用二级文字色。目录白色选中态、冻结的「概览」、全局规则、文件操作和预览逻辑均未改。

CSS SHA-256：`b82b3627be767f5ca5e72f0b9e9bb8ac648e8344e30011de1bb39eec4270f8ca` → `b73d3444d5c4e914b9deee01aea472ec86dc69ff0fb10d0cc8a92bda206b16c1`。

- 定向样式守卫、`git diff --check` 均退出 0。
- `npm test -- --maxWorkers=1 src/components/files/FilesWorkspaceToolbar.navigation.test.tsx src/components/files/FilePane.addressBar.test.tsx src/components/files/FilesWorkspacePanel.previewPane.test.tsx`：退出 0，55/55。媒体测试中的 jsdom pause/load 提示不等于原生媒体验证。
- 四种主题与窗口状态仍缺真实隔离 WebView2 证据，不将组件测试外推为视觉验收，不扩大配色改造。
