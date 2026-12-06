import { WorkspacePanel, WorkspaceState } from "../../../components/ui";

const EXPORT_TARGETS = [
  { key: "epub", label: "EPUB 电子书", desc: "适合电子阅读器与主流阅读 App" },
  { key: "pdf", label: "PDF 文档", desc: "高保真排版，适合发布与归档" },
  { key: "docx", label: "DOCX 文档", desc: "便于二次编辑与协作" },
  { key: "ebook", label: "电子书发布", desc: "EPUB / MOBI 等渠道上架" },
  { key: "docs", label: "文档交付", desc: "DOCX / PDF 对外交付" },
  { key: "serial", label: "平台连载", desc: "同步至连载平台" },
] as const;

/** 规划中的能力只展示状态。 */
export function NovelPublishTargets() {
  return (
    <WorkspacePanel title="其他格式与渠道" testId="publish-formats">
      <WorkspaceState
        kind="unavailable"
        density="inline"
        title="以下格式和发布渠道尚未接入"
        testId="publish-export-unavailable"
      />
      <ul className="novel-pub-targets">
        {EXPORT_TARGETS.map((target) => (
          <li key={target.key} className="novel-pub-target">
            <span className="novel-pub-target-text">
              <span className="novel-pub-target-title">{target.label}</span>
              <span className="novel-pub-target-desc">{target.desc}</span>
            </span>
            <span className="novel-pub-tag">未接入</span>
          </li>
        ))}
      </ul>
    </WorkspacePanel>
  );
}
