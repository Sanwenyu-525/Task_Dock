//! 测试专用故障注入。

use std::cell::RefCell;
use std::collections::HashMap;

thread_local! {
    static POINTS: RefCell<HashMap<&'static str, u32>> = RefCell::new(HashMap::new());
}

pub(crate) fn set_once(name: &'static str) {
    POINTS.with(|p| {
        p.borrow_mut().insert(name, 1);
    });
}

pub(crate) fn set_always(name: &'static str) {
    POINTS.with(|p| {
        p.borrow_mut().insert(name, u32::MAX);
    });
}

pub(crate) fn enabled(name: &'static str) -> bool {
    POINTS.with(|p| p.borrow().get(name).copied().unwrap_or(0) > 0)
}

pub(crate) fn take(name: &'static str) -> bool {
    POINTS.with(|p| {
        let mut map = p.borrow_mut();
        match map.get_mut(name) {
            Some(n) if *n > 0 => {
                *n = u32::MAX.min(*n - 1);
                true
            }
            _ => false,
        }
    })
}

pub(crate) fn clear() {
    POINTS.with(|p| p.borrow_mut().clear());
}
