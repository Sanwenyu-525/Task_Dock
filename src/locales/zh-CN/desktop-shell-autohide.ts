//! 桌面壳层 · 任务栏自动隐藏模块文案。
//! 只由「任务栏自动隐藏」模块维护；键名沿用 `desktopShell.*` / `settings.desktopShell.*` 前缀。
export const messages = {
  "settings.desktopShell.autoHide": "自动隐藏任务栏",
  "settings.desktopShell.autoHideDesc":
    "开启后三岛隐藏到屏幕底边之外，光标移到底部热区或岛屿上立即呼出；离开且无弹层时延迟约 0.65 秒隐藏。仅主屏三岛生效，副屏任务栏不参与。",
  "desktopShell.autoHide": "自动隐藏",
  "desktopShell.autoHideOn": "自动隐藏（已开启）",
  "desktopShell.autoHideToastOn": "已开启自动隐藏任务栏",
  "desktopShell.autoHideToastOff": "已关闭自动隐藏任务栏",
} as const;
