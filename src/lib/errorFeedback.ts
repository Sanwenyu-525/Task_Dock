//! 每个窗口只有一个错误提示宿主。无宿主的小窗仍由诊断管道记录错误。
type ErrorPresenter = (message: string, options: {
  kind: "error" | "warning";
  code: string;
  detail?: string;
  action?: { label: string; run: () => void };
}) => void;

let presenter: ErrorPresenter | undefined;

export function bindErrorPresenter(next: ErrorPresenter): () => void {
  presenter = next;
  return () => {
    if (presenter === next) presenter = undefined;
  };
}

export const presentError: ErrorPresenter = (message, options) => presenter?.(message, options);
