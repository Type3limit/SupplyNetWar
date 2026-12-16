use std::process::Child;

#[cfg(windows)]
mod platform {
    #![allow(unsafe_code)]

    use std::ffi::c_void;
    use std::os::windows::io::AsRawHandle;
    use std::process::Child;

    #[repr(C)]
    #[derive(Default)]
    struct FileTime {
        low: u32,
        high: u32,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetProcessTimes(
            process: *mut c_void,
            creation: *mut FileTime,
            exit: *mut FileTime,
            kernel: *mut FileTime,
            user: *mut FileTime,
        ) -> i32;
    }

    pub fn cpu_micros(child: &Child) -> Option<u64> {
        let (mut creation, mut exit, mut kernel, mut user) =
            (FileTime::default(), FileTime::default(), FileTime::default(), FileTime::default());
        // SAFETY: the handle belongs to a live Child owned by the caller, and every out-pointer refers to a local.
        let ok = unsafe { GetProcessTimes(child.as_raw_handle(), &mut creation, &mut exit, &mut kernel, &mut user) };
        if ok == 0 {
            return None;
        }
        let hundreds = |time: &FileTime| (u64::from(time.high) << 32) | u64::from(time.low);
        Some((hundreds(&kernel) + hundreds(&user)) / 10)
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use std::process::Child;

    // Why: CLK_TCK is 100 on every mainstream Linux build; reading it needs sysconf through unsafe FFI.
    const CLOCK_TICKS_PER_SECOND: u64 = 100;

    pub fn cpu_micros(child: &Child) -> Option<u64> {
        let stat = std::fs::read_to_string(format!("/proc/{}/stat", child.id())).ok()?;
        let fields: Vec<&str> = stat.rsplit_once(')')?.1.split_whitespace().collect();
        let user: u64 = fields.get(11)?.parse().ok()?;
        let system: u64 = fields.get(12)?.parse().ok()?;
        Some((user + system) * 1_000_000 / CLOCK_TICKS_PER_SECOND)
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
mod platform {
    use std::process::Child;

    pub fn cpu_micros(_child: &Child) -> Option<u64> {
        None
    }
}

pub fn cpu_micros(child: &Child) -> Option<u64> {
    platform::cpu_micros(child)
}
