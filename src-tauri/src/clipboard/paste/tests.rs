//! 剪贴板粘贴队列测试：写入顺序、抢占检测、恢复、重试与工作线程。

pub(crate) use super::*;
pub(crate) use crate::clipboard::KIND_TEXT;
pub(crate) use std::cell::{Cell, RefCell};

struct FakeIo {
    seq: Cell<u32>,
    snap_seq: u32,
    current: RefCell<Option<ClipboardPayload>>,
    target_alive: Cell<bool>,
    foreground: Cell<bool>,
    pid_override: Cell<Option<u32>>,
    focus_calls: Cell<u32>,
    drop_foreground_after_writes: Cell<usize>,
    focus_error: RefCell<Option<String>>,
    send_fails: Cell<bool>,
    force_sequence_changed: Cell<bool>,
    external_after_writes: Cell<usize>,
    takeover_before_send_after_writes: Cell<usize>,
    settle_after_writes: Cell<usize>,
    unavailable_reads: Cell<u32>,
    guard_unverifiable: Cell<bool>,
    snapshot_state: Cell<SnapshotState>,
    snapshot_payload: RefCell<Option<ClipboardPayload>>,
    restore_result: RefCell<RestoreOutcome>,
    applied: Cell<usize>,
    writes: RefCell<Vec<String>>,
    payloads: RefCell<Vec<ClipboardPayload>>,
    guards: RefCell<Vec<String>>,
    restores: RefCell<Vec<String>>,
    sleeps: RefCell<Vec<u64>>,
    timeline: RefCell<Vec<String>>,
}

fn baseline_payload() -> ClipboardPayload {
    ClipboardPayload::Text {
        text: "原剪贴板".into(),
        html: None,
    }
}

fn user_payload() -> ClipboardPayload {
    ClipboardPayload::Text {
        text: "用户新内容".into(),
        html: None,
    }
}

impl FakeIo {
    fn new(seq: u32) -> Self {
        Self {
            seq: Cell::new(seq),
            snap_seq: seq,
            current: RefCell::new(Some(baseline_payload())),
            target_alive: Cell::new(true),
            foreground: Cell::new(true),
            pid_override: Cell::new(None),
            focus_calls: Cell::new(0),
            drop_foreground_after_writes: Cell::new(0),
            focus_error: RefCell::new(None),
            send_fails: Cell::new(false),
            force_sequence_changed: Cell::new(false),
            external_after_writes: Cell::new(0),
            takeover_before_send_after_writes: Cell::new(0),
            settle_after_writes: Cell::new(0),
            unavailable_reads: Cell::new(0),
            guard_unverifiable: Cell::new(false),
            snapshot_state: Cell::new(SnapshotState::Captured),
            snapshot_payload: RefCell::new(Some(baseline_payload())),
            restore_result: RefCell::new(RestoreOutcome::Restored),
            applied: Cell::new(0),
            writes: RefCell::new(Vec::new()),
            payloads: RefCell::new(Vec::new()),
            guards: RefCell::new(Vec::new()),
            restores: RefCell::new(Vec::new()),
            sleeps: RefCell::new(Vec::new()),
            timeline: RefCell::new(Vec::new()),
        }
    }
}

fn payload_text(p: &ClipboardPayload) -> String {
    match p {
        ClipboardPayload::Text { text, .. } => text.clone(),
        _ => "other".into(),
    }
}

impl PasteIo for FakeIo {
    fn sequence(&self) -> u32 {
        self.seq.get()
    }

    fn clipboard_match(&self, expected: &ClipboardPayload) -> ClipboardMatch {
        if self.unavailable_reads.get() > 0 {
            self.unavailable_reads.set(self.unavailable_reads.get() - 1);
            return ClipboardMatch::Unavailable;
        }
        if self.current.borrow().as_ref() == Some(expected) {
            ClipboardMatch::Same
        } else {
            ClipboardMatch::Different
        }
    }

    fn snapshot(&self) -> Snapshot {
        Snapshot {
            sequence: self.snap_seq,
            payload: self.snapshot_payload.borrow().clone(),
            state: self.snapshot_state.get(),
        }
    }

    fn target_pid(&self, _hwnd: isize) -> Option<u32> {
        if let Some(pid) = self.pid_override.get() {
            return Some(pid);
        }
        if self.target_alive.get() {
            Some(4242)
        } else {
            None
        }
    }

    fn is_foreground(&self, _hwnd: isize) -> bool {
        self.foreground.get()
    }

    fn focus(&self, _hwnd: isize, _pid: u32, _cancel: &AtomicBool) -> AppResult<()> {
        self.focus_calls.set(self.focus_calls.get() + 1);
        match self.focus_error.borrow().as_deref() {
            Some(e) => Err(AppError::Validation(e.into())),
            None => Ok(()),
        }
    }

    fn write_guarded(
        &self,
        payload: &ClipboardPayload,
        guard: WriteGuard<'_>,
    ) -> AppResult<WriteOutcome> {
        let text = payload_text(payload);
        self.guards.borrow_mut().push(match &guard {
            WriteGuard::Content(p) => format!("content:{}", payload_text(p)),
            WriteGuard::Sequence(seq) => format!("seq:{seq}"),
            WriteGuard::Unconditional => "unconditional".into(),
        });
        self.writes.borrow_mut().push(text.clone());
        self.payloads.borrow_mut().push(payload.clone());
        self.timeline.borrow_mut().push(format!("write:{text}"));
        if self.guard_unverifiable.get() {
            return Ok(WriteOutcome::Unverifiable);
        }
        if self.force_sequence_changed.get() {
            self.seq.set(self.seq.get() + 1);
            *self.current.borrow_mut() = Some(user_payload());
            return Ok(WriteOutcome::SequenceChanged);
        }
        let allowed = match &guard {
            WriteGuard::Unconditional => true,
            WriteGuard::Sequence(expected) => *expected == self.seq.get(),
            WriteGuard::Content(expected) => self.current.borrow().as_ref() == Some(*expected),
        };
        if !allowed {
            return Ok(WriteOutcome::SequenceChanged);
        }
        self.seq.set(self.seq.get() + 1);
        *self.current.borrow_mut() = Some(payload.clone());
        self.applied.set(self.applied.get() + 1);
        if self.drop_foreground_after_writes.get() == self.applied.get() {
            // 模拟写入完成后、按键发出前用户切到了别的应用
            self.foreground.set(false);
        }
        // 返回 CloseClipboard 后立刻读到的序列号；后续增长模拟延迟渲染
        let final_seq = self.seq.get();
        if self.takeover_before_send_after_writes.get() == self.applied.get() {
            self.seq.set(final_seq + 1);
            *self.current.borrow_mut() = Some(user_payload());
        } else if self.settle_after_writes.get() > 0
            && self.settle_after_writes.get() >= self.applied.get()
        {
            // 模拟 Windows 在 CloseClipboard 之后继续递增序列号，内容仍是自己的
            self.seq.set(final_seq + 3);
        }
        Ok(WriteOutcome::Written {
            seq: final_seq,
            effective: payload.clone(),
            degraded: Vec::new(),
        })
    }

    fn send_paste(&self, _hwnd: isize, _pid: u32) -> AppResult<()> {
        self.timeline.borrow_mut().push("send".into());
        if !self.foreground.get() {
            return Err(AppError::Validation("目标已失去前台".into()));
        }
        if self.send_fails.get() {
            return Err(AppError::Validation("按键被拦截".into()));
        }
        if self.external_after_writes.get() == self.applied.get() {
            // 模拟用户在按键已发出后复制了新内容
            self.seq.set(self.seq.get() + 1);
            *self.current.borrow_mut() = Some(user_payload());
        }
        Ok(())
    }

    fn restore_if_own_content(
        &self,
        _snapshot: &Snapshot,
        last_written: &ClipboardPayload,
    ) -> AppResult<RestoreOutcome> {
        self.timeline.borrow_mut().push("restore".into());
        if self.current.borrow().as_ref() != Some(last_written) {
            return Ok(RestoreOutcome::KeepUserCopy);
        }
        let r = *self.restore_result.borrow();
        if r == RestoreOutcome::Restored {
            // 恢复后剪贴板回到初始快照内容
            *self.current.borrow_mut() = Some(baseline_payload());
            self.seq.set(self.seq.get() + 1);
            self.restores.borrow_mut().push(payload_text(last_written));
            self.timeline.borrow_mut().push("restored".into());
        }
        Ok(r)
    }

    fn note_self_write(&self, _sequence: u32) {}

    fn sleep_ms(&self, ms: u64) {
        self.sleeps.borrow_mut().push(ms);
        self.timeline.borrow_mut().push(format!("sleep:{ms}"));
    }
}

fn plan(ids: &[&str], timing: PasteTiming) -> PastePlan {
    PastePlan {
        target: TargetWindow {
            hwnd: 42,
            pid: 4242,
            title: "测试窗口".into(),
            exe_path: "test.exe".into(),
        },
        item_ids: ids.iter().map(|s| s.to_string()).collect(),
        total: ids.len() as i64,
        sent_start: 0,
        timing,
    }
}

fn timing() -> PasteTiming {
    PasteTiming {
        text_ms: 350,
        html_ms: 600,
        image_ms: 1200,
        files_ms: 900,
    }
}

fn loader(kinds: &[(&'static str, &'static str)]) -> impl FnMut(&str) -> AppResult<LoadedPayload> {
    let map: std::collections::HashMap<String, (String, String)> = kinds
        .iter()
        .map(|(id, kind)| (id.to_string(), (id.to_string(), kind.to_string())))
        .collect();
    move |id: &str| {
        let (text, kind) = map
            .get(id)
            .cloned()
            .ok_or_else(|| AppError::NotFound("missing".into()))?;
        Ok(LoadedPayload {
            kind,
            payload: ClipboardPayload::Text { text, html: None },
        })
    }
}

fn noop_progress(_: &PasteProgress) {}

fn solid_capture(color: [u8; 4], w: u32, h: u32) -> crate::clipboard::CapturedContent {
    use crate::clipboard::{CapturedContent, CapturedImage};
    let rgba: Vec<u8> = color
        .iter()
        .copied()
        .cycle()
        .take((w * h * 4) as usize)
        .collect();
    CapturedContent {
        kind: crate::clipboard::KIND_IMAGE.into(),
        text: String::new(),
        html: String::new(),
        preview: String::new(),
        file_paths: vec![],
        image: Some(CapturedImage {
            png: crate::clipboard::image::encode_png(&rgba, w, h).unwrap(),
            width: w,
            height: h,
            rgba,
        }),
        source_app: "snippingtool.exe".into(),
        source_title: "截图工具".into(),
        source_kind: "owner".into(),
        byte_size: 0,
    }
}

mod part_01;
mod part_02;
mod part_03;
