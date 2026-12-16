import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";

// Why: 编码规范只允许面向用户的外部接口带参数默认值，播放器的源码、测试和构建脚本都是内部代码，参数一律显式传入。TypeScript 7 没有可调用的编译器接口，这里用只认注释、字符串、正则和括号的扫描器找出函数参数表里的默认值。
const ROOTS = ["src", "tests", "tools"];
const EXTENSIONS = new Set([".ts", ".mjs"]);
const STATEMENTS = new Set(["if", "for", "while", "switch", "catch", "with"]);
const REGEX_BEFORE = new Set(["", "(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "-", "*", "%", "<", ">", "~", "^"]);

function files(root) {
    return readdirSync(root).flatMap((name) => {
        const path = join(root, name);
        if (statSync(path).isDirectory()) {
            return files(path);
        }
        return EXTENSIONS.has(extname(path)) ? [path] : [];
    });
}

function skipString(text, start, quote) {
    let at = start + 1;
    while (at < text.length && text[at] !== quote) {
        at += text[at] === "\\" ? 2 : 1;
    }
    return at + 1;
}

function skipTemplate(text, start) {
    let at = start + 1;
    while (at < text.length && text[at] !== "`") {
        if (text[at] === "\\") {
            at += 2;
        } else if (text[at] === "$" && text[at + 1] === "{") {
            at = skipCode(text, at + 2, "}");
        } else {
            at += 1;
        }
    }
    return at + 1;
}

function skipRegex(text, start) {
    let at = start + 1;
    let inClass = false;
    while (at < text.length && (inClass || text[at] !== "/")) {
        if (text[at] === "\\") {
            at += 1;
        } else if (text[at] === "[") {
            inClass = true;
        } else if (text[at] === "]") {
            inClass = false;
        }
        at += 1;
    }
    at += 1;
    while (/[a-z]/.test(text[at] ?? "")) {
        at += 1;
    }
    return at;
}

function skipCode(text, start, closer) {
    let at = start;
    let depth = 0;
    while (at < text.length) {
        const c = text[at];
        if (c === closer && depth === 0) {
            return at + 1;
        }
        if (c === "{") {
            depth += 1;
        } else if (c === "}") {
            depth -= 1;
        }
        at = c === "`" ? skipTemplate(text, at) : c === "'" || c === '"' ? skipString(text, at, c) : at + 1;
    }
    return at;
}

// Why: 把注释、字符串、模板和正则的内容换成空格，保留换行和括号以外的位置，之后只需看括号和等号。
function blank(text) {
    const out = text.split("");
    const clear = (from, to) => {
        for (let k = from; k < to && k < out.length; k += 1) {
            if (out[k] !== "\n") {
                out[k] = " ";
            }
        }
    };
    let at = 0;
    let previous = "";
    while (at < text.length) {
        const c = text[at];
        const next = text[at + 1];
        let end = at;
        if (c === "/" && next === "/") {
            end = text.indexOf("\n", at);
            end = end < 0 ? text.length : end;
        } else if (c === "/" && next === "*") {
            end = text.indexOf("*/", at + 2) + 2;
        } else if (c === "'" || c === '"') {
            end = skipString(text, at, c);
        } else if (c === "`") {
            end = skipTemplate(text, at);
        } else if (c === "/" && REGEX_BEFORE.has(previous)) {
            end = skipRegex(text, at);
        }
        if (end > at) {
            clear(at, end);
            previous = "x";
            at = end;
            continue;
        }
        if (!/\s/.test(c)) {
            previous = /[\w$]/.test(c) ? "x" : c;
        }
        at += 1;
    }
    return out.join("");
}

function closing(code, open) {
    let depth = 0;
    for (let at = open; at < code.length; at += 1) {
        if (code[at] === "(") {
            depth += 1;
        } else if (code[at] === ")") {
            depth -= 1;
            if (depth === 0) {
                return at;
            }
        }
    }
    return -1;
}

function opensBody(code, after) {
    const rest = code.slice(after, after + 400).trimStart();
    if (rest.startsWith("=>") || rest.startsWith("{")) {
        return true;
    }
    if (!rest.startsWith(":")) {
        return false;
    }
    const arrow = rest.indexOf("=>");
    const brace = rest.indexOf("{");
    const stop = rest.search(/[;)]/);
    return (arrow >= 0 && (stop < 0 || arrow < stop)) || (brace >= 0 && (stop < 0 || brace < stop));
}

function defaults(code, open, close) {
    const found = [];
    let depth = 0;
    for (let at = open + 1; at < close; at += 1) {
        const c = code[at];
        if ("([{<".includes(c)) {
            depth += 1;
        } else if (")]}>".includes(c) && !(c === ">" && code[at - 1] === "=")) {
            depth -= 1;
        } else if (c === "=" && depth === 0 && !"=!<>+-*/%&|^?".includes(code[at - 1]) && code[at + 1] !== "=" && code[at + 1] !== ">") {
            found.push(at);
        }
    }
    return found;
}

const problems = [];
for (const file of ROOTS.flatMap(files)) {
    const code = blank(readFileSync(file, "utf8"));
    for (let open = code.indexOf("("); open >= 0; open = code.indexOf("(", open + 1)) {
        const word = /([\w$]+)\s*$/.exec(code.slice(Math.max(open - 40, 0), open));
        if (word !== null && STATEMENTS.has(word[1])) {
            continue;
        }
        const close = closing(code, open);
        if (close < 0 || !opensBody(code, close + 1)) {
            continue;
        }
        for (const at of defaults(code, open, close)) {
            const line = code.slice(0, at).split("\n").length;
            problems.push(`${file}:${line}: 函数参数带默认值，改为在调用处显式传入`);
        }
    }
}
for (const problem of problems) {
    console.error(problem);
}
if (problems.length > 0) {
    process.exit(1);
}
