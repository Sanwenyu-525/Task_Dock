# 小说「修订与审校」卡片与导航走查

- 本轮 HEAD：76a432c；真实 Windows Debug + 当前 Vite 前端，使用隔离数据库和 WebView2 配置，没有重新构建。
- 分栏只承担几何与拖拽，不再绘制外卡和侧栏底色；轮次与问题清单同顶，同列等宽，卡间均为 16 CSS px。空态按内容收高，窄窗使用一处主滚动，保留全部操作。
- 小说沉浸导航复用全局竖线原语，展开分组的竖线与一级图标中心对齐，现有颜色及选中态不变。
- 当前 WebView2 执行日志见 [native-final.log](native-final.log)，尺寸、源码指纹与结果见 [results.json](native-1796392591487/results.json)。包含宽窗 1389×1000、窄窗 750×1000、矮窗 750×650；另验证打开「新建轮次」。未重新验证 Release 或物理拖拽。
- [Vitest](vitest-current.log)：3 个文件、44 个测试通过；[样式守卫](styles-final.log)：3 个文件。早先矮窗第一次复验失败保留于 [native-current.log](native-current.log)。

补验：设置页竖线到子项文字、小说导航竖线到子项图标分别实测 25.0 和 24.8 CSS px（均按 25px 设计），一级图标仍对准竖线中心。见 [实测结果](native-1796392760348/results.json) 与 [执行日志](sidebar-settings-parity.log)。
