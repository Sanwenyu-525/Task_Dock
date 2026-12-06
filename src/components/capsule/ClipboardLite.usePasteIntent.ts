//! 胶囊的逐项粘贴携带截图组 ID 进入工作台，意图只在导航提交后消费。
import type { ClipboardGroup } from "../../lib/bridge";
import { openWorkbenchTarget } from "./actions";

export function usePasteIntent() {
  return {
    openPaste: (group: ClipboardGroup) => {
      void openWorkbenchTarget({ tab: "clipboard", sub: "paste-group", objectId: group.id });
    },
  };
}
