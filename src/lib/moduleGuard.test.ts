/**
 * @vitest-environment jsdom
 */
//! 模块级未保存守卫注册表：最后注册优先、脏判定、注销清理。
//! 集成拦截（switchModule / 项目切换）在 ProjectWorkspacePanel.nav.test.tsx 验证。

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  activeModuleGuard,
  dirtyModuleGuard,
  registerModuleGuard,
} from "./moduleGuard";

const unsubs: Array<() => void> = [];

function register(id: string, dirty: boolean, label = id) {
  const discard = vi.fn();
  const unsubscribe = registerModuleGuard({
    id,
    label: () => label,
    isDirty: () => dirty,
    discard,
  });
  unsubs.push(unsubscribe);
  return { discard, unsubscribe };
}

afterEach(() => {
  while (unsubs.length) unsubs.pop()?.();
});

describe("moduleGuard 注册表", () => {
  it("没有注册时活动守卫为空，可直接放行", () => {
    expect(activeModuleGuard()).toBeNull();
    expect(dirtyModuleGuard()).toBeNull();
  });

  it("最后注册的守卫优先（内层表单覆盖外层）", () => {
    register("outer", true, "人物档案");
    register("inner", false, "人物编辑表单");

    expect(activeModuleGuard()?.id).toBe("inner");
    // 最后注册的守卫不脏时不拦截；不会错误地使用外层脏守卫。
    expect(dirtyModuleGuard()).toBeNull();
  });

  it("脏守卫返回自身，并携带最新 label / discard", () => {
    const { discard } = register("form", true, "世界设定表单");
    const guard = dirtyModuleGuard();
    expect(guard?.id).toBe("form");
    expect(guard?.label()).toBe("世界设定表单");
    guard?.discard();
    expect(discard).toHaveBeenCalledTimes(1);
  });

  it("注销后回落到上一个守卫，且不会误删替换后的同 id 条目", () => {
    const outer = register("outer", true, "外层");
    const first = register("form", true, "旧表单");
    first.unsubscribe();

    expect(activeModuleGuard()?.id).toBe("outer");

    const replacement = register("form", false, "新表单");
    // 旧条目迟到的注销不能删掉同 id 的新条目。
    first.unsubscribe();
    expect(activeModuleGuard()?.id).toBe("form");
    expect(activeModuleGuard()?.label()).toBe("新表单");
    expect(replacement.discard).not.toHaveBeenCalled();
    expect(outer.discard).not.toHaveBeenCalled();
  });
});
