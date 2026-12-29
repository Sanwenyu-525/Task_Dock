//! 对话框、确认框与锚定弹层的预览场景。
//!
//! 统一使用真实 Dialog / ConfirmDialog / Popover；Adapter 只管理开关与演示文案，
//! 不复制弹层的定位、焦点陷阱或 Escape 逻辑。

import { useEffect, useRef, useState, type ReactNode } from "react";

import { ConfirmDialog, Dialog, Popover, PromptDialog } from "../../../ui";
import type { PreviewAdapterProps, PreviewScenario } from "../types";
import { PREVIEW_COMPONENT_ID } from "../componentIds";
import { DemoButton, DemoNote, DemoStatus } from "../demoKit";

function useControlledOpen(
  props: Record<string, unknown>,
  setProp: (name: string, value: unknown) => void,
  log: (message: string) => void,
  labels: { opened: string; closed: string },
) {
  const controlled = props.open;
  const [open, setOpen] = useState(Boolean(controlled));
  useEffect(() => {
    if (typeof controlled === "boolean") setOpen(controlled);
  }, [controlled]);
  const update = (next: boolean) => {
    setOpen(next);
    setProp("open", next);
    log(next ? labels.opened : labels.closed);
  };
  return [open, update] as const;
}

export function DialogAdapter({ props, log, setProp }: PreviewAdapterProps) {
  const [open, update] = useControlledOpen(props, setProp, log, {
    opened: "对话框已打开",
    closed: "对话框已关闭",
  });
  const size = (props.size as "sm" | "md" | "lg" | undefined) ?? "md";
  const body = (props.children as ReactNode) ?? <DemoNote>Dialog 的真实渲染：焦点陷阱、Escape 与遮罩都由公共弹层栈处理。</DemoNote>;
  const footer = (
    <>
      <DemoButton
        variant="primary"
        onClick={() => {
          update(false);
          log("已确认：对话框演示完成");
        }}
      >
        确认
      </DemoButton>
      <DemoButton onClick={() => update(false)}>取消</DemoButton>
    </>
  );

  return (
    <>
      <DemoButton variant="primary" onClick={() => update(true)}>
        打开对话框
      </DemoButton>
      <DemoStatus label="当前状态" value={open ? "打开" : "关闭"} />
      <Dialog
        open={open}
        onClose={() => update(false)}
        title={typeof props.title === "string" ? props.title : "示例对话框"}
        size={size}
        dismissOnScrim={props.dismissOnScrim !== false}
        footer={footer}
      >
        {body}
      </Dialog>
    </>
  );
}

function ConfirmDialogAdapter({ props, log, setProp }: PreviewAdapterProps) {
  const [open, update] = useControlledOpen(props, setProp, log, {
    opened: "确认框已打开",
    closed: "确认框已关闭",
  });
  return (
    <>
      <DemoButton onClick={() => update(true)}>打开确认框</DemoButton>
      <DemoStatus label="当前状态" value={open ? "等待确认" : "关闭"} />
      <ConfirmDialog
        open={open}
        title={typeof props.title === "string" ? props.title : "删除这个组件源？"}
        detail={(props.detail as ReactNode) ?? "仅删除 Task Dock 索引，不会改动源目录。"}
        confirmLabel={typeof props.confirmLabel === "string" ? props.confirmLabel : "删除索引"}
        cancelLabel={typeof props.cancelLabel === "string" ? props.cancelLabel : "取消"}
        danger={Boolean(props.danger)}
        busy={Boolean(props.busy)}
        onConfirm={() => {
          update(false);
          log("已确认：索引删除演示完成");
        }}
        onCancel={() => {
          update(false);
          log("已取消确认");
        }}
      />
    </>
  );
}

function PromptDialogAdapter({ props, log, setProp }: PreviewAdapterProps) {
  const [open, update] = useControlledOpen(props, setProp, log, {
    opened: "输入对话框已打开",
    closed: "输入对话框已关闭",
  });
  const [status, setStatus] = useState("等待输入");
  return (
    <>
      <DemoButton onClick={() => update(true)}>重命名工作区</DemoButton>
      <DemoStatus label="当前结果" value={status} />
      <PromptDialog
        open={open}
        title={typeof props.title === "string" ? props.title : "重命名工作区"}
        description={
          typeof props.description === "string" ? props.description : "输入新的工作区名称，修改后会立即同步到侧栏。"
        }
        defaultValue={typeof props.defaultValue === "string" ? props.defaultValue : "任务面板"}
        maxLength={typeof props.maxLength === "number" ? props.maxLength : 24}
        confirmLabel={typeof props.confirmLabel === "string" ? props.confirmLabel : "保存"}
        cancelLabel={typeof props.cancelLabel === "string" ? props.cancelLabel : "取消"}
        onConfirm={(value) => {
          setStatus(`已重命名：${value}`);
          update(false);
          log(`已重命名：${value}`);
        }}
        onCancel={() => {
          setStatus("已取消");
          update(false);
          log("已取消");
        }}
      />
    </>
  );
}

export function PopoverAdapter({ props, log, setProp }: PreviewAdapterProps) {
  const [open, setOpen] = useState(Boolean(props.open));
  const triggerRef = useRef<HTMLButtonElement>(null);
  const controlled = props.open;
  useEffect(() => {
    if (typeof controlled === "boolean") setOpen(controlled);
  }, [controlled]);

  const update = (next: boolean) => {
    setOpen(next);
    setProp("open", next);
    log(next ? "弹层已打开" : "弹层已关闭");
  };
  const placement = (props.placement as "bottom-start" | "bottom-end" | "top-start" | undefined) ?? "bottom-start";
  const appearance = props.appearance === "island" ? "island" : props.appearance === "glass" ? "glass" : "default";

  return (
    <div className="cl-demo-pop-anchor">
      {/* 修复点：触发按钮必须把真实 DOM 节点交给 anchorRef，否则 Popover 会定位到 (0,0)。 */}
      <button
        ref={triggerRef}
        type="button"
        className="btn sm cl-demo-trigger"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => update(!open)}
      >
        打开弹层
      </button>
      <DemoStatus label="弹层状态" value={open ? "已打开" : "已关闭"} />
      <Popover
        open={open}
        onOpenChange={update}
        anchorRef={triggerRef}
        placement={placement}
        className="cl-demo-popover"
        appearance={appearance}
        role="dialog"
        ariaLabel="示例弹层"
      >
        <div className="cl-demo-pop">
          <strong>锚定弹层</strong>
          <DemoNote>
            这是 Popover 的真实渲染：点击外部、Escape、窗口 resize 都由公共定位与弹层栈处理。
          </DemoNote>
          <DemoButton onClick={() => update(false)}>关闭弹层</DemoButton>
        </div>
      </Popover>
    </div>
  );
}

const dialogContext = ["theme", "portal", "overlay-stack", "locale"] as const;

const longBody = (
  <div className="cl-demo-long">
    {Array.from({ length: 9 }, (_, index) => (
      <p key={index}>
        第 {index + 1} 段：这是用于验证对话框长内容滚动的示例文本。标题栏与底部操作保持固定，
        只有内容区滚动。
      </p>
    ))}
  </div>
);

export const overlayDialogScenarios: Record<string, PreviewScenario[]> = {
  [PREVIEW_COMPONENT_ID.Dialog]: [
    {
      scenarioId: "closed",
      title: "默认关闭",
      description: "默认不挂载浮层；点击按钮才打开真实 Dialog。",
      initialProps: { open: false, size: "md", title: "示例对话框" },
      Adapter: DialogAdapter,
      contextRequirements: [...dialogContext],
      expectedInteractions: [
        { id: "open", label: "点击「打开对话框」", kind: "click", observable: "对话框已打开" },
        { id: "close", label: "按 Escape 或点击关闭", kind: "keyboard", observable: "对话框已关闭" },
      ],
      mode: "interactive",
    },
    {
      scenarioId: "open",
      title: "默认打开",
      description: "进入场景即展示真实遮罩、面板与焦点陷阱。",
      initialProps: { open: true, size: "md", title: "默认打开的对话框" },
      Adapter: DialogAdapter,
      contextRequirements: [...dialogContext],
      expectedInteractions: [{ id: "close", label: "关闭对话框", kind: "click", observable: "对话框已关闭" }],
      mode: "interactive",
    },
    {
      scenarioId: "confirm",
      title: "包含确认按钮",
      description: "底部操作使用真实按钮；确认会写入演示日志并关闭。",
      initialProps: { open: true, size: "sm", title: "确认操作" },
      Adapter: DialogAdapter,
      contextRequirements: [...dialogContext],
      expectedInteractions: [{ id: "confirm", label: "点击「确认」", kind: "click", observable: "对话框已关闭" }],
      mode: "interactive",
    },
    {
      scenarioId: "cancel",
      title: "包含取消按钮",
      description: "取消按钮关闭对话框，不产生副作用。",
      initialProps: { open: true, size: "sm", title: "取消操作" },
      Adapter: DialogAdapter,
      contextRequirements: [...dialogContext],
      expectedInteractions: [{ id: "cancel", label: "点击「取消」", kind: "click", observable: "对话框已关闭" }],
      mode: "interactive",
    },
    {
      scenarioId: "long-content",
      title: "长内容",
      description: "内容区独立滚动，标题与底部操作固定。",
      initialProps: { open: true, size: "md", title: "长内容对话框", children: longBody },
      Adapter: DialogAdapter,
      contextRequirements: [...dialogContext],
      expectedInteractions: [{ id: "scroll", label: "滚动内容区", kind: "state", observable: "第 9 段" }],
      mode: "interactive",
    },
    {
      scenarioId: "size-lg",
      title: "大尺寸",
      description: "size=lg，验证宽面板布局。",
      initialProps: { open: true, size: "lg", title: "大尺寸对话框" },
      Adapter: DialogAdapter,
      contextRequirements: [...dialogContext],
      expectedInteractions: [{ id: "close", label: "关闭", kind: "click", observable: "对话框已关闭" }],
      mode: "interactive",
    },
    {
      scenarioId: "no-scrim-dismiss",
      title: "遮罩不可关闭",
      description: "dismissOnScrim=false：点击遮罩不关闭，只能走关闭按钮或 Escape。",
      initialProps: { open: true, size: "sm", title: "必须显式关闭", dismissOnScrim: false },
      Adapter: DialogAdapter,
      contextRequirements: [...dialogContext],
      expectedInteractions: [{ id: "close", label: "点击右上角关闭", kind: "click", observable: "对话框已关闭" }],
      mode: "interactive",
    },
  ],
  [PREVIEW_COMPONENT_ID.ConfirmDialog]: [
    {
      scenarioId: "closed",
      title: "默认关闭",
      description: "等待用户触发后才展示确认框。",
      initialProps: { open: false, title: "删除这个组件源？" },
      Adapter: ConfirmDialogAdapter,
      contextRequirements: [...dialogContext],
      expectedInteractions: [{ id: "open", label: "点击「打开确认框」", kind: "click", observable: "确认框已打开" }],
      mode: "interactive",
    },
    {
      scenarioId: "danger",
      title: "危险确认",
      description: "danger=true，默认焦点在取消按钮。",
      initialProps: { open: true, danger: true, title: "删除这个组件源？", confirmLabel: "删除索引" },
      Adapter: ConfirmDialogAdapter,
      contextRequirements: [...dialogContext],
      expectedInteractions: [
        { id: "confirm", label: "点击「删除索引」", kind: "click", observable: "已确认" },
        { id: "cancel", label: "点击「取消」", kind: "click", observable: "已取消确认" },
      ],
      mode: "interactive",
    },
    {
      scenarioId: "normal",
      title: "普通确认",
      description: "非危险操作，主按钮使用 primary。",
      initialProps: { open: true, title: "保存这次修改？", confirmLabel: "保存", cancelLabel: "稍后" },
      Adapter: ConfirmDialogAdapter,
      contextRequirements: [...dialogContext],
      expectedInteractions: [{ id: "confirm", label: "点击「保存」", kind: "click", observable: "已确认" }],
      mode: "interactive",
    },
    {
      scenarioId: "busy",
      title: "处理中",
      description: "busy=true 时两个按钮都禁用，主按钮显示加载图标。",
      initialProps: { open: true, busy: true, title: "正在删除…" },
      Adapter: ConfirmDialogAdapter,
      contextRequirements: [...dialogContext],
      expectedInteractions: [],
      mode: "display",
    },
    {
      scenarioId: "long-detail",
      title: "长说明",
      description: "长 detail 换行展示，不撑破面板。",
      initialProps: {
        open: true,
        title: "移除数据源？",
        detail:
          "只会删除 Task Dock 的索引与配置，不会改动源目录里的任何文件。已扫描的组件、Token 与使用位置索引将一并移除；重新扫描可以恢复。",
      },
      Adapter: ConfirmDialogAdapter,
      contextRequirements: [...dialogContext],
      expectedInteractions: [{ id: "cancel", label: "取消操作", kind: "click", observable: "已取消确认" }],
      mode: "interactive",
    },
  ],
  [PREVIEW_COMPONENT_ID.Popover]: [
    {
      scenarioId: "closed",
      title: "默认关闭",
      description: "触发按钮真实绑定 anchorRef，点击后由 floating-ui 定位。",
      initialProps: { open: false, placement: "bottom-start" },
      Adapter: PopoverAdapter,
      contextRequirements: [...dialogContext],
      expectedInteractions: [
        { id: "open", label: "点击「打开弹层」", kind: "click", observable: "弹层已打开" },
        { id: "outside", label: "点击弹层外部", kind: "click", observable: "弹层已关闭" },
        { id: "escape", label: "按 Escape", kind: "keyboard", observable: "弹层已关闭" },
      ],
      mode: "interactive",
    },
    {
      scenarioId: "open",
      title: "默认打开",
      description: "进入场景即展示真实锚定弹层。",
      initialProps: { open: true, placement: "bottom-start" },
      Adapter: PopoverAdapter,
      contextRequirements: [...dialogContext],
      expectedInteractions: [{ id: "close", label: "点击「关闭弹层」", kind: "click", observable: "弹层已关闭" }],
      mode: "interactive",
    },
    {
      scenarioId: "bottom-end",
      title: "右对齐",
      description: "placement=bottom-end，弹层右缘与按钮对齐。",
      initialProps: { open: true, placement: "bottom-end" },
      Adapter: PopoverAdapter,
      contextRequirements: [...dialogContext],
      expectedInteractions: [{ id: "open", label: "关闭后重新打开", kind: "click", observable: "弹层已打开" }],
      mode: "interactive",
    },
    {
      scenarioId: "narrow-edge",
      title: "窄容器边界",
      description: "在 360px 容器内打开，验证 shift/flip 不越界。",
      initialProps: { open: true, placement: "bottom-start" },
      Adapter: PopoverAdapter,
      contextRequirements: [...dialogContext, "host-state"],
      expectedInteractions: [{ id: "open", label: "关闭再打开并观察边界", kind: "click", observable: "弹层已打开" }],
      mode: "runtime",
    },
    {
      scenarioId: "appearance-island",
      title: "外观 B · 大圆角浮岛",
      description: "20px 大圆角 + 加强投影；点击外部、Escape 与焦点归还行为不变。",
      initialProps: { open: true, placement: "bottom-start", appearance: "island" },
      Adapter: PopoverAdapter,
      contextRequirements: [...dialogContext],
      expectedInteractions: [{ id: "close", label: "点击「关闭弹层」", kind: "click", observable: "弹层已关闭" }],
      mode: "interactive",
    },
    {
      scenarioId: "appearance-glass",
      title: "外观 C · 柔光玻璃",
      description: "16px 圆角 + 半透明玻璃底与内高光描边；定位与关闭行为不变。",
      initialProps: { open: true, placement: "bottom-start", appearance: "glass" },
      Adapter: PopoverAdapter,
      contextRequirements: [...dialogContext],
      expectedInteractions: [{ id: "close", label: "点击「关闭弹层」", kind: "click", observable: "弹层已关闭" }],
      mode: "interactive",
    },
  ],
  [PREVIEW_COMPONENT_ID.PromptDialog]: [
    {
      // 与 Dialog / ConfirmDialog / Popover 一致：默认关闭，卡片缩略图只渲染触发按钮。
      // 若把 open:true 放第一位，卡片预览会铺出整屏固定的 inert 遮罩，点击会穿透到底层卡片。
      scenarioId: "closed",
      title: "默认关闭",
      description: "等待用户触发后才展示输入对话框。",
      initialProps: { open: false, title: "重命名工作区", defaultValue: "任务面板" },
      Adapter: PromptDialogAdapter,
      contextRequirements: [...dialogContext],
      expectedInteractions: [{ id: "open", label: "点击「重命名工作区」", kind: "click", observable: "输入对话框已打开" }],
      mode: "interactive",
    },
    {
      scenarioId: "open",
      title: "命令输入对话框",
      description: "图标磁贴 + 标题 + 说明 + 外层聚焦环输入框；打开即全选默认值。",
      initialProps: { open: true, title: "重命名工作区", defaultValue: "任务面板", maxLength: 24 },
      Adapter: PromptDialogAdapter,
      contextRequirements: [...dialogContext],
      expectedInteractions: [
        { id: "submit", label: "输入新名称后按 Enter", kind: "input", observable: "已重命名：设计工作区" },
        { id: "cancel", label: "按 Escape 或点取消", kind: "keyboard", observable: "已取消" },
      ],
      mode: "interactive",
    },
  ],
};
