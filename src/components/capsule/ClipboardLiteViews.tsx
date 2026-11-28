//! 剪贴板 Lite 二级视图：图片预览 / 文本查看 / 文件列表 / 截图组预览。
//!
//! 定位：**只在胶囊面板内替换内容区**，不新开窗口、不改面板尺寸与 Win32 裁剪区域。
//! - 图片复用 `useLargeImage`（既有原图 LRU 缓存上限 2 条、IPC 去重、按需加载）；
//! - 文本/文件/分组复用既有详情查询（clipboard_item / clipboard_group）与数据模型；
//! - 每个视图独立注册 `sublayer` 到 overlayStack：一次 Escape 只关当前一层，
//!   关闭后胶囊面板本身仍保留，再按一次才收起面板；
//! - 所有异步读取带请求序号，旧响应不得覆盖新视图。
//!
//! 拆分说明：本文件只保留统一导出入口（名称与 props 签名保持不变，外部 import 无需改动）。
//! 各职责已拆到同目录：
//! - `ClipboardLiteViews.helpers.ts`：纯计算、共享类型与展示上限常量；
//! - `ClipboardLiteViews.groupPage.ts`：组分页缓存、in-flight 合并与有界读取；
//! - `ClipboardLiteViews.Shell.tsx`：二级视图统一外壳；
//! - `ClipboardLiteViews.ImageView.tsx` / `.TextView.tsx` / `.FilesView.tsx` / `.GroupView.tsx`：四个视图；
//! - `ClipboardLiteViews.useImageSequence.ts`：图片序列状态与异步重建 hook。

export type { ClipboardLiteView, LiteImageSequence } from "./ClipboardLiteViews.helpers";
export { liteMeta, liteTitle, TEXT_RENDER_LIMIT } from "./ClipboardLiteViews.helpers";
export {
  clearGroupPageCache,
  groupPageCacheKey,
  loadGroupPage,
} from "./ClipboardLiteViews.groupPage";
export { ClipboardLiteFilesView } from "./ClipboardLiteViews.FilesView";
export { ClipboardLiteGroupView } from "./ClipboardLiteViews.GroupView";
export { ClipboardLiteImageView } from "./ClipboardLiteViews.ImageView";
export { ClipboardLiteTextView } from "./ClipboardLiteViews.TextView";
