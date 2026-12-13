import { useEffect, useRef } from "react";

/** Decorative grid motion: no React updates, pointer interception, or idle animation. */
export default function PreviewGridMotion() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    const host = canvas?.parentElement;
    const view = host?.ownerDocument.defaultView;
    if (!canvas || !host || !view) return;
    let ctx: CanvasRenderingContext2D | null = null;
    const motion = view.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let point: { x: number; y: number; at: number } | null = null;
    let surface: { width: number; height: number; scale: number } | null = null;

    const clear = () => {
      if (frame) view.cancelAnimationFrame(frame);
      frame = 0;
      point = null;
      surface = null;
      delete host.dataset.gridMoving;
    };
    function draw(now: number) {
      frame = 0;
      if (!point || !surface || !ctx) return;
      const elapsed = Math.max(0, now - point.at);
      if (elapsed >= 380 || motion.matches) { clear(); return; }
      const { width, height } = surface;
      const amplitude = (1 - elapsed / 380) * 3.5;
      ctx.clearRect(0, 0, width, height);
      ctx.beginPath();
      for (let y = 1; y < height; y += 12) {
        for (let x = 1; x < width; x += 12) {
          const dx = x - point.x;
          const dy = y - point.y;
          const distance = Math.hypot(dx, dy);
          const wave = distance > 0 && distance < 92
            ? Math.sin(distance / 13 - elapsed / 62) * (1 - distance / 92) * amplitude / distance
            : 0;
          const px = x + dx * wave;
          const py = y + dy * wave;
          ctx.moveTo(px + 1, py);
          ctx.arc(px, py, 1, 0, 2 * Math.PI);
        }
      }
      ctx.fill();
      frame = view!.requestAnimationFrame(draw);
    }

    function move(event: PointerEvent) {
      if (event.pointerType !== "mouse" || event.buttons || motion.matches) return;
      ctx ??= canvas!.getContext("2d");
      if (!ctx) return;
      const box = canvas!.getBoundingClientRect();
      const x = event.clientX - box.left;
      const y = event.clientY - box.top;
      if (x < 0 || y < 0 || x >= box.width || y >= box.height) return;
      const at = view!.performance.now();
      if (point && Math.hypot(x - point.x, y - point.y) < 1) return;
      if (!surface || box.width !== surface.width || box.height !== surface.height) {
        const scale = Math.min(2, view!.devicePixelRatio || 1);
        surface = { width: box.width, height: box.height, scale };
        canvas!.width = Math.ceil(box.width * scale);
        canvas!.height = Math.ceil(box.height * scale);
        ctx.setTransform(scale, 0, 0, scale, 0, 0);
        ctx.fillStyle = view!.getComputedStyle(canvas!).color;
      }
      host!.dataset.gridMoving = "";
      point = { x, y, at };
      if (!frame) frame = view!.requestAnimationFrame(draw);
    }

    host.addEventListener("pointermove", move);
    view.addEventListener("resize", clear);
    motion.addEventListener("change", clear);
    return () => {
      host.removeEventListener("pointermove", move);
      view.removeEventListener("resize", clear);
      motion.removeEventListener("change", clear);
      clear();
    };
  }, []);
  return <canvas ref={canvasRef} className="cl-preview-grid-motion" aria-hidden="true" />;
}
