use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::Duration;

const READ_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_HEAD_BYTES: u64 = 16 * 1024;

pub struct ViewOptions {
    pub replay: PathBuf,
    pub viewer: PathBuf,
    pub port: u16,
    pub open: bool,
}

struct Site {
    root: PathBuf,
    replay: Vec<u8>,
    hosts: [String; 2],
}

struct Reply {
    status: &'static str,
    content_type: &'static str,
    body: Vec<u8>,
}

impl Reply {
    fn ok(content_type: &'static str, body: Vec<u8>) -> Reply {
        Reply { status: "200 OK", content_type, body }
    }

    fn error(status: &'static str) -> Reply {
        Reply { status, content_type: "text/plain; charset=utf-8", body: status.as_bytes().to_vec() }
    }
}

pub fn view(options: ViewOptions) -> Result<(), String> {
    let replay =
        std::fs::read(&options.replay).map_err(|error| format!("读不到 {}：{error}", options.replay.display()))?;
    if replay.is_empty() {
        return Err(format!("{} 是空文件", options.replay.display()));
    }
    if !options.viewer.join("index.html").is_file() {
        return Err(format!(
            "{} 里没有播放器。先在 arena/viewer 目录运行 npm install 和 npm run build，或用 --viewer 指定播放器所在的目录",
            options.viewer.display()
        ));
    }
    let listener = TcpListener::bind(("127.0.0.1", options.port))
        .map_err(|error| format!("无法监听 127.0.0.1:{}：{error}", options.port))?;
    let port = listener.local_addr().map_err(|error| error.to_string())?.port();
    let url = format!("http://127.0.0.1:{port}/");
    println!("回放播放器：{url}");
    println!("按 Ctrl+C 结束");
    io::stdout().flush().map_err(|error| error.to_string())?;
    if options.open
        && let Err(error) = open_browser(&url)
    {
        eprintln!("arena：没能打开浏览器（{error}），请手动访问 {url}");
    }
    let site = Arc::new(Site {
        root: options.viewer,
        replay,
        hosts: [format!("127.0.0.1:{port}"), format!("localhost:{port}")],
    });
    for stream in listener.incoming() {
        let Ok(stream) = stream else {
            continue;
        };
        let site = Arc::clone(&site);
        std::thread::spawn(move || {
            let _ = serve(&site, &stream);
        });
    }
    Ok(())
}

fn open_browser(url: &str) -> io::Result<()> {
    let mut command = if cfg!(windows) {
        let mut command = Command::new("cmd");
        command.args(["/c", "start", "", url]);
        command
    } else if cfg!(target_os = "macos") {
        let mut command = Command::new("open");
        command.arg(url);
        command
    } else {
        let mut command = Command::new("xdg-open");
        command.arg(url);
        command
    };
    command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map(|_| ())
}

// Why: 打开播放器要取一百多个文件。每个文件都新建一条连接时，Windows 偶尔会拒绝其中一条，缺了模块的 3D 画面就退回 2D，
// 所以应答完不关连接，接着等下一个请求，直到对方关闭或超时。
fn serve(site: &Site, stream: &TcpStream) -> io::Result<()> {
    stream.set_read_timeout(Some(READ_TIMEOUT))?;
    // Why: 头部和正文分两次写，不关 Nagle 算法时正文要等对方确认头部才发出。
    stream.set_nodelay(true)?;
    let mut reader = BufReader::new(stream);
    while answer(site, &mut reader, stream)? {}
    Ok(())
}

// 应答一个请求，返回这条连接还能不能接着用。
fn answer(site: &Site, reader: &mut BufReader<&TcpStream>, mut writer: &TcpStream) -> io::Result<bool> {
    let mut reader = reader.take(MAX_HEAD_BYTES);
    let mut request_line = String::new();
    if reader.read_line(&mut request_line)? == 0 {
        return Ok(false);
    }
    let mut host = String::new();
    let mut keep = request_line.trim_end().ends_with("HTTP/1.1");
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line)? == 0 {
            keep = false;
            break;
        }
        if line.trim().is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            if name.eq_ignore_ascii_case("host") {
                value.trim().clone_into(&mut host);
            } else if name.eq_ignore_ascii_case("connection") && value.trim().eq_ignore_ascii_case("close") {
                keep = false;
            }
        }
    }
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or_default();
    let target = parts.next().unwrap_or("/");
    // Why: 只认本机地址的 Host，挡住借 DNS 重绑定从别的网页读取本地回放。
    let reply = if !site.hosts.contains(&host) {
        Reply::error("403 Forbidden")
    } else if method != "GET" && method != "HEAD" {
        // Why: 这类请求带着没读的正文，不能接着当下一个请求解析。
        keep = false;
        Reply::error("405 Method Not Allowed")
    } else {
        route(site, target)
    };
    let head = format!(
        "HTTP/1.1 {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: {}\r\n\r\n",
        reply.status,
        reply.content_type,
        reply.body.len(),
        if keep { "keep-alive" } else { "close" }
    );
    writer.write_all(head.as_bytes())?;
    if method != "HEAD" {
        writer.write_all(&reply.body)?;
    }
    writer.flush()?;
    Ok(keep)
}

fn route(site: &Site, target: &str) -> Reply {
    let path = target.split(['?', '#']).next().unwrap_or("/");
    if path == "/replay" {
        return Reply::ok("application/x-ndjson; charset=utf-8", site.replay.clone());
    }
    let relative = if path == "/" { "index.html" } else { path.trim_start_matches('/') };
    let Some(file) = resolve(&site.root, relative) else {
        return Reply::error("404 Not Found");
    };
    match std::fs::read(&file) {
        Ok(body) => Reply::ok(content_type(&file), body),
        Err(_) => Reply::error("404 Not Found"),
    }
}

fn resolve(root: &Path, relative: &str) -> Option<PathBuf> {
    let mut path = root.to_path_buf();
    for part in relative.split('/') {
        if part.is_empty() || part == "." || part == ".." || part.contains(['\\', ':', '%']) {
            return None;
        }
        path.push(part);
    }
    path.is_file().then_some(path)
}

fn content_type(path: &Path) -> &'static str {
    match path.extension().and_then(|extension| extension.to_str()) {
        Some("html") => "text/html; charset=utf-8",
        Some("js" | "mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("wasm") => "application/wasm",
        Some("json" | "map") => "application/json; charset=utf-8",
        Some("png") => "image/png",
        Some("svg") => "image/svg+xml",
        _ => "application/octet-stream",
    }
}
