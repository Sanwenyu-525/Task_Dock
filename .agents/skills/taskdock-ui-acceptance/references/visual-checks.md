## 视觉基准检查流程（核对设计图时使用）
1. **识别范围**：确定涉及的组件、模块、主题（light/dark/both）与 UI 状态；写进本轮检查表。
2. **查正式基准**：在 `assets/design-refs/manifest.json` 中按 `component` / `module` / `theme` / `state` 筛选 `status=approved` 的条目。只有这些条目能作为强制视觉基准。
3. **读图与约束**：打开命中的基准图，同时读 [references/visual-baselines.md](visual-baselines.md) 的适用范围、未覆盖场景与对比口径；命中正式基准时跑校验：

   ```bash
   python .agents/skills/taskdock-ui-acceptance/scripts/verify_design_refs.py --repo . --strict --require-approved
   ```

4. **查代码与 Token**：核对实际组件实现、`styles-themes.css` / `styles-ui.css` 语义 Token、主题/材质/预设 Dataset；不得只看设计图推断实现。
5. **选通道**：按 `docs/ACCEPTANCE_ROUTING.md` 选最少充分的 A–F 组合；B 预览只代表 harness，C 只覆盖真实 WebView2 输入，D 只覆盖控件树，E 覆盖原生窗口/合成，F 才覆盖物理手感。
6. **取真实截图**：必须取当前运行实例的截图；无法取真机证据时明确写 `缺少真机证据` / `ENVIRONMENT BLOCKED`，不得用设计图或旧截图代替本轮结果。
7. **对比目标图与真实截图**：逐项比较布局、间距、层级、圆角、玻璃材质、边缘、阴影、文字对比度、状态反馈。动态内容（真实任务数、时间、文件名）不同不判失败。
8. **输出差异**：分别记录“设计偏差”“实现/代码根因”“影响面”“严重度（P0–P3）”“验证通道”；不得把设计偏差直接断言为 CSS/Win32 根因。
9. **无正式基准**：按 `docs/ui-themes/`、语义 Token、现有组件层与用户当前需求验收，明确写“无经批准的效果图基准”；不得凭空生成目标图或把候选图当标尺。

## 拖拽与鼠标状态（专项必查）
- 分别验证 `cursor: grab`（静止可拖）与 `cursor: grabbing`（拖拽持续中）；只有 CSS 中存在 `grabbing` 不等于已修复，必须走实际指针按下→移动→释放路径。
- 覆盖指针取消、鼠标移出窗口、原生窗口移动、元素覆盖与命中测试、CSS 继承/覆盖、组件卸载后的状态清理。原生窗口拖动与 WebView 内交互分开取证。
- 截图不能证明拖拽流畅或光标持续性；动态行为用 C/E/F 的状态断言或连续采样，不用单张截图判通过。
