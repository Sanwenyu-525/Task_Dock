use std::{collections::BTreeSet, ptr};
use windows_sys::Win32::Security::Cryptography::{
    CryptAcquireContextW, CryptGetProvParam, CryptReleaseContext, CRYPT_FIRST, CRYPT_NEXT,
    CRYPT_SILENT, CRYPT_VERIFYCONTEXT, PP_ENUMCONTAINERS, PROV_RSA_FULL,
};

pub fn owned_containers() -> BTreeSet<String> {
    let mut provider = 0;
    // Anonymous enumeration context only; no keyset is created or opened by name.
    assert_ne!(
        unsafe {
            CryptAcquireContextW(
                &mut provider,
                ptr::null(),
                ptr::null(),
                PROV_RSA_FULL,
                CRYPT_VERIFYCONTEXT | CRYPT_SILENT,
            )
        },
        0
    );
    let prefix = format!("taskdock-native-tls-{}-", std::process::id());
    let mut result = BTreeSet::new();
    let mut flags = CRYPT_FIRST;
    loop {
        let mut buffer = [0u8; 1024];
        let mut size = buffer.len() as u32;
        let found = unsafe {
            CryptGetProvParam(
                provider,
                PP_ENUMCONTAINERS,
                buffer.as_mut_ptr(),
                &mut size,
                flags,
            )
        };
        if found == 0 {
            assert_eq!(std::io::Error::last_os_error().raw_os_error(), Some(259));
            break;
        }
        let end = buffer
            .iter()
            .position(|byte| *byte == 0)
            .unwrap_or(size as usize);
        let name = String::from_utf8_lossy(&buffer[..end]).into_owned();
        if name.starts_with(&prefix) {
            result.insert(name);
        }
        flags = CRYPT_NEXT;
    }
    assert_ne!(unsafe { CryptReleaseContext(provider, 0) }, 0);
    result
}
