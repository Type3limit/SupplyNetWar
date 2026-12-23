use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Shutdown, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdout, Command, Stdio};

struct Server {
    child: Child,
    _stdout: BufReader<ChildStdout>,
    address: String,
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

struct Response {
    head: String,
    body: Vec<u8>,
}

impl Response {
    fn status(&self) -> &str {
        self.head.lines().next().unwrap_or_default()
    }

    fn header(&self, name: &str) -> Option<&str> {
        self.head.lines().find_map(|line| {
            line.split_once(':').filter(|(key, _)| key.eq_ignore_ascii_case(name)).map(|(_, value)| value.trim())
        })
    }
}

fn workdir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("snw-view-{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("建临时目录");
    dir
}

fn site(dir: &Path) -> (PathBuf, PathBuf) {
    let viewer = dir.join("dist");
    fs::create_dir_all(viewer.join("renderers")).expect("建播放器目录");
    fs::write(viewer.join("index.html"), "<!doctype html><title>播放器</title>").expect("写 index.html");
    fs::write(viewer.join("renderers/webgl.js"), "export function create() {}").expect("写模块");
    fs::write(viewer.join("snw_viewer.wasm"), b"\0asm\x01\0\0\0").expect("写 wasm");
    fs::write(viewer.join("style.css"), "body {}").expect("写样式");
    fs::write(dir.join("secret.txt"), "不应被读到").expect("写目录外的文件");
    let replay = dir.join("match.jsonl");
    fs::write(&replay, "{\"kind\":\"header\"}\n{\"tick\":1}\n").expect("写回放");
    (viewer, replay)
}

fn start(viewer: &Path, replay: &Path) -> Server {
    let mut child = Command::new(env!("CARGO_BIN_EXE_arena"))
        .arg("view")
        .arg(replay)
        .arg("--viewer")
        .arg(viewer)
        .arg("--no-open")
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()
        .expect("启动 arena view");
    let mut stdout = BufReader::new(child.stdout.take().expect("arena view 的标准输出"));
    let mut line = String::new();
    stdout.read_line(&mut line).expect("读 arena view 的输出");
    let url = line.split("http://").nth(1).unwrap_or_else(|| panic!("第一行应给出网址：{line}"));
    Server { child, _stdout: stdout, address: url.trim().trim_end_matches('/').to_owned() }
}

fn send(address: &str, request: &str) -> Response {
    let mut stream = TcpStream::connect(address).expect("连接播放器服务");
    stream.write_all(request.as_bytes()).expect("发请求");
    stream.shutdown(Shutdown::Write).expect("告诉服务没有下一个请求");
    let mut bytes = Vec::new();
    stream.read_to_end(&mut bytes).expect("读响应");
    let split = bytes.windows(4).position(|window| window == b"\r\n\r\n").expect("响应应有头部");
    Response { head: String::from_utf8_lossy(&bytes[..split]).into_owned(), body: bytes[split + 4..].to_vec() }
}

fn get(server: &Server, path: &str) -> Response {
    send(&server.address, &format!("GET {path} HTTP/1.1\r\nHost: {}\r\nConnection: close\r\n\r\n", server.address))
}

#[test]
fn view_serves_the_player_and_the_replay_on_localhost_only() {
    let dir = workdir("serve");
    let (viewer, replay) = site(&dir);
    let server = start(&viewer, &replay);
    assert!(server.address.starts_with("127.0.0.1:"), "只监听本机：{}", server.address);

    let index = get(&server, "/");
    assert_eq!(index.status(), "HTTP/1.1 200 OK");
    assert_eq!(index.header("content-type"), Some("text/html; charset=utf-8"));
    assert_eq!(index.body, fs::read(viewer.join("index.html")).expect("读 index.html"));

    let served = get(&server, "/replay");
    assert_eq!(served.status(), "HTTP/1.1 200 OK");
    assert_eq!(served.body, fs::read(&replay).expect("读回放"));

    let expected = [
        ("/renderers/webgl.js", "text/javascript; charset=utf-8"),
        ("/snw_viewer.wasm", "application/wasm"),
        ("/style.css?v=1", "text/css; charset=utf-8"),
    ];
    for (path, content_type) in expected {
        let response = get(&server, path);
        assert_eq!(response.status(), "HTTP/1.1 200 OK", "{path}");
        assert_eq!(response.header("content-type"), Some(content_type), "{path}");
        assert_eq!(response.header("cache-control"), Some("no-store"), "{path}");
    }

    for path in [
        "/../secret.txt",
        "/renderers/../../secret.txt",
        "/%2e%2e/secret.txt",
        "/renderers",
        "/missing.js",
        "/C:/Windows/win.ini",
    ] {
        assert_eq!(get(&server, path).status(), "HTTP/1.1 404 Not Found", "{path}");
    }

    let head = send(&server.address, &format!("HEAD / HTTP/1.1\r\nHost: {}\r\n\r\n", server.address));
    assert_eq!(head.status(), "HTTP/1.1 200 OK");
    assert_eq!(head.header("content-length"), Some(index.body.len().to_string().as_str()));
    assert!(head.body.is_empty());

    let post = send(
        &server.address,
        &format!("POST /replay HTTP/1.1\r\nHost: {}\r\nContent-Length: 0\r\n\r\n", server.address),
    );
    assert_eq!(post.status(), "HTTP/1.1 405 Method Not Allowed");

    let port = server.address.rsplit(':').next().unwrap_or_default();
    let rebound = send(&server.address, &format!("GET /replay HTTP/1.1\r\nHost: evil.example:{port}\r\n\r\n"));
    assert_eq!(rebound.status(), "HTTP/1.1 403 Forbidden");
    let local = send(&server.address, &format!("GET /replay HTTP/1.1\r\nHost: localhost:{port}\r\n\r\n"));
    assert_eq!(local.status(), "HTTP/1.1 200 OK");
}

#[test]
fn view_answers_the_next_request_on_the_same_connection() {
    let dir = workdir("reuse");
    let (viewer, replay) = site(&dir);
    let server = start(&viewer, &replay);
    let request = |path: &str, extra: &str| format!("GET {path} HTTP/1.1\r\nHost: {}\r\n{extra}\r\n", server.address);

    let first = send(&server.address, &(request("/missing.js", "") + &request("/style.css", "")));
    assert_eq!(first.status(), "HTTP/1.1 404 Not Found");
    assert_eq!(first.header("connection"), Some("keep-alive"));
    let second = String::from_utf8_lossy(&first.body);
    assert!(
        second.contains("HTTP/1.1 200 OK") && second.ends_with("body {}"),
        "同一条连接上应接着应答第二个请求：{second}"
    );

    let only = send(&server.address, &(request("/style.css", "Connection: close\r\n") + &request("/", "")));
    assert_eq!(only.header("connection"), Some("close"));
    assert_eq!(only.body, b"body {}", "对方要求关闭后不再应答");
}

#[test]
fn view_explains_a_missing_player_build() {
    let dir = workdir("missing");
    let (_, replay) = site(&dir);
    let output = Command::new(env!("CARGO_BIN_EXE_arena"))
        .arg("view")
        .arg(&replay)
        .arg("--viewer")
        .arg(dir.join("nowhere"))
        .arg("--no-open")
        .output()
        .expect("运行 arena view");
    assert!(!output.status.success());
    let message = String::from_utf8_lossy(&output.stderr);
    assert!(message.contains("npm run build"), "{message}");
}
