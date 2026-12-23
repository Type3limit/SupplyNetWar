use std::io::{self, BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver, Sender, TryRecvError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use crate::cpu;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LineEvent {
    Line(String),
    Oversize,
    NotText,
    Closed,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Launch {
    pub program: String,
    pub args: Vec<String>,
    pub dir: Option<PathBuf>,
}

pub struct ScriptProcess {
    child: Child,
    stdin: Option<ChildStdin>,
    lines: Receiver<LineEvent>,
    stderr: Arc<Mutex<Vec<u8>>>,
}

impl ScriptProcess {
    pub fn spawn(launch: &Launch, max_line_bytes: usize, stderr_cap: usize) -> io::Result<ScriptProcess> {
        let mut command = Command::new(&launch.program);
        command.args(&launch.args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        if let Some(dir) = &launch.dir {
            command.current_dir(dir);
        }
        let mut child = command.spawn()?;
        let stdout = child.stdout.take().ok_or_else(|| io::Error::other("拿不到脚本的标准输出"))?;
        let stderr_pipe = child.stderr.take().ok_or_else(|| io::Error::other("拿不到脚本的标准错误"))?;
        let (sender, lines) = mpsc::channel();
        thread::spawn(move || read_lines(stdout, max_line_bytes, &sender));
        let stderr = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&stderr);
        thread::spawn(move || keep_stderr(stderr_pipe, stderr_cap, &sink));
        Ok(ScriptProcess { stdin: child.stdin.take(), child, lines, stderr })
    }

    pub fn send(&mut self, line: &str) -> io::Result<()> {
        let stdin = self.stdin.as_mut().ok_or_else(|| io::Error::other("脚本的标准输入已关闭"))?;
        stdin.write_all(line.as_bytes())?;
        stdin.write_all(b"\n")?;
        stdin.flush()
    }

    pub fn try_line(&self) -> Option<LineEvent> {
        match self.lines.try_recv() {
            Ok(event) => Some(event),
            Err(TryRecvError::Empty) => None,
            Err(TryRecvError::Disconnected) => Some(LineEvent::Closed),
        }
    }

    pub fn cpu_micros(&self) -> Option<u64> {
        cpu::cpu_micros(&self.child)
    }

    pub fn finish(mut self, grace: Duration) -> Vec<u8> {
        drop(self.stdin.take());
        let deadline = Instant::now() + grace;
        while Instant::now() < deadline {
            if matches!(self.child.try_wait(), Ok(Some(_))) {
                break;
            }
            thread::sleep(Duration::from_millis(5));
        }
        if matches!(self.child.try_wait(), Ok(None)) {
            let _ = self.child.kill();
        }
        let _ = self.child.wait();
        self.stderr.lock().map(|log| log.clone()).unwrap_or_default()
    }
}

fn read_lines(stdout: impl Read, limit: usize, sender: &Sender<LineEvent>) {
    let mut reader = BufReader::new(stdout);
    let mut line = Vec::new();
    loop {
        line.clear();
        let mut oversize = false;
        let ended = loop {
            let buffer = match reader.fill_buf() {
                Ok(buffer) if !buffer.is_empty() => buffer,
                _ => break true,
            };
            let (chunk, consumed, done) = match buffer.iter().position(|byte| *byte == b'\n') {
                Some(end) => (&buffer[..end], end + 1, true),
                None => (buffer, buffer.len(), false),
            };
            if !oversize {
                line.extend_from_slice(chunk);
                oversize = line.len() > limit;
            }
            reader.consume(consumed);
            if done {
                break false;
            }
        };
        if ended && line.is_empty() && !oversize {
            let _ = sender.send(LineEvent::Closed);
            return;
        }
        let event = match (oversize, String::from_utf8(std::mem::take(&mut line))) {
            (true, _) => LineEvent::Oversize,
            (false, Ok(text)) => LineEvent::Line(text),
            (false, Err(_)) => LineEvent::NotText,
        };
        if sender.send(event).is_err() || ended {
            let _ = sender.send(LineEvent::Closed);
            return;
        }
    }
}

fn keep_stderr(mut stderr: impl Read, cap: usize, sink: &Mutex<Vec<u8>>) {
    let mut chunk = [0_u8; 4096];
    while let Ok(read) = stderr.read(&mut chunk) {
        if read == 0 {
            return;
        }
        if let Ok(mut log) = sink.lock() {
            let room = cap.saturating_sub(log.len());
            log.extend_from_slice(&chunk[..read.min(room)]);
        }
    }
}

pub fn launch_for(path: &Path) -> io::Result<Launch> {
    let python =
        std::env::var("SNW_PYTHON").unwrap_or_else(|_| if cfg!(windows) { "python".into() } else { "python3".into() });
    let file = path.to_string_lossy().into_owned();
    if path.is_dir() {
        let manifest = std::fs::read_to_string(path.join("bot.json"))?;
        let value: serde_json::Value = serde_json::from_str(&manifest).map_err(io::Error::other)?;
        let command: Vec<String> = value
            .get("command")
            .and_then(|command| serde_json::from_value(command.clone()).ok())
            .filter(|command: &Vec<String>| !command.is_empty())
            .ok_or_else(|| io::Error::other("bot.json 需要非空的 command 数组"))?;
        return Ok(Launch { program: command[0].clone(), args: command[1..].to_vec(), dir: Some(path.to_path_buf()) });
    }
    match path.extension().and_then(|extension| extension.to_str()) {
        // Why: 中文 Windows 上 Python 默认用 GBK 读写标准流，脚本在备注里写中文，整条回复就不是合法的 UTF-8。
        Some("py") => Ok(Launch { program: python, args: vec!["-X".into(), "utf8".into(), file], dir: None }),
        Some("js") => Ok(Launch { program: "node".into(), args: vec![file], dir: None }),
        _ => Err(io::Error::other(format!("不知道怎样运行 {file}：脚本应是 .py、.js 文件或带 bot.json 的目录"))),
    }
}
