import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { inflateSync } from "node:zlib";

const BROWSERS = [
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/microsoft-edge",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
];

export function browserPath() {
    const found = [process.env.SNW_BROWSER, ...BROWSERS].find((path) => path !== undefined && existsSync(path));
    if (found === undefined) {
        throw new Error("找不到 Edge 或 Chrome，用环境变量 SNW_BROWSER 指定浏览器的路径");
    }
    return found;
}

class Connection {
    constructor(socket) {
        this.socket = socket;
        this.next = 1;
        this.pending = new Map();
        this.listeners = [];
        socket.addEventListener("close", () => {
            for (const waiter of this.pending.values()) waiter.reject(new Error(`浏览器已断开，未收到 ${waiter.method} 的响应`));
            this.pending.clear();
        });
        socket.addEventListener("message", (event) => {
            const message = JSON.parse(event.data);
            const waiter = this.pending.get(message.id);
            if (waiter !== undefined) {
                this.pending.delete(message.id);
                if (message.error !== undefined) {
                    waiter.reject(new Error(`${waiter.method}：${message.error.message}`));
                } else {
                    waiter.resolve(message.result);
                }
                return;
            }
            for (const listener of this.listeners) {
                listener(message);
            }
        });
    }

    static async open(url) {
        const socket = new WebSocket(url);
        await new Promise((resolve, reject) => {
            socket.addEventListener("open", resolve, { once: true });
            socket.addEventListener("error", () => reject(new Error(`连不上 ${url}`)), { once: true });
        });
        return new Connection(socket);
    }

    send(method, params, sessionId) {
        if (this.socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error(`浏览器连接已关闭，无法执行 ${method}`));
        const id = this.next;
        this.next += 1;
        this.socket.send(JSON.stringify({ id, method, params, sessionId }));
        return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject, method }));
    }

    on(listener) {
        this.listeners.push(listener);
    }

    close() {
        this.socket.close();
    }
}

export async function launchBrowser(profileDir, flags) {
    const child = spawn(browserPath(), ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profileDir}`, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-background-mode", "--disable-breakpad", "--disable-crash-reporter", "--mute-audio", ...flags, "about:blank"], { stdio: "ignore" });
    const portFile = join(profileDir, "DevToolsActivePort");
    const deadline = Date.now() + 30000;
    while (!existsSync(portFile) || readFileSync(portFile, "utf8").trim().split("\n").length < 2) {
        if (Date.now() > deadline) {
            child.kill();
            throw new Error("浏览器没有打开调试端口");
        }
        await sleep(100);
    }
    const [port, path] = readFileSync(portFile, "utf8").trim().split("\n");
    const connection = await Connection.open(`ws://127.0.0.1:${port}${path}`);
    return {
        connection,
        async close() {
            await connection.send("Browser.close", {}, undefined).catch(() => undefined);
            connection.close();
            await new Promise((resolve) => (child.exitCode !== null ? resolve() : child.once("exit", resolve)));
        },
    };
}

export async function openPage(browser, url, { width, height }) {
    const connection = browser.connection;
    const { targetId } = await connection.send("Target.createTarget", { url: "about:blank" }, undefined);
    const { sessionId } = await connection.send("Target.attachToTarget", { targetId, flatten: true }, undefined);
    const problems = [];
    connection.on((message) => {
        if (message.sessionId !== sessionId) {
            return;
        }
        if (message.method === "Runtime.exceptionThrown") {
            problems.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
        } else if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") {
            problems.push(message.params.args.map((arg) => arg.value ?? arg.description).join(" "));
        } else if (message.method === "Log.entryAdded" && message.params.entry.level === "error") {
            problems.push(`${message.params.entry.text} ${message.params.entry.url ?? ""}`);
        }
    });
    const send = (method, params) => connection.send(method, params, sessionId);
    await send("Runtime.enable", {});
    await send("Log.enable", {});
    await send("Page.enable", {});
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await send("Page.navigate", { url });
    const page = {
        send,
        problems,
        async evaluate(expression) {
            const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
            if (exceptionDetails !== undefined) {
                throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
            }
            return result.value;
        },
        async waitFor(expression, timeoutMs, what) {
            const deadline = Date.now() + timeoutMs;
            for (;;) {
                const value = await page.evaluate(expression).catch(() => undefined);
                if (value) {
                    return value;
                }
                if (Date.now() > deadline) {
                    throw new Error(`等待超时：${what}；页面报错：${problems.join(" | ")}`);
                }
                await sleep(50);
            }
        },
        async screenshot() {
            const { data } = await send("Page.captureScreenshot", { format: "png" });
            return Buffer.from(data, "base64");
        },
        async move(x, y) {
            await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
        },
        async click(x, y) {
            await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
            await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
            await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
        },
        async drag(from, to, steps) {
            await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: from[0], y: from[1] });
            await send("Input.dispatchMouseEvent", { type: "mousePressed", x: from[0], y: from[1], button: "left", buttons: 1, clickCount: 1 });
            for (let step = 1; step <= steps; step += 1) {
                const x = from[0] + ((to[0] - from[0]) * step) / steps;
                const y = from[1] + ((to[1] - from[1]) * step) / steps;
                await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "left", buttons: 1 });
            }
            await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: to[0], y: to[1], button: "left", buttons: 0, clickCount: 1 });
        },
        async wheel(x, y, deltaY) {
            await send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY });
        },
        async close() {
            await connection.send("Target.closeTarget", { targetId }, undefined);
        },
    };
    return page;
}

export function decodePng(buffer) {
    let offset = 8;
    let header;
    const data = [];
    while (offset < buffer.length) {
        const length = buffer.readUInt32BE(offset);
        const type = buffer.toString("ascii", offset + 4, offset + 8);
        const body = buffer.subarray(offset + 8, offset + 8 + length);
        if (type === "IHDR") {
            header = { width: body.readUInt32BE(0), height: body.readUInt32BE(4), depth: body[8], color: body[9], interlace: body[12] };
        } else if (type === "IDAT") {
            data.push(body);
        } else if (type === "IEND") {
            break;
        }
        offset += 12 + length;
    }
    if (header === undefined || header.depth !== 8 || header.interlace !== 0 || (header.color !== 2 && header.color !== 6)) {
        throw new Error(`截图格式不支持：${JSON.stringify(header)}`);
    }
    const channels = header.color === 6 ? 4 : 3;
    const stride = header.width * channels;
    const raw = inflateSync(Buffer.concat(data));
    const pixels = Buffer.alloc(header.height * stride);
    for (let y = 0; y < header.height; y += 1) {
        const filter = raw[y * (stride + 1)];
        const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
        const out = pixels.subarray(y * stride, (y + 1) * stride);
        const above = y > 0 ? pixels.subarray((y - 1) * stride, y * stride) : undefined;
        for (let x = 0; x < stride; x += 1) {
            const a = x >= channels ? out[x - channels] : 0;
            const b = above === undefined ? 0 : above[x];
            const c = above === undefined || x < channels ? 0 : above[x - channels];
            let value = line[x];
            if (filter === 1) {
                value += a;
            } else if (filter === 2) {
                value += b;
            } else if (filter === 3) {
                value += (a + b) >> 1;
            } else if (filter === 4) {
                const p = a + b - c;
                const pa = Math.abs(p - a);
                const pb = Math.abs(p - b);
                const pc = Math.abs(p - c);
                value += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
            }
            out[x] = value & 255;
        }
    }
    return { width: header.width, height: header.height, channels, pixels };
}

export function changedPixels(a, b, rect) {
    let changed = 0;
    for (let y = Math.max(0, Math.floor(rect.top)); y < Math.min(a.height, Math.floor(rect.bottom)); y += 1) {
        for (let x = Math.max(0, Math.floor(rect.left)); x < Math.min(a.width, Math.floor(rect.right)); x += 1) {
            const at = (y * a.width + x) * a.channels;
            const delta = Math.abs(a.pixels[at] - b.pixels[at]) + Math.abs(a.pixels[at + 1] - b.pixels[at + 1]) + Math.abs(a.pixels[at + 2] - b.pixels[at + 2]);
            changed += delta > 24 ? 1 : 0;
        }
    }
    return changed;
}

export function regionStats(image, rect) {
    const colors = new Set();
    let luminance = 0;
    let count = 0;
    for (let y = Math.max(0, Math.floor(rect.top)); y < Math.min(image.height, Math.floor(rect.bottom)); y += 1) {
        for (let x = Math.max(0, Math.floor(rect.left)); x < Math.min(image.width, Math.floor(rect.right)); x += 1) {
            const at = (y * image.width + x) * image.channels;
            const [r, g, b] = [image.pixels[at], image.pixels[at + 1], image.pixels[at + 2]];
            colors.add((r >> 4) * 256 + (g >> 4) * 16 + (b >> 4));
            luminance += 0.2126 * r + 0.7152 * g + 0.0722 * b;
            count += 1;
        }
    }
    return { colors: colors.size, luminance: luminance / Math.max(count, 1) };
}
