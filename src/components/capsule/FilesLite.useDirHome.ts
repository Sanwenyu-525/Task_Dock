//! 胶囊首页目录 / 分区的交互动作 hooks（落库仍只经 `services/filesWorkspace/homeDirs` 唯一写入口）。
//!
//! 统一处理 busy 互斥、内联提示与校验文案；UI 只负责呈现与行内编辑态。

import { useCallback, useRef, useState } from "react";
import { useLocale } from "../../hooks/useLocale";
import { pickFolder } from "../../lib/filesWorkspace/folderPicker";
import {
  addPinnedDir,
  createDirSection,
  deleteDirSection,
  moveDirSection,
  moveDirToSection,
  removeHomeDir,
  renameDirSection,
  setDirSectionCollapsed,
} from "../../services/filesWorkspace/homeDirs";
import { useHomeDirs } from "../../hooks/useHomeDirs";
import {
  MAX_DIR_SECTIONS,
  MAX_PINNED_DIRS,
  normalizeDirSectionName,
} from "../../lib/filesWorkspace/persist";
import { normalizePath, samePath } from "../../lib/filesWorkspace/pathUtils";

export interface SectionSubmitResult {
  ok: boolean;
  error?: string;
}

/** 外部拖入里被 `fsStat` 判为非目录/不可用的路径计数（真实提示用）。 */
export interface HomeExternalDropCounts {
  files: number;
  invalid: number;
}

export function useDirHome(flash: (message: string) => void) {
  const { t } = useLocale();
  const home = useHomeDirs();
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const runBusy = useCallback(
    async <T,>(task: () => Promise<T>): Promise<T | undefined> => {
      if (busyRef.current) return undefined;
      busyRef.current = true;
      setBusy(true);
      try {
        return await task();
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [],
  );

  /** 选目录并加入首页（语义是「新增目录」，不叫收藏；不碰磁盘）。 */
  const onAddDir = useCallback(async () => {
    await runBusy(async () => {
      try {
        const result = await pickFolder({ title: t("capsule.files.addDirTitle") });
        if (result.status === "cancelled") {
          flash(t("capsule.files.addCancelled"));
          return;
        }
        if (result.status === "invalid") {
          flash(t("capsule.files.addInvalid"));
          return;
        }
        try {
          const added = await addPinnedDir(result.path);
          flash(
            added
              ? t("capsule.files.addDirOk")
              : t("capsule.files.addDirDuplicate"),
          );
        } catch {
          flash(t("capsule.files.addFailed"));
        }
      } catch {
        flash(t("capsule.files.addFailed"));
      }
    });
  }, [flash, runBusy, t]);

  /** 从首页/最近列表移除：只改列表数据，不碰磁盘。 */
  const onRemoveDir = useCallback(
    async (path: string, kind: "home" | "recent") => {
      await runBusy(async () => {
        try {
          await removeHomeDir(path);
          flash(
            kind === "home"
              ? t("capsule.files.removeHomeOk")
              : t("capsule.files.removeRecentOk"),
          );
        } catch {
          flash(t("capsule.files.removeFailed"));
        }
      });
    },
    [flash, runBusy, t],
  );

  /** 把首页目录移入指定分区。 */
  const onMoveDirToSection = useCallback(
    async (path: string, sectionId: string) => {
      const sectionName =
        home.sections.find((section) => section.id === sectionId)?.name ?? "";
      await runBusy(async () => {
        try {
          const ok = await moveDirToSection(path, sectionId);
          flash(
            ok
              ? t("capsule.files.sectionMoved", { name: sectionName })
              : t("capsule.files.sectionMoveFailed"),
          );
        } catch {
          flash(t("capsule.files.sectionMoveFailed"));
        }
      });
    },
    [flash, home.sections, runBusy, t],
  );

  /** 把分区内的目录移出分区（回到顶部未分区 chips）。 */
  const onMoveOutOfSection = useCallback(
    async (path: string) => {
      await runBusy(async () => {
        try {
          const ok = await moveDirToSection(path, null);
          flash(
            ok
              ? t("capsule.files.sectionMovedOut")
              : t("capsule.files.sectionMoveFailed"),
          );
        } catch {
          flash(t("capsule.files.sectionMoveFailed"));
        }
      });
    },
    [flash, runBusy, t],
  );

  /** 新建分区（可选把某个未分区目录一起移入）。 */
  const onCreateSection = useCallback(
    async (rawName: string, initialPath?: string): Promise<SectionSubmitResult> => {
      const name = normalizeDirSectionName(rawName);
      if (!name) return { ok: false, error: t("capsule.files.sectionNameEmpty") };
      if (home.sections.length >= MAX_DIR_SECTIONS) {
        return { ok: false, error: t("capsule.files.sectionLimit") };
      }
      if (
        home.sections.some(
          (section) => section.name.toLowerCase() === name.toLowerCase(),
        )
      ) {
        return { ok: false, error: t("capsule.files.sectionDuplicate") };
      }
      let result: SectionSubmitResult = {
        ok: false,
        error: t("capsule.files.sectionActionFailed"),
      };
      await runBusy(async () => {
        try {
          const created = await createDirSection(name, initialPath);
          if (created) {
            result = { ok: true };
            flash(
              initialPath
                ? t("capsule.files.sectionCreatedMoved", { name: created.name })
                : t("capsule.files.sectionCreated", { name: created.name }),
            );
          }
        } catch {
          result = { ok: false, error: t("capsule.files.sectionActionFailed") };
        }
      });
      return result;
    },
    [flash, home.sections, runBusy, t],
  );

  /** 重命名分区（空名/重名给出内联错误，不写入）。 */
  const onRenameSection = useCallback(
    async (sectionId: string, rawName: string): Promise<SectionSubmitResult> => {
      const name = normalizeDirSectionName(rawName);
      if (!name) return { ok: false, error: t("capsule.files.sectionNameEmpty") };
      const current = home.sections.find((section) => section.id === sectionId);
      if (!current) {
        return { ok: false, error: t("capsule.files.sectionActionFailed") };
      }
      if (
        home.sections.some(
          (section) =>
            section.id !== sectionId &&
            section.name.toLowerCase() === name.toLowerCase(),
        )
      ) {
        return { ok: false, error: t("capsule.files.sectionDuplicate") };
      }
      if (current.name === name) return { ok: true };
      let result: SectionSubmitResult = {
        ok: false,
        error: t("capsule.files.sectionActionFailed"),
      };
      await runBusy(async () => {
        try {
          const ok = await renameDirSection(sectionId, name);
          if (ok) {
            result = { ok: true };
            flash(t("capsule.files.sectionRenamed"));
          }
        } catch {
          result = { ok: false, error: t("capsule.files.sectionActionFailed") };
        }
      });
      return result;
    },
    [flash, home.sections, runBusy, t],
  );

  /** 删除分区：成员目录回到未分区，不删除首页目录、不碰磁盘。 */
  const onDeleteSection = useCallback(
    async (sectionId: string) => {
      const name =
        home.sections.find((section) => section.id === sectionId)?.name ?? "";
      await runBusy(async () => {
        try {
          const ok = await deleteDirSection(sectionId);
          flash(
            ok
              ? t("capsule.files.sectionDeleteOk", { name })
              : t("capsule.files.sectionActionFailed"),
          );
        } catch {
          flash(t("capsule.files.sectionActionFailed"));
        }
      });
    },
    [flash, home.sections, runBusy, t],
  );

  /** 分区上移/下移（顺序写回数组顺序）。 */
  const onMoveSection = useCallback(
    async (sectionId: string, direction: -1 | 1) => {
      await runBusy(async () => {
        try {
          const ok = await moveDirSection(sectionId, direction);
          if (!ok) flash(t("capsule.files.sectionActionFailed"));
        } catch {
          flash(t("capsule.files.sectionActionFailed"));
        }
      });
    },
    [flash, runBusy, t],
  );

  /** 折叠/展开分区（持久化状态，跨窗口同帧同步）。 */
  const onToggleSectionCollapsed = useCallback(
    async (sectionId: string, collapsed: boolean) => {
      await runBusy(async () => {
        try {
          const ok = await setDirSectionCollapsed(sectionId, collapsed);
          if (!ok) flash(t("capsule.files.sectionActionFailed"));
        } catch {
          flash(t("capsule.files.sectionActionFailed"));
        }
      });
    },
    [flash, runBusy, t],
  );

  /**
   * 外部 OS 拖入首页的目录批量落库：只经既有 `addPinnedDir` / `moveDirToSection`
   * 写入口；多目录按输入去重，逐项统计新增/移入/重复/上限/失败，并给真实内联提示。
   */
  const onDropExternalDirs = useCallback(
    async (
      dirs: string[],
      sectionId: string | null,
      rejected: HomeExternalDropCounts,
    ) => {
      await runBusy(async () => {
        const section = sectionId
          ? (home.sections.find((item) => item.id === sectionId) ?? null)
          : null;
        if (sectionId && !section) {
          flash(t("capsule.files.homeDropSectionMissing"));
          return;
        }
        let added = 0;
        let placedAdded = 0;
        let moved = 0;
        let duplicate = 0;
        let limit = 0;
        let sectionFailed = 0;
        let failed = 0;
        let files = rejected.files;
        let invalid = rejected.invalid;
        const pinnedPaths = [...home.pinned];
        const seenInput = new Set<string>();

        for (const raw of dirs) {
          const target = normalizePath(raw);
          if (!target) {
            invalid++;
            continue;
          }
          const inputKey = target.toLowerCase();
          if (seenInput.has(inputKey)) continue;
          seenInput.add(inputKey);

          const existing = pinnedPaths.find((path) => samePath(path, target));
          if (existing) {
            if (section) {
              const currentSection = home.sections.find((item) =>
                item.dirs.some((path) => samePath(path, existing)),
              );
              if (currentSection?.id !== section.id) {
                try {
                  const ok = await moveDirToSection(existing, section.id);
                  if (ok) moved++;
                  else failed++;
                } catch {
                  failed++;
                }
              } else {
                duplicate++;
              }
            } else {
              duplicate++;
            }
            continue;
          }
          if (pinnedPaths.length >= MAX_PINNED_DIRS) {
            limit++;
            continue;
          }
          try {
            const ok = await addPinnedDir(target);
            if (!ok) {
              duplicate++;
              continue;
            }
            added++;
            pinnedPaths.push(target);
            if (section) {
              try {
                const okMove = await moveDirToSection(target, section.id);
                if (okMove) placedAdded++;
                else sectionFailed++;
              } catch {
                sectionFailed++;
              }
            }
          } catch {
            failed++;
          }
        }

        const sectionOk = section ? placedAdded + moved : 0;
        const cleanTotal = section ? sectionOk : added;
        const skips =
          duplicate + limit + sectionFailed + failed + files + invalid;

        if (skips === 0 && cleanTotal > 0) {
          flash(
            section
              ? t("capsule.files.homeDropSectionDone", {
                  count: cleanTotal,
                  name: section.name,
                })
              : t("capsule.files.homeDropAdded", { count: cleanTotal }),
          );
          return;
        }

        if (added === 0 && moved === 0 && placedAdded === 0) {
          if (
            duplicate === 1 &&
            files === 0 &&
            invalid === 0 &&
            limit === 0 &&
            failed === 0 &&
            sectionFailed === 0
          ) {
            flash(t("capsule.files.addDirDuplicate"));
            return;
          }
          if (
            files > 0 &&
            invalid === 0 &&
            duplicate === 0 &&
            limit === 0 &&
            failed === 0 &&
            sectionFailed === 0
          ) {
            flash(t("capsule.files.homeDropOnlyDirs"));
            return;
          }
          if (
            invalid > 0 &&
            files === 0 &&
            duplicate === 0 &&
            limit === 0 &&
            failed === 0 &&
            sectionFailed === 0
          ) {
            flash(t("capsule.files.homeDropInvalid"));
            return;
          }
        }

        const parts: string[] = [];
        if (section) {
          if (placedAdded > 0) {
            parts.push(
              t("capsule.files.homeDropClauseAddedToSection", {
                count: placedAdded,
                name: section.name,
              }),
            );
          }
          if (moved > 0) {
            parts.push(
              t("capsule.files.homeDropClauseMoved", {
                count: moved,
                name: section.name,
              }),
            );
          }
        } else if (added > 0) {
          parts.push(t("capsule.files.homeDropClauseAdded", { count: added }));
        }
        if (duplicate > 0) {
          parts.push(t("capsule.files.homeDropClauseDuplicate", { count: duplicate }));
        }
        if (limit > 0) {
          parts.push(
            t("capsule.files.homeDropClauseLimit", {
              count: limit,
              max: MAX_PINNED_DIRS,
            }),
          );
        }
        if (files > 0) {
          parts.push(t("capsule.files.homeDropClauseFile", { count: files }));
        }
        if (invalid > 0) {
          parts.push(t("capsule.files.homeDropClauseInvalid", { count: invalid }));
        }
        if (sectionFailed > 0) {
          parts.push(
            t("capsule.files.homeDropClauseSectionFailed", { count: sectionFailed }),
          );
        }
        if (failed > 0) {
          parts.push(t("capsule.files.homeDropClauseFailed", { count: failed }));
        }
        flash(
          parts.length > 0
            ? parts.join(t("capsule.files.homeDropSep"))
            : t("capsule.files.homeDropInvalid"),
        );
      });
    },
    [flash, home.pinned, home.sections, runBusy, t],
  );

  return {
    ...home,
    busy,
    onAddDir,
    onRemoveDir,
    onMoveDirToSection,
    onMoveOutOfSection,
    onDropExternalDirs,
    onCreateSection,
    onRenameSection,
    onDeleteSection,
    onMoveSection,
    onToggleSectionCollapsed,
  };
}