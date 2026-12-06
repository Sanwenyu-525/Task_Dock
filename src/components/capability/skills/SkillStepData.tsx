import { useEffect, useState } from "react";
import { useLocale } from "../../../hooks/useLocale";
import { capabilitySkillFiles } from "../../../lib/bridge";
import type { SkillGuideStep } from "./skillUsageGuide";
import SkillEvidenceLine from "./SkillEvidenceLine";

/** 作者有时只写数据表名。仅在完整检查安装索引并找到唯一同名文件后提供预览。 */
export default function SkillStepData({ installationId, references, onOpen }: {
  installationId: string;
  references: SkillGuideStep["dataReferences"];
  onOpen: (path: string, origin: HTMLButtonElement) => void;
}) {
  const { t } = useLocale();
  const [paths, setPaths] = useState<Map<string, string | null>>(new Map());
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    const names = new Set(references.map(ref => ref.name));
    async function resolveNames() {
      const matches = new Map<string, string | null>();
      const directories = [""];
      // 大型包若超出浏览预算，保留原文引用；部分索引不足以确认文件名唯一。
      let pagesLeft = 24;
      for (const dir of directories) {
        let offset = 0;
        while (current) {
          if (!pagesLeft) return;
          pagesLeft--;
          const page = await capabilitySkillFiles({ installationId, relativeDir: dir, offset, limit: 250 });
          if (!current) return;
          for (const node of page.nodes) {
            if (node.isDir) directories.push(node.relativePath);
            else if (names.has(node.name)) matches.set(node.name, matches.has(node.name) ? null : node.relativePath);
          }
          if (!page.hasMore) break;
          if (!page.nodes.length || !pagesLeft) return;
          offset += page.nodes.length;
        }
        if (!current) return;
      }
      if (current) setPaths(matches);
    }
    void resolveNames().catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [installationId, references]);
  return <div><strong>{t("cap.skill.guide.dataSources")}</strong>
    {[...new Set(references.map(ref => ref.context))].map(context => {
      const files = references.filter(ref => ref.context === context).flatMap(ref => {
        const path = paths.get(ref.name);
        return path ? [{ path, label: ref.name }] : [];
      });
      return <p key={context}><SkillEvidenceLine line={context} references={files} onOpen={onOpen} /></p>;
    })}
    {failed && <p className="sk-guide-missing">{t("cap.skill.guide.indexFailed")}</p>}
  </div>;
}
