//! 标签音频状态（v20）：WebView2 音频播放/静音状态的纯逻辑转换与事件去重。
//!
//! 渲染层用 `ICoreWebView2_8::IsDocumentPlayingAudio` / `IsMuted` 读取当前值，
//! 交由 [`update_audio_state`] 与内存中的 [`TabAudioState`] 比较，只把真正变化的字段
//! 放进 [`AudioStatePatch`] 推送给前端，避免命令与 WebView2 事件重复 emit。

/// 单个标签的音频状态。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct TabAudioState {
    /// 文档当前是否在播放音频（静音只影响输出，不等同于停止播放）。
    pub playing: bool,
    /// 用户是否将该标签静音。
    pub muted: bool,
}

impl TabAudioState {
    pub fn new(playing: bool, muted: bool) -> Self {
        Self { playing, muted }
    }
}

/// 一次更新中真正发生变化的字段（`None` 表示该字段未变化，不推送）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct AudioStatePatch {
    pub playing: Option<bool>,
    pub muted: Option<bool>,
}

impl AudioStatePatch {
    pub fn is_empty(self) -> bool {
        self.playing.is_none() && self.muted.is_none()
    }
}

/// 按传入的部分字段更新音频状态，只返回发生变化的字段，供事件去重。
pub fn update_audio_state(
    current: TabAudioState,
    playing: Option<bool>,
    muted: Option<bool>,
) -> (TabAudioState, AudioStatePatch) {
    let next = TabAudioState {
        playing: playing.unwrap_or(current.playing),
        muted: muted.unwrap_or(current.muted),
    };
    let patch = AudioStatePatch {
        playing: (next.playing != current.playing).then_some(next.playing),
        muted: (next.muted != current.muted).then_some(next.muted),
    };
    (next, patch)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_state_is_silent_and_unmuted() {
        let state = TabAudioState::default();
        assert!(!state.playing);
        assert!(!state.muted);
    }

    #[test]
    fn playing_change_returns_only_playing_patch() {
        let current = TabAudioState::default();
        let (next, patch) = update_audio_state(current, Some(true), None);
        assert_eq!(next, TabAudioState::new(true, false));
        assert_eq!(
            patch,
            AudioStatePatch {
                playing: Some(true),
                muted: None,
            }
        );
        assert!(!patch.is_empty());
    }

    #[test]
    fn muted_change_preserves_playing_and_returns_only_muted_patch() {
        let current = TabAudioState::new(true, false);
        let (next, patch) = update_audio_state(current, None, Some(true));
        assert_eq!(next, TabAudioState::new(true, true));
        assert_eq!(
            patch,
            AudioStatePatch {
                playing: None,
                muted: Some(true),
            }
        );
    }

    #[test]
    fn same_values_are_deduplicated() {
        let current = TabAudioState::new(true, true);
        let (next, patch) = update_audio_state(current, Some(true), Some(true));
        assert_eq!(next, current);
        assert!(patch.is_empty());
    }

    #[test]
    fn both_fields_can_change_together_and_none_keeps_current() {
        let current = TabAudioState::new(false, false);
        let (next, patch) = update_audio_state(current, Some(true), Some(true));
        assert_eq!(next, TabAudioState::new(true, true));
        assert_eq!(
            patch,
            AudioStatePatch {
                playing: Some(true),
                muted: Some(true),
            }
        );
        let (same, none_patch) = update_audio_state(next, None, None);
        assert_eq!(same, next);
        assert!(none_patch.is_empty());
    }
}