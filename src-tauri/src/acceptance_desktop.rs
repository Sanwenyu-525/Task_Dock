//! Keep native acceptance windows off the user's input desktop, including direct fixture launches.

#[cfg(windows)]
pub(crate) fn check_gui_launch() -> Result<(), String> {
    use std::{env, path::Path};
    use windows_sys::Win32::System::{
        StationsAndDesktops::{
            CloseDesktop, GetThreadDesktop, GetUserObjectInformationW, OpenInputDesktop,
            DESKTOP_READOBJECTS, HDESK, UOI_NAME,
        },
        Threading::GetCurrentThreadId,
    };

    let expected = env::var_os("TASK_DOCK_ACCEPTANCE_DESKTOP");
    if expected.is_none()
        && !env::var_os("TASK_DOCK_DATA_DIR").is_some_and(|dir| is_acceptance_dir(Path::new(&dir)))
    {
        return Ok(());
    }

    fn name(handle: HDESK) -> Result<String, String> {
        let mut buf = [0u16; 256];
        let mut needed = 0;
        // The borrowed thread desktop and the owned input desktop stay valid during this call.
        if handle.is_null()
            || unsafe {
                GetUserObjectInformationW(
                    handle,
                    UOI_NAME,
                    buf.as_mut_ptr().cast(),
                    std::mem::size_of_val(&buf) as u32,
                    &mut needed,
                )
            } == 0
        {
            return Err(format!(
                "ENVIRONMENT BLOCKED: 无法确认验收桌面: {}",
                std::io::Error::last_os_error()
            ));
        }
        let len = buf.iter().position(|c| *c == 0).unwrap_or(buf.len());
        Ok(String::from_utf16_lossy(&buf[..len]))
    }
    let current = name(unsafe { GetThreadDesktop(GetCurrentThreadId()) })?;
    let input = unsafe { OpenInputDesktop(0, 0, DESKTOP_READOBJECTS) };
    let active = name(input);
    if !input.is_null() {
        unsafe { CloseDesktop(input) };
    }
    if current.eq_ignore_ascii_case("Default")
        || current.eq_ignore_ascii_case(&active?)
        || expected.is_some_and(|d| !current.eq_ignore_ascii_case(&d.to_string_lossy()))
    {
        return Err(
            "ENVIRONMENT BLOCKED: 请通过 scripts/acceptance/isolated_desktop.py 在独立桌面启动验收"
                .into(),
        );
    }
    Ok(())
}

#[cfg(windows)]
fn is_acceptance_dir(path: &std::path::Path) -> bool {
    path.ancestors().any(|p| {
        p.file_name()
            .is_some_and(|n| n.eq_ignore_ascii_case("acceptance"))
            && p.parent()
                .and_then(|p| p.file_name())
                .is_some_and(|n| n.eq_ignore_ascii_case("tmp"))
    })
}

#[cfg(not(windows))]
pub(crate) fn check_gui_launch() -> Result<(), String> {
    Ok(())
}

#[cfg(all(test, windows))]
mod tests {
    use super::is_acceptance_dir;
    use std::path::Path;

    #[test]
    fn reserves_only_the_acceptance_subtree() {
        assert!(is_acceptance_dir(Path::new(
            r"D:\repo\TMP\Acceptance\run1\data"
        )));
        assert!(is_acceptance_dir(Path::new(r"tmp\acceptance")));
        assert!(!is_acceptance_dir(Path::new(r"D:\repo\tmp\debug\my-test")));
        assert!(!is_acceptance_dir(Path::new(r"D:\acceptance\data")));
    }
}
