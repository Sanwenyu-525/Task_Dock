/* @vitest-environment jsdom */
// 说一句（quick_task）两条真实流程回归（2026-12-26）：
// 1) 麦克风权限刚授予后必须立刻重探语音能力：录音保存可用时，转成文字不能再显示「缺少麦克风权限」；
// 2) 创建任务成功后要明确反馈「任务已创建」、说明任务在哪，并能点「查看任务」直达详情。
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CaptureScreen } from "../CaptureScreen";

const page = vi.hoisted(() => ({
  push: vi.fn(),
  back: vi.fn(),
  toast: vi.fn(),
  onDataChanged: vi.fn(),
  requestPermission: vi.fn(),
  getCapabilities: vi.fn(),
  listenOnce: vi.fn(),
  saveCapture: vi.fn(),
  openSettings: vi.fn(async () => undefined),
}));

vi.mock("react-native", async () => {
  const R = await import("react");
  const host = (tag: string) => (props: { children?: React.ReactNode }) =>
    R.createElement(tag, null, props.children);
  return {
    Text: host("span"),
    View: host("div"),
    ScrollView: host("div"),
    Image: () => null,
    ActivityIndicator: () => null,
    TextInput: (props: {
      accessibilityLabel?: string;
      value?: string;
      onChangeText?: (value: string) => void;
      placeholder?: string;
    }) =>
      R.createElement("textarea", {
        "aria-label": props.accessibilityLabel,
        placeholder: props.placeholder,
        value: props.value ?? "",
        onChange: (event: { target: { value: string } }) => props.onChangeText?.(event.target.value),
      }),
    Alert: { alert: vi.fn() },
    Linking: { openSettings: page.openSettings },
    AppState: {
      currentState: "active",
      addEventListener: () => ({ remove: () => undefined }),
    },
    BackHandler: { addEventListener: () => ({ remove: () => undefined }) },
    PermissionsAndroid: {
      PERMISSIONS: { RECORD_AUDIO: "android.permission.RECORD_AUDIO" },
      RESULTS: { GRANTED: "granted", DENIED: "denied", NEVER_ASK_AGAIN: "never_ask_again" },
      request: page.requestPermission,
    },
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1, absoluteFill: {} },
    Platform: { OS: "android" },
  };
});
vi.mock("expo-camera", () => ({
  CameraView: () => null,
  useCameraPermissions: () => [{ granted: false, canAskAgain: true }, vi.fn(async () => ({ granted: true }))],
}));
vi.mock("expo-file-system", () => ({ File: class {} }));
vi.mock("../../../modules/voice-recorder", () => ({ default: null, voiceRecorderAvailable: false }));
vi.mock("../../../modules/speech-recognition", () => ({
  speechRecognitionAvailable: true,
  getSpeechCapabilities: page.getCapabilities,
  listenOnce: page.listenOnce,
  stopSpeechListening: vi.fn(),
  cancelSpeechListening: vi.fn(),
}));
vi.mock("../../components/AppBar", () => ({ AppBar: () => null }));
vi.mock("../../components/Badge", () => ({ Badge: () => null }));
vi.mock("../../components/GlassCard", () => ({
  GlassCard: ({ children }: React.PropsWithChildren) => React.createElement("div", null, children),
}));
vi.mock("../../components/IconTile", () => ({ iconTileRadius: (size: number) => Math.round(size * 0.28) }));
vi.mock("../../components/PressableScale", () => ({
  PressableScale: (
    props: React.PropsWithChildren<{
      onPress: () => void;
      disabled?: boolean;
      accessibilityLabel: string;
    }>,
  ) =>
    React.createElement(
      "button",
      {
        "aria-label": props.accessibilityLabel,
        onClick: props.onPress,
        disabled: props.disabled,
      },
      props.children,
    ),
}));
vi.mock("../../components/PermissionSheet", () => ({
  PermissionSheet: (props: {
    visible: boolean;
    title: string;
    message: string;
    primaryLabel: string;
    onPrimary: () => void;
    fallbackLabel: string;
    onFallback: () => void;
  }) =>
    props.visible
      ? React.createElement(
          "div",
          { "data-permission-sheet": "true" },
          React.createElement("span", null, props.title),
          React.createElement("p", null, props.message),
          React.createElement(
            "button",
            { "aria-label": props.primaryLabel, onClick: props.onPrimary },
            props.primaryLabel,
          ),
          React.createElement(
            "button",
            { "aria-label": props.fallbackLabel, onClick: props.onFallback },
            props.fallbackLabel,
          ),
        )
      : null,
}));
vi.mock("../../components/QuickTaskConfirmSheet", () => ({
  QuickTaskConfirmSheet: (props: {
    visible: boolean;
    draft: { title: string } | null;
    onConfirm: (value: { title: string; remindAt: null; advanceMinutes: null }) => void;
  }) =>
    props.visible && props.draft
      ? React.createElement(
          "button",
          {
            "aria-label": "确认任务",
            onClick: () =>
              props.onConfirm({ title: props.draft!.title, remindAt: null, advanceMinutes: null }),
          },
          "确认任务",
        )
      : null,
}));
vi.mock("../../components/SegmentedControl", () => ({
  SegmentedControl: (props: {
    options: { value: string; label: string }[];
    value: string;
    onChange: (value: string) => void;
  }) =>
    React.createElement(
      "div",
      null,
      props.options.map((option) =>
        React.createElement(
          "button",
          {
            key: option.value,
            "aria-label": option.label,
            "data-selected": option.value === props.value ? "true" : undefined,
            onClick: () => props.onChange(option.value),
          },
          option.label,
        ),
      ),
    ),
}));
vi.mock("../../components/ToggleSwitch", () => ({ ToggleSwitch: () => null }));
vi.mock("../../components/icons/AppIcon", () => ({ AppIcon: () => null }));
vi.mock("../../feedback/ToastProvider", () => ({ useToast: () => ({ showToast: page.toast }) }));
vi.mock("../../db/captureStash", () => ({
  addStashItem: vi.fn(),
  listStash: vi.fn(async () => []),
  removeStashItem: vi.fn(),
  removeStashItems: vi.fn(),
  stashTotalBytes: () => 0,
  updateStashItem: vi.fn(),
}));
vi.mock("../../db/captureSave", () => ({ saveCapture: page.saveCapture }));
vi.mock("../../db/kv", () => ({ getSetting: vi.fn(async () => "1") }));
vi.mock("../../db/syncConnection", () => ({ loadConnection: vi.fn(async () => null) }));
vi.mock("../../lib/sync/autoSync", () => ({ requestAutoSync: vi.fn() }));
vi.mock("../../lib/sync/attachmentTransfer", () => ({ transferAttachmentsByIds: vi.fn() }));
vi.mock("../../lib/capture/storage", () => ({
  MAX_CAPTURE_ITEMS: 50,
  deleteStoredFileQuietly: vi.fn(),
  fileUriFromPath: (value: string) => value,
  pathFromFileUri: (value: string) => value,
  persistIntoCaptureStore: vi.fn(),
}));
vi.mock("../../lib/capture/limits", () => ({
  describeQuotaRejection: () => "超出上限",
  planCaptureBatch: () => ({ accepted: [], rejected: [] }),
}));
vi.mock("../../lib/capture/draft", () => ({
  clearCaptureDraft: vi.fn(async () => undefined),
  loadCaptureDraft: vi.fn(async () => null),
  saveCaptureDraft: vi.fn(async () => undefined),
}));
vi.mock("../../lib/capture/summary", () => ({
  formatBytes: (value: number) => `${value} B`,
  formatDuration: () => "0:00",
}));
vi.mock("../../lib/errors", () => ({
  describeError: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}));
vi.mock("../../lib/id", () => ({ newId: (prefix: string) => `${prefix}-test` }));
vi.mock("../../lib/insets", () => ({ useWindowInsets: () => ({ top: 0, bottom: 0 }) }));
vi.mock("../../lib/pendingShare", () => ({
  consumePendingShare: () => null,
  subscribePendingShare: () => () => undefined,
}));
vi.mock("../../lib/widgetSnapshot", () => ({ notifyWidgetDataChanged: vi.fn() }));
vi.mock("../../notifications/reminderEngine", () => ({ SNOOZE_SETTING_KEY: "snooze" }));
vi.mock("../../notifications/reminders", () => ({ scheduleReminder: vi.fn(async () => true) }));
vi.mock("../../features/tools/shareIntake", () => ({
  offerImageDraft: vi.fn(),
  offerLinkDraft: vi.fn(),
  offerSnippetDraft: vi.fn(),
  offerTextDraft: vi.fn(),
}));
vi.mock("../../features/tools/shared/sendToDesktop", () => ({ sendToolFileToDesktop: vi.fn() }));
vi.mock("../../theme/ThemeProvider", () => ({ useTheme: () => ({ tokens: {} }) }));

const nav = { push: page.push, back: page.back };

let root: ReturnType<typeof createRoot>;
let host: HTMLElement;

const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const sheet = () => host.querySelector<HTMLElement>('[data-permission-sheet="true"]');
const sheetButton = (label: string) =>
  sheet()?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`) ?? null;

async function renderQuickTask() {
  await act(async () => {
    root.render(
      React.createElement(CaptureScreen, {
        nav: nav as never,
        onDataChanged: page.onDataChanged,
        intent: "quick_task",
      }),
    );
  });
  await act(async () => undefined);
}

const CAP_WITHOUT_PERMISSION = {
  available: true,
  onDevice: false,
  permission: false,
  sdkInt: 34,
  servicePackage: null,
  reason: "缺少麦克风权限，无法语音识别",
};
const CAP_WITH_PERMISSION = {
  available: true,
  onDevice: false,
  permission: true,
  sdkInt: 34,
  servicePackage: null,
  reason: null,
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  page.requestPermission.mockResolvedValue("granted");
  page.getCapabilities.mockResolvedValue(CAP_WITH_PERMISSION);
  page.listenOnce.mockResolvedValue({ text: "提醒我交房租", onDevice: false });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("说一句 · 转成文字权限提示", () => {
  it("权限授予后立刻重探语音能力，不再沿用旧的「缺少麦克风权限」", async () => {
    page.getCapabilities
      .mockResolvedValueOnce(CAP_WITHOUT_PERMISSION)
      .mockResolvedValue(CAP_WITH_PERMISSION);

    // 识别结果挂起：先观察授权后的能力刷新，再结束识别
    let resolveListen!: (value: { text: string; onDevice: boolean }) => void;
    page.listenOnce.mockReturnValue(
      new Promise((resolve) => {
        resolveListen = resolve;
      }),
    );

    await renderQuickTask();
    // 进入「转成文字」时探测到的旧快照（权限尚未授予）
    expect(host.textContent).toContain("缺少麦克风权限，无法语音识别");

    await act(async () => {
      button("开始语音转文字")!.click();
    });
    await act(async () => undefined);

    expect(page.requestPermission).toHaveBeenCalledWith("android.permission.RECORD_AUDIO");
    expect(page.getCapabilities.mock.calls.length).toBeGreaterThanOrEqual(2);
    // 授权后旧提示必须消失，换成真实的服务说明
    expect(host.textContent).not.toContain("缺少麦克风权限");
    expect(host.textContent).toContain("识别结果会经过系统语音服务");

    await act(async () => {
      resolveListen({ text: "提醒我交房租", onDevice: false });
    });
    await act(async () => undefined);
    expect(page.toast).toHaveBeenCalledWith("已转成文字（经过系统语音服务）", "success");
  });
});

describe("说一句 · 创建任务反馈", () => {
  it("确认创建后给出成功 Toast、任务标题与去向，并可「查看任务」", async () => {
    page.getCapabilities.mockResolvedValue(CAP_WITH_PERMISSION);
    page.listenOnce.mockResolvedValue({ text: "明天下午三点提醒我交房租", onDevice: false });
    page.saveCapture.mockImplementation(async (input: { text: string; task?: { title: string } }) => ({
      destination: "task",
      content: input.task?.title ?? input.text.split("\n")[0],
      taskId: "task-42",
      attachmentIds: [],
      attachmentCount: 0,
      duplicated: false,
    }));

    await renderQuickTask();
    await act(async () => {
      button("开始语音转文字")!.click();
    });
    await act(async () => undefined);

    // 识别出时间：弹确认卡
    expect(button("确认任务")).not.toBeNull();
    await act(async () => {
      button("确认任务")!.click();
    });
    await act(async () => undefined);

    const savedInput = page.saveCapture.mock.calls[0][0] as { task: { title: string } };
    const savedTitle = savedInput.task.title;
    expect(page.saveCapture).toHaveBeenCalledTimes(1);
    expect(page.toast).toHaveBeenCalledWith(`已创建任务：${savedTitle}`, "success");
    expect(page.onDataChanged).toHaveBeenCalled();
    expect(host.textContent).toContain("任务已创建");
    expect(host.textContent).toContain(savedTitle);
    // 去向说明必须使用任务页真实存在的分组名（不能写任务页里根本不存在的「待处理分组」）
    expect(host.textContent).toContain("已加入「任务」页的「");
    expect(host.textContent).toContain("」分组。");
    expect(host.textContent).not.toContain("待处理分组");

    const viewButton = button("查看任务");
    expect(viewButton).not.toBeNull();
    await act(async () => viewButton!.click());
    expect(page.push).toHaveBeenCalledWith("task_detail", undefined, undefined, "task-42");

    // 「继续采集」收起结果卡
    await act(async () => button("继续采集")!.click());
    expect(host.textContent).not.toContain("任务已创建");
  });
});

describe("说一句 · 麦克风被系统永久关闭时的兜底弹层", () => {
  it("系统不再询问：弹应用自己的 PermissionSheet，主操作「先用键盘输入」切回正文输入，去设置只做兜底", async () => {
    page.getCapabilities.mockResolvedValue(CAP_WITHOUT_PERMISSION);
    page.requestPermission.mockResolvedValue("never_ask_again");

    await renderQuickTask();
    expect(sheet()).toBeNull();
    expect(host.querySelector("textarea")).toBeNull();

    await act(async () => button("开始语音转文字")!.click());
    await act(async () => undefined);

    expect(sheet()).not.toBeNull();
    expect(sheet()!.textContent).toContain("麦克风权限已关闭");
    expect(sheet()!.textContent).toContain("系统不再弹出麦克风授权询问");
    expect(sheetButton("先用键盘输入")).not.toBeNull();
    expect(sheetButton("去系统设置开启麦克风")).not.toBeNull();

    // 兜底：去系统设置
    await act(async () => sheetButton("去系统设置开启麦克风")!.click());
    expect(page.openSettings).toHaveBeenCalledTimes(1);
    expect(sheet()).toBeNull();

    // 主操作：先用键盘输入（不需要任何权限，直接回正文输入）
    await act(async () => button("开始语音转文字")!.click());
    await act(async () => undefined);
    expect(sheet()).not.toBeNull();
    await act(async () => sheetButton("先用键盘输入")!.click());
    expect(sheet()).toBeNull();
    expect(host.querySelector("textarea")).not.toBeNull();
  });

  it("拒绝一次但仍可再问：不弹 PermissionSheet，Toast 只提示可再次授权，不把用户往系统设置赶", async () => {
    page.getCapabilities.mockResolvedValue(CAP_WITHOUT_PERMISSION);
    page.requestPermission.mockResolvedValue("denied");

    await renderQuickTask();
    await act(async () => button("开始语音转文字")!.click());
    await act(async () => undefined);

    expect(sheet()).toBeNull();
    const warn = page.toast.mock.calls.find((call) => call[1] === "warn");
    expect(warn).toBeDefined();
    expect(String(warn![0])).toContain("再点一次可重新授权");
    expect(String(warn![0])).not.toContain("系统设置");
    expect(page.openSettings).not.toHaveBeenCalled();
  });
});