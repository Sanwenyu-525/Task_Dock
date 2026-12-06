import { useEffect, useState } from "react";
import { capabilitySkillFiles } from "../../../lib/bridge";
import type { SkillUsageGuide } from "./skillUsageGuide";

/** SKILL.md 也可能提及项目文件和将来的产物，仅把安装索引内的文件做成预览入口。 */
export function useSkillGuideFiles(installationId: string, resources: SkillUsageGuide["resources"]) {
  const [index, setIndex] = useState<{ paths: Set<string>; failed: boolean } | null>(null);
  useEffect(() => {
    let current = true;
    setIndex(null);
    const directories = new Map<string, Set<string>>();
    for (const { path } of resources) {
      const dir = path.slice(0, Math.max(0, path.lastIndexOf("/")));
      const wanted = directories.get(dir) ?? new Set<string>();
      wanted.add(path);
      directories.set(dir, wanted);
    }
    const match = async () => {
      const paths = new Set<string>();
      let failed = false;
      for (const [relativeDir, wanted] of directories) {
        let offset = 0;
        try {
          while (current && wanted.size > 0) {
            const page = await capabilitySkillFiles({ installationId, relativeDir, offset, limit: 100 });
            for (const node of page.nodes) {
              if (!node.isDir && wanted.delete(node.relativePath)) paths.add(node.relativePath);
            }
            if (!page.hasMore || page.nodes.length === 0) break;
            offset += page.nodes.length;
          }
        } catch {
          failed = true;
        }
      }
      if (current) setIndex({ paths, failed });
    };
    void match();
    return () => { current = false; };
  }, [installationId, resources]);
  return index;
}
