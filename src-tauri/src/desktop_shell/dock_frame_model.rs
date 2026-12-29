//! Pure request/reconciliation state for the hidden-then-visible primary Dock.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct Ticket {
    pub(super) size: (f64, f64),
    revision: u64,
}

pub(super) struct FrameState {
    default: (f64, f64),
    requested: (f64, f64),
    revision: u64,
    active: bool,
}

impl FrameState {
    pub(super) const fn new(default: (f64, f64)) -> Self {
        Self { default, requested: default, revision: 0, active: false }
    }

    fn advance(&mut self) {
        self.revision = self.revision.checked_add(1).expect("Dock frame revision exhausted");
    }

    // Once per new window lifecycle, BEFORE creating hidden windows; never at show.
    pub(super) fn begin(&mut self) {
        self.advance();
        self.requested = self.default;
        self.active = true;
    }

    pub(super) fn stop(&mut self) {
        self.advance();
        self.active = false;
    }

    pub(super) fn size(&self) -> (f64, f64) { self.requested }

    pub(super) fn current(&self) -> Option<Ticket> {
        self.active.then_some(Ticket { size: self.requested, revision: self.revision })
    }

    pub(super) fn request(&mut self, size: (f64, f64)) -> Option<Ticket> {
        if !self.active {
            return None;
        }
        if self.requested != size {
            self.advance();
            self.requested = size;
        }
        self.current()
    }
}

// Do not hold ShellState or a second mutex across window/runtime calls. If a new
// request, display or neighbour changes during placement, reapply the latest frame.
// A successful return is a joint acknowledgement of both actual placements, not
// merely an acknowledgement that requested dimensions were stored.
pub(super) fn reconcile<T: Copy + PartialEq>(
    mut read: impl FnMut() -> Option<T>,
    mut apply: impl FnMut(T) -> bool,
) -> Option<T> {
    for _ in 0..3 {
        let requested = read()?;
        let applied = apply(requested);
        if read()? == requested {
            return applied.then_some(requested);
        }
    }
    None // Churn; the next real metric report can retry.
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    const DEFAULT: (f64, f64) = (560., 56.);
    const MEASURED: (f64, f64) = (648., 56.);
    const OTHER: (f64, f64) = (700., 56.);

    #[test]
    fn a_hidden_window_report_survives_until_first_show_reconciliation() {
        let mut state = FrameState::new(DEFAULT);
        assert_eq!(state.request(MEASURED), None);
        state.begin();
        let measured = state.request(MEASURED).unwrap();
        let mut actual = None;
        assert_eq!(reconcile(|| state.current(), |ticket| {
            actual = Some(ticket.size);
            true
        }), Some(measured));
        assert_eq!(actual, Some(MEASURED));
    }

    #[test]
    fn reenable_starts_fresh_and_old_equal_dimensions_do_not_acknowledge_new_lifecycle() {
        let mut state = FrameState::new(DEFAULT);
        state.begin();
        let old = state.request(MEASURED).unwrap();
        state.stop();
        assert_eq!(state.current(), None);
        assert_eq!(state.request(OTHER), None);
        state.begin();
        assert_eq!(state.current().unwrap().size, DEFAULT);
        assert_ne!(state.request(MEASURED).unwrap(), old);
    }

    #[test]
    fn repeated_identical_report_retries_failed_placement() {
        let mut state = FrameState::new(DEFAULT);
        state.begin();
        let measured = state.request(MEASURED).unwrap();
        assert_eq!(reconcile(|| state.current(), |_| false), None);
        assert_eq!(state.request(MEASURED), Some(measured));
        let mut attempted = 0;
        assert_eq!(reconcile(|| state.current(), |_| {
            attempted += 1;
            true
        }), Some(measured));
        assert_eq!(attempted, 1);
    }

    #[test]
    fn a_stale_native_completion_reconciles_latest_and_cannot_acknowledge_old_request() {
        let state = RefCell::new(FrameState::new(DEFAULT));
        state.borrow_mut().begin();
        let old = state.borrow_mut().request(MEASURED).unwrap();
        let mut calls = vec![];
        let applied = reconcile(|| state.borrow().current(), |ticket| {
            calls.push(ticket);
            if ticket == old {
                state.borrow_mut().request(OTHER);
            }
            true
        }).unwrap();
        assert_eq!(calls.len(), 2);
        assert_eq!(applied.size, OTHER);
        assert_ne!(applied, old);
    }

    #[test]
    fn unbounded_requests_do_not_spin_or_report_stale_success() {
        let state = RefCell::new(FrameState::new(DEFAULT));
        state.borrow_mut().begin();
        let mut attempts = 0;
        assert_eq!(reconcile(|| state.borrow().current(), |ticket| {
            attempts += 1;
            state.borrow_mut().request((ticket.size.0 + 1., ticket.size.1));
            true
        }), None);
        assert_eq!(attempts, 3);
    }
}
