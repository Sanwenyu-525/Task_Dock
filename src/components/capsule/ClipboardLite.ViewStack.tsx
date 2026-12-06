//! 从 `ClipboardLite.tsx` 拆出：二级视图栈的渲染层（图片 / 文本 / 文件 / 截图组 /
//! 复制切换）。
//!
//! 只替换面板内容（不新开窗口、不改面板尺寸），下层视图保持挂载；每层各自接入
//! overlayStack。本组件不维护视图栈状态，也不发起 IPC，回调由主骨架传入。

import type { ClipboardGroup } from "../../lib/bridge";
import ClipboardTargetView from "./ClipboardTargetView";
import {
  ClipboardLiteFilesView,
  ClipboardLiteGroupView,
  ClipboardLiteImageView,
  ClipboardLiteTextView,
  type ClipboardLiteView,
} from "./ClipboardLiteViews";

interface ClipboardLiteViewStackProps {
  views: ClipboardLiteView[];
  /** 当前列表快照里的实时分组（用于把已变化的组同步给下层分组视图）。 */
  liveGroups: ClipboardGroup[] | undefined;
  onBack: () => void;
  onPushView: (view: ClipboardLiteView) => void;
  onOpenFull: () => void;
  onCopyItem: (id: string, what: string) => Promise<boolean>;
  onCopyGroup: (group: ClipboardGroup) => Promise<boolean>;
  onPasteGroup: (group: ClipboardGroup) => void;
}

export default function ClipboardLiteViewStack({
  views,
  liveGroups,
  onBack,
  onPushView,
  onOpenFull,
  onCopyItem,
  onCopyGroup,
  onPasteGroup,
}: ClipboardLiteViewStackProps) {
  return (
    <>
      {views.map((view, index) => (
        <div
          className="cap-clip-view"
          key={view.kind === "group" ? `group:${view.group.id}` : `${view.kind}:${view.item.id}:${index}`}
          hidden={index !== views.length - 1}
        >
          {view.kind === "image" ? (
            <ClipboardLiteImageView
              item={view.item}
              sequence={view.sequence}
              liveGroup={
                view.sequence
                  ? liveGroups?.find((g) => g.id === view.sequence!.group.id)
                  : undefined
              }
              active={index === views.length - 1}
              onBack={onBack}
              onOpenFull={onOpenFull}
              onCopyItem={onCopyItem}
            />
          ) : view.kind === "text" ? (
            <ClipboardLiteTextView
              item={view.item}
              onBack={onBack}
              onOpenFull={onOpenFull}
              onCopyItem={onCopyItem}
            />
          ) : view.kind === "files" ? (
            <ClipboardLiteFilesView
              item={view.item}
              onBack={onBack}
              onOpenFull={onOpenFull}
              onCopyItem={onCopyItem}
            />
          ) : view.kind === "copy-switch" ? (
            <ClipboardTargetView
              item={view.item}
              active={index === views.length - 1}
              onBack={onBack}
            />
          ) : (
            <ClipboardLiteGroupView
              group={liveGroups?.find((g) => g.id === view.group.id) ?? view.group}
              onBack={onBack}
              onOpenFull={onOpenFull}
              onCopyGroup={onCopyGroup}
              onPasteGroup={onPasteGroup}
              onOpenImage={(_item, _index, sequence) =>
                onPushView({ kind: "image", item: _item, sequence })
              }
            />
          )}
        </div>
      ))}
    </>
  );
}
