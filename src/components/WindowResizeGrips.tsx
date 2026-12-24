// 四边与四角缩放命中层（起始于主窗圆角区域裁剪的补偿，验收记录见
// tmp/acceptance/window-corner-resize/report.md）。
//
// 工作台窗口的 WebView2 内容铺满到窗口边缘，原生边框热区会被内容区吞掉；
// 圆角区域（Rust SetWindowRgn）还会裁掉原生 4×4 物理像素的角热区，四角即使
// 没有内容遮挡也收不到 WM_NCHITTEST。Win32 没有「视觉区域」之外的独立命中区域，
// 所以在区域内的边缘与角上放一层透明手柄接住指针，再交给原生缩放循环：
// - 四条边：8px 厚，左右/上下双向箭头，避开顶栏按钮与窗口控件；
// - 四个角：12px 见方，压在边手柄之上，斜向缩放优先。
import { getCurrentWindow, type Window } from "@tauri-apps/api/window";

type ResizeDirection = Parameters<Window["startResizeDragging"]>[0];

const GRIPS: ReadonlyArray<{ grip: string; direction: ResizeDirection }> = [
  { grip: "n", direction: "North" },
  { grip: "s", direction: "South" },
  { grip: "w", direction: "West" },
  { grip: "e", direction: "East" },
  { grip: "tl", direction: "NorthWest" },
  { grip: "tr", direction: "NorthEast" },
  { grip: "bl", direction: "SouthWest" },
  { grip: "br", direction: "SouthEast" },
];

export default function WindowResizeGrips() {
  return (
    <div className="resize-grips" aria-hidden="true">
      {GRIPS.map(({ grip, direction }) => (
        <div
          key={grip}
          className={`resize-grip grip-${grip}`}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            void getCurrentWindow().startResizeDragging(direction);
          }}
        />
      ))}
    </div>
  );
}
