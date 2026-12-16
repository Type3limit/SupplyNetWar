// Why: 导出给网页的函数要有固定的符号名，`no_mangle` 属于 unsafe 属性；这里只做缓冲区和会话的转接。
#![allow(unsafe_code)]

use std::cell::RefCell;

use crate::session::{ScoutState, Session};

#[derive(Default)]
struct State {
    inbox: Vec<u8>,
    outbox: Vec<u8>,
    session: Option<Session>,
}

thread_local! {
    static STATE: RefCell<State> = RefCell::new(State::default());
}

fn with<T>(work: impl FnOnce(&mut State) -> T) -> T {
    STATE.with(|state| work(&mut state.borrow_mut()))
}

#[unsafe(no_mangle)]
pub extern "C" fn snw_inbox(length: u32) -> u32 {
    with(|state| {
        state.inbox.clear();
        state.inbox.resize(length as usize, 0);
        state.inbox.as_ptr() as u32
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn snw_outbox_ptr() -> u32 {
    with(|state| state.outbox.as_ptr() as u32)
}

#[unsafe(no_mangle)]
pub extern "C" fn snw_outbox_len() -> u32 {
    with(|state| state.outbox.len() as u32)
}

#[unsafe(no_mangle)]
pub extern "C" fn snw_open() -> u32 {
    with(|state| {
        state.outbox.clear();
        state.session = None;
        let opened = std::str::from_utf8(&state.inbox)
            .map_err(|error| format!("回放不是 UTF-8 文本：{error}"))
            .and_then(Session::open);
        state.inbox = Vec::new();
        match opened {
            Ok(session) => {
                state.outbox.extend_from_slice(session.scene().as_bytes());
                state.session = Some(session);
                0
            }
            Err(message) => {
                state.outbox.extend_from_slice(message.as_bytes());
                1
            }
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn snw_scout(budget_ticks: u32) -> u32 {
    with(|state| match state.session.as_mut().map(|session| session.scout(budget_ticks)) {
        Some(ScoutState::Running) => 0,
        Some(ScoutState::Done) => 1,
        Some(ScoutState::Failed(_)) | None => 2,
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn snw_timeline(samples_from: u32, feed_from: u32, hotspots_from: u32) -> u32 {
    with(|state| {
        state.outbox.clear();
        if let Some(session) = &state.session {
            let text = session.timeline(samples_from as usize, feed_from as usize, hotspots_from as usize);
            state.outbox.extend_from_slice(text.as_bytes());
        }
        state.outbox.len() as u32
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn snw_seek(frame: u32, perspective: u32) -> u32 {
    with(|state| u32::from(state.session.as_mut().is_some_and(|session| session.seek(frame, perspective))))
}

#[unsafe(no_mangle)]
pub extern "C" fn snw_produce(max_frames: u32) -> u32 {
    with(|state| {
        state.outbox.clear();
        let State { outbox, session, .. } = state;
        session.as_mut().map_or(0, |session| session.produce(outbox, max_frames))
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn snw_budget(megabytes: u32) {
    with(|state| {
        if let Some(session) = state.session.as_mut() {
            session.set_budget(megabytes as usize * 1024 * 1024);
        }
    });
}
