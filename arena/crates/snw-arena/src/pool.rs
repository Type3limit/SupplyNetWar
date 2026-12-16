use std::sync::atomic::{AtomicUsize, Ordering};
use std::thread;

// Why: 对局之间互不依赖，按下标分给若干线程，结果按下标排好，线程数不影响输出。
pub fn run_all<T: Send>(jobs: usize, count: usize, play: impl Fn(usize) -> T + Sync) -> Result<Vec<T>, String> {
    let workers = jobs.clamp(1, count.max(1));
    let next = AtomicUsize::new(0);
    let mut finished: Vec<(usize, T)> = thread::scope(|scope| {
        let handles: Vec<_> = (0..workers)
            .map(|_| {
                scope.spawn(|| {
                    let mut done = Vec::new();
                    loop {
                        let index = next.fetch_add(1, Ordering::Relaxed);
                        if index >= count {
                            return done;
                        }
                        done.push((index, play(index)));
                    }
                })
            })
            .collect();
        handles.into_iter().flat_map(|handle| handle.join().unwrap_or_default()).collect()
    });
    if finished.len() != count {
        return Err("有一个跑对局的线程异常退出".into());
    }
    finished.sort_by_key(|(index, _)| *index);
    Ok(finished.into_iter().map(|(_, result)| result).collect())
}

pub fn workers(jobs: usize, count: usize) -> usize {
    jobs.clamp(1, count.max(1))
}
