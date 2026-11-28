//! 逐项粘贴面板的说明区块：顶部一句话提示 + 可展开的「操作说明」。
//! 从 PastePanel.tsx 拆出，只负责展示与折叠切换；不读取任务状态、不发起 IPC。

export interface PastePanelHelpIntroProps {
  /** 说明是否展开 */
  showHelp: boolean;
  /** 切换展开/收起 */
  onToggleHelp: () => void;
  /** 各类内容的默认粘贴间隔（ms），由主面板从设置项计算后传入 */
  intervals: { text: number; html: number; image: number; files: number };
}

export default function PastePanelHelpIntro({
  showHelp,
  onToggleHelp,
  intervals,
}: PastePanelHelpIntroProps) {
  return (
    <>
      <div className="clip-paste-intro">
        <span className="clip-hint">点击卡片选择目标，右侧箭头仅跳转，不执行粘贴。</span>
        <button
          className="clip-hint-toggle"
          onClick={onToggleHelp}
          aria-expanded={showHelp}
          aria-controls="clip-paste-help"
        >
          {showHelp ? "收起说明" : "操作说明"}
        </button>
      </div>
      {showHelp && (
        <div className="clip-hint clip-paste-help" id="clip-paste-help">
          <p>
            仅在点击「开始」后执行：依次把每一项写入剪贴板并发送一次 <code>Ctrl+V</code>。
            默认间隔：文字 {intervals.text} ms / 富文本 {intervals.html} ms / 图片 {intervals.image} ms /
            文件 {intervals.files} ms；图片更保守。
          </p>
          <p>
            取消会在当前步骤结束后生效，未处理项目保留以便手动继续；继续时需重新选择仍存在的目标窗口。
            最后一项发送后会先完成独立收尾，再尝试恢复剪贴板；若期间你又复制了新内容，不会覆盖。
          </p>
          <p>
            目标应用是否真正接收内容无法自动验证，结果只说明「粘贴动作已发送」；
            状态中的「未确认」不是失败，也不会自动重发可能已被接收的内容。
          </p>
          <p>所有粘贴都只由你手动触发，不会在后台自动执行。</p>
        </div>
      )}
    </>
  );
}
