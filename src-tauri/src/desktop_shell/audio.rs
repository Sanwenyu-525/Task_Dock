//! 快速设置「声音输出」子页：枚举 Core Audio 活动播放端点、读取默认输出设备，
//! 并在用户点击时切换系统默认播放设备。
//!
//! 设备名称来自 `PKEY_Device_FriendlyName`；不可用时回退为「输出设备 N」，不伪造设备。
//! 默认输出切换使用 Windows 仍在使用的 `IPolicyConfig::SetDefaultEndpoint`，
//! 依次设置 eConsole / eMultimedia / eCommunications 三个角色。

use serde::Serialize;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct AudioOutputDevice {
    pub id: String,
    pub name: String,
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq, Default)]
pub struct AudioState {
    pub available: bool,
    pub default_id: Option<String>,
    pub outputs: Vec<AudioOutputDevice>,
    /// 不可用或读取失败时的中文原因（可用时为空）。
    pub message: Option<String>,
}

/// 纯函数：按枚举顺序合成输出设备列表，标记唯一默认设备，无名设备回退为「输出设备 N」。
pub fn assemble_outputs(
    entries: Vec<(String, Option<String>)>,
    default_id: Option<&str>,
) -> Vec<AudioOutputDevice> {
    let mut seen: Vec<String> = Vec::new();
    let mut outputs: Vec<AudioOutputDevice> = Vec::new();
    for (index, (id, name)) in entries.into_iter().enumerate() {
        let id = id.trim().to_string();
        if id.is_empty() || seen.contains(&id) {
            continue;
        }
        seen.push(id.clone());
        let name = name
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| format!("输出设备 {}", index + 1));
        let is_default = default_id.is_some_and(|current| current.eq_ignore_ascii_case(&id));
        outputs.push(AudioOutputDevice { id, name, is_default });
    }
    outputs
}

/// 读取系统当前活动播放设备与默认输出；失败时返回 `available=false` 与原因。
pub fn state() -> AudioState {
    #[cfg(windows)]
    {
        match imp::enumerate() {
            Ok((default_id, entries)) => {
                let outputs = assemble_outputs(entries, default_id.as_deref());
                let resolved_default = outputs
                    .iter()
                    .find(|output| output.is_default)
                    .map(|output| output.id.clone());
                let available = !outputs.is_empty();
                AudioState {
                    available,
                    default_id: resolved_default,
                    outputs,
                    message: (!available).then(|| "未发现可用的声音输出设备".to_string()),
                }
            }
            Err(message) => AudioState {
                available: false,
                message: Some(message),
                ..AudioState::default()
            },
        }
    }
    #[cfg(not(windows))]
    {
        AudioState {
            available: false,
            message: Some("声音输出设备仅支持 Windows".into()),
            ..AudioState::default()
        }
    }
}

/// 切换系统默认播放设备；`id` 必须来自当前枚举结果。
pub fn set_default_output(id: &str) -> Result<AudioState, String> {
    let target = id.trim();
    if target.is_empty() {
        return Err("无效的声音输出设备标识".into());
    }
    #[cfg(windows)]
    {
        imp::set_default(target)?;
        Ok(state())
    }
    #[cfg(not(windows))]
    {
        let _ = target;
        Err("声音输出设备仅支持 Windows".into())
    }
}

// System master volume is the eRender/eConsole endpoint's normalized volume,
// not a legacy waveform stream or an individual app session. Keep mute as a
// separate unchanged OS setting; this command only adjusts the scalar.
#[cfg(any(windows, test))]
trait MasterEndpointAccess {
    type Endpoint;
    fn open_default(&self) -> Result<(String, Self::Endpoint), String>;
    fn default_id(&self) -> Result<String, String>;
    fn read_scalar(&self, endpoint: &Self::Endpoint) -> Result<f32, String>;
    fn write_scalar(&self, endpoint: &Self::Endpoint, level: f32) -> Result<(), String>;
}

#[cfg(any(windows, test))]
fn master_percent(level: f32) -> Result<u8, String> {
    if !level.is_finite() || !(0.0..=1.0).contains(&level) {
        return Err("系统返回了无效的主音量数据".into());
    }
    Ok((level * 100.0).round() as u8)
}

#[cfg(any(windows, test))]
fn verify_master_endpoint(access: &impl MasterEndpointAccess, id: &str) -> Result<(), String> {
    if id.is_empty() || access.default_id()? != id {
        return Err("默认声音输出设备已改变，请刷新后重试".into());
    }
    Ok(())
}

#[cfg(any(windows, test))]
fn read_system_master(access: &impl MasterEndpointAccess) -> Result<u8, String> {
    let (id, endpoint) = access.open_default()?;
    let value = master_percent(access.read_scalar(&endpoint)?)?;
    verify_master_endpoint(access, &id)?;
    Ok(value)
}

#[cfg(any(windows, test))]
fn write_system_master(access: &impl MasterEndpointAccess, percent: u8) -> Result<(), String> {
    let requested = percent.min(100);
    let (id, endpoint) = access.open_default()?;
    let before = master_percent(access.read_scalar(&endpoint)?)?;
    verify_master_endpoint(access, &id)?;
    if before == requested {
        return Ok(());
    }
    // Use the SAME captured IAudioEndpointVolume interface throughout. A default
    // switch can race the call externally; never retarget a write to a new device.
    access.write_scalar(&endpoint, f32::from(requested) / 100.0)?;
    let after = access.read_scalar(&endpoint).and_then(master_percent)
        .map_err(|error| format!("主音量调整已提交，但无法确认实际值：{error}"))?;
    verify_master_endpoint(access, &id)
        .map_err(|error| format!("原声音设备的音量调整已提交，但当前输出状态无法确认：{error}"))?;
    if after != requested {
        return Err(format!("系统报告的实际主音量为 {after}%，与请求的 {requested}% 不一致"));
    }
    Ok(())
}

#[cfg(windows)]
pub(super) fn master_volume() -> Option<u8> {
    imp::master_volume()
}

#[cfg(windows)]
pub(super) fn set_master_volume(percent: u8) -> Result<(), String> {
    imp::set_master_volume(percent)
}

#[cfg(windows)]
mod imp {
    use std::ffi::c_void;

    use windows::core::IUnknown;
    use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
    use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
    use windows::Win32::Media::Audio::{
        eConsole, eRender, IMMDevice, IMMDeviceEnumerator, MMDeviceEnumerator, DEVICE_STATE_ACTIVE,
    };
    use windows::Win32::System::Com::StructuredStorage::{
        PropVariantClear, PropVariantToStringAlloc,
    };
    use windows::Win32::System::Com::{CoCreateInstance, CoTaskMemFree, CLSCTX_ALL, STGM_READ};

    /// `IPolicyConfig::SetDefaultEndpoint` 在 vtable 中位于 IUnknown(0..2) 之后的第 10 个方法。
    const SET_DEFAULT_ENDPOINT_SLOT: usize = 13;
    const RELEASE_SLOT: usize = 2;

    type SetDefaultEndpointFn = unsafe extern "system" fn(*mut c_void, *const u16, i32) -> i32;
    type ReleaseFn = unsafe extern "system" fn(*mut c_void) -> u32;

    fn enumerator() -> Result<IMMDeviceEnumerator, String> {
        super::super::winrt::ensure_com();
        unsafe {
            CoCreateInstance(
                &MMDeviceEnumerator,
                None::<&IUnknown>,
                CLSCTX_ALL,
            )
            .map_err(|error| format!("无法访问系统音频设备：{error}"))
        }
    }

    fn device_id_exact(device: &IMMDevice) -> Option<String> {
        let raw = unsafe { device.GetId().ok()? };
        let text = unsafe { raw.to_string().ok() };
        unsafe {
            CoTaskMemFree(Some(raw.0 as *const c_void));
        }
        text.filter(|value| !value.is_empty())
    }

    fn device_id(device: &IMMDevice) -> Option<String> {
        // Preserve the existing output-list presentation; master-volume identity
        // comparisons keep the raw opaque endpoint ID from device_id_exact().
        device_id_exact(device)
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
    }

    fn device_name(device: &IMMDevice) -> Option<String> {
        let store = unsafe { device.OpenPropertyStore(STGM_READ).ok()? };
        let mut prop = unsafe {
            store
                .GetValue(&PKEY_Device_FriendlyName as *const _)
                .ok()?
        };
        let text = unsafe { PropVariantToStringAlloc(&prop) }
            .ok()
            .and_then(|raw| {
                let text = unsafe { raw.to_string().ok() };
                unsafe {
                    CoTaskMemFree(Some(raw.0 as *const c_void));
                }
                text
            });
        unsafe {
            let _ = PropVariantClear(&mut prop);
        }
        text.map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
    }

    // Serialize Task Dock's own master read / compare / write / readback. This
    // lock does not make external Windows default-device changes atomic.
    static MASTER_VOLUME_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    struct NativeMasterEndpoint {
        devices: IMMDeviceEnumerator,
    }

    impl NativeMasterEndpoint {
        fn new() -> Result<Self, String> {
            Ok(Self { devices: enumerator()? })
        }

        fn default_device(&self) -> Result<IMMDevice, String> {
            unsafe { self.devices.GetDefaultAudioEndpoint(eRender, eConsole) }
                .map_err(|error| format!("当前没有可用的默认声音输出设备：{error}"))
        }
    }

    impl super::MasterEndpointAccess for NativeMasterEndpoint {
        type Endpoint = IAudioEndpointVolume;

        fn open_default(&self) -> Result<(String, Self::Endpoint), String> {
            let device = self.default_device()?;
            let id = device_id_exact(&device).ok_or_else(|| "无法确定默认声音输出设备标识".to_string())?;
            let volume = unsafe { device.Activate(CLSCTX_ALL, None) }
                .map_err(|error| format!("无法访问系统主音量控制：{error}"))?;
            Ok((id, volume))
        }

        fn default_id(&self) -> Result<String, String> {
            device_id_exact(&self.default_device()?)
                .ok_or_else(|| "无法确认默认声音输出设备标识".to_string())
        }

        fn read_scalar(&self, endpoint: &Self::Endpoint) -> Result<f32, String> {
            unsafe { endpoint.GetMasterVolumeLevelScalar() }
                .map_err(|error| format!("读取系统主音量失败：{error}"))
        }

        fn write_scalar(&self, endpoint: &Self::Endpoint, level: f32) -> Result<(), String> {
            unsafe { endpoint.SetMasterVolumeLevelScalar(level, std::ptr::null()) }
                .map_err(|error| format!("设置系统主音量失败：{error}"))
        }
    }

    pub(super) fn master_volume() -> Option<u8> {
        let _guard = MASTER_VOLUME_LOCK.lock().ok()?;
        let access = NativeMasterEndpoint::new().ok()?;
        super::read_system_master(&access).ok()
    }

    pub(super) fn set_master_volume(percent: u8) -> Result<(), String> {
        let _guard = MASTER_VOLUME_LOCK.lock().map_err(|_| "主音量控制状态不可用".to_string())?;
        let access = NativeMasterEndpoint::new()?;
        super::write_system_master(&access, percent)
    }

    /// 返回（默认设备 ID，按系统枚举顺序的（ID，名称）列表）。
    pub fn enumerate() -> Result<(Option<String>, Vec<(String, Option<String>)>), String> {
        let enumerator = enumerator()?;
        let default_id = unsafe {
            enumerator
                .GetDefaultAudioEndpoint(eRender, eConsole)
                .ok()
                .and_then(|device| device_id(&device))
        };
        let collection = unsafe {
            enumerator
                .EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)
                .map_err(|error| format!("无法读取系统声音输出设备：{error}"))?
        };
        let count = unsafe {
            collection
                .GetCount()
                .map_err(|error| format!("无法读取系统声音输出设备：{error}"))?
        };
        let mut entries = Vec::with_capacity(count as usize);
        for index in 0..count {
            let Ok(device) = (unsafe { collection.Item(index) }) else {
                continue;
            };
            let Some(id) = device_id(&device) else {
                continue;
            };
            entries.push((id, device_name(&device)));
        }
        Ok((default_id, entries))
    }

    fn apply_policy_default(id: &str) -> Result<(), String> {
        // 使用 raw COM 创建 IPolicyConfig：CoCreateInstance 必须传入 IPolicyConfig 的 IID，
        // 不能只取 IUnknown 虚表（那会缺少 SetDefaultEndpoint 槽位）。
        let clsid = windows_sys::core::GUID::from_u128(0x870af99c_171d_4f9e_af0d_e63df40c2bc9);
        let iid = windows_sys::core::GUID::from_u128(0xf8679f50_850a_41cf_9c72_430f290290c8);
        let mut policy: *mut c_void = std::ptr::null_mut();
        let hr = unsafe {
            windows_sys::Win32::System::Com::CoCreateInstance(
                &clsid,
                std::ptr::null_mut(),
                windows_sys::Win32::System::Com::CLSCTX_ALL,
                &iid,
                &mut policy,
            )
        };
        if hr < 0 || policy.is_null() {
            return Err(format!(
                "系统不支持切换默认声音输出（HRESULT 0x{:08X}）",
                hr as u32
            ));
        }

        let wide: Vec<u16> = id.encode_utf16().chain(std::iter::once(0)).collect();
        let mut last_error: i32 = 0;
        let mut succeeded = false;
        unsafe {
            let table = *(policy as *const *const usize);
            if !table.is_null() {
                let set_default: SetDefaultEndpointFn =
                    std::mem::transmute(*table.add(SET_DEFAULT_ENDPOINT_SLOT));
                for role in [0, 1, 2] {
                    let role_hr = set_default(policy, wide.as_ptr(), role);
                    last_error = role_hr;
                    if role_hr >= 0 {
                        succeeded = true;
                    }
                }
                let release: ReleaseFn = std::mem::transmute(*table.add(RELEASE_SLOT));
                release(policy);
            }
        }
        if succeeded {
            Ok(())
        } else {
            Err(format!(
                "切换默认声音输出失败（HRESULT 0x{:08X}）",
                last_error as u32
            ))
        }
    }

    pub fn set_default(id: &str) -> Result<(), String> {
        let before = super::state();
        if !before.available {
            return Err(before
                .message
                .unwrap_or_else(|| "当前没有可用的声音输出设备".into()));
        }
        if !before.outputs.iter().any(|output| output.id == id) {
            return Err("该声音输出设备当前不可用，请刷新后重试".into());
        }
        if before.default_id.as_deref() == Some(id) {
            return Ok(());
        }
        apply_policy_default(id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn assembles_outputs_marks_default_and_falls_back_names() {
        let outputs = assemble_outputs(
            vec![
                (" {0.0.0.00000000}.{aaa} ".into(), Some("扬声器 (Realtek)".into())),
                ("{0.0.0.00000000}.{bbb}".into(), Some("   ".into())),
                ("{0.0.0.00000000}.{aaa}".into(), Some("重复设备".into())),
                ("{0.0.0.00000000}.{ccc}".into(), None),
                ("   ".into(), Some("空标识".into())),
            ],
            Some("{0.0.0.00000000}.{AAA}"),
        );
        assert_eq!(outputs.len(), 3);
        assert_eq!(outputs[0].id, "{0.0.0.00000000}.{aaa}");
        assert_eq!(outputs[0].name, "扬声器 (Realtek)");
        assert!(outputs[0].is_default);
        assert_eq!(outputs[1].id, "{0.0.0.00000000}.{bbb}");
        assert_eq!(outputs[1].name, "输出设备 2");
        assert!(!outputs[1].is_default);
        assert_eq!(outputs[2].name, "输出设备 4");
        assert!(!outputs[2].is_default);
    }

    #[test]
    fn matches_default_output_case_insensitively_and_keeps_none() {
        let outputs = assemble_outputs(
            vec![
                ("{0.0.0.00000000}.{aaa}".into(), Some("扬声器".into())),
                ("{0.0.0.00000000}.{bbb}".into(), Some("耳机".into())),
            ],
            Some("{0.0.0.00000000}.{CCC}"),
        );
        assert!(outputs.iter().all(|output| !output.is_default));
        let empty = assemble_outputs(vec![], None);
        assert!(empty.is_empty());
    }

    // These regressions exercise only the real routing/readback policy with a
    // scripted fake endpoint. No COM object or physical sound device is opened.
    struct ScriptedMaster {
        ids: std::cell::RefCell<std::collections::VecDeque<Result<String, String>>>,
        levels: std::cell::RefCell<std::collections::VecDeque<Result<f32, String>>>,
        writes: std::cell::RefCell<Vec<(String, f32)>>,
    }

    impl ScriptedMaster {
        fn new(ids: &[&str], levels: &[f32]) -> Self {
            Self {
                ids: std::cell::RefCell::new(ids.iter().map(|id| Ok(id.to_string())).collect()),
                levels: std::cell::RefCell::new(levels.iter().copied().map(Ok).collect()),
                writes: Default::default(),
            }
        }
    }

    impl MasterEndpointAccess for ScriptedMaster {
        type Endpoint = String;
        fn open_default(&self) -> Result<(String, String), String> {
            let id = self.default_id()?;
            Ok((id.clone(), id))
        }
        fn default_id(&self) -> Result<String, String> {
            self.ids.borrow_mut().pop_front().expect("scripted default ID")
        }
        fn read_scalar(&self, endpoint: &String) -> Result<f32, String> {
            assert_eq!(endpoint, "A", "must read the captured endpoint");
            self.levels.borrow_mut().pop_front().expect("scripted scalar")
        }
        fn write_scalar(&self, endpoint: &String, level: f32) -> Result<(), String> {
            self.writes.borrow_mut().push((endpoint.clone(), level));
            Ok(())
        }
    }

    #[test]
    fn endpoint_master_scalar_distinguishes_valid_zero_from_invalid() {
        assert_eq!(master_percent(0.0), Ok(0));
        assert_eq!(master_percent(0.625), Ok(63));
        assert_eq!(master_percent(1.0), Ok(100));
        for invalid in [f32::NAN, f32::INFINITY, -0.1, 1.1] {
            assert!(master_percent(invalid).is_err());
        }
    }

    #[test]
    fn endpoint_master_read_discards_changed_default() {
        assert_eq!(read_system_master(&ScriptedMaster::new(&["A", "A"], &[0.0])), Ok(0));
        assert!(read_system_master(&ScriptedMaster::new(&["A", "B"], &[0.45])).is_err());
    }

    #[test]
    fn endpoint_master_write_noop_or_pre_switch_does_not_write() {
        let unchanged = ScriptedMaster::new(&["A", "A"], &[0.5]);
        assert!(write_system_master(&unchanged, 50).is_ok());
        assert!(unchanged.writes.borrow().is_empty());
        let switched = ScriptedMaster::new(&["A", "B"], &[0.5]);
        assert!(write_system_master(&switched, 60).is_err());
        assert!(switched.writes.borrow().is_empty());
    }

    #[test]
    fn endpoint_master_write_confirms_same_endpoint_actual_value_without_retry() {
        let ok = ScriptedMaster::new(&["A", "A", "A"], &[0.3, 0.8]);
        assert!(write_system_master(&ok, 80).is_ok());
        assert_eq!(&*ok.writes.borrow(), &[("A".to_string(), 0.8)]);
        let mismatched = ScriptedMaster::new(&["A", "A", "A"], &[0.3, 0.75]);
        assert!(write_system_master(&mismatched, 80).is_err());
        assert_eq!(&*mismatched.writes.borrow(), &[("A".to_string(), 0.8)]);
        let switched = ScriptedMaster::new(&["A", "A", "B"], &[0.3, 0.8]);
        assert!(write_system_master(&switched, 80).is_err());
        assert_eq!(&*switched.writes.borrow(), &[("A".to_string(), 0.8)]);
    }
}