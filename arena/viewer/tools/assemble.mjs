import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const wasm = join(root, "..", "target", "wasm32-unknown-unknown", "release", "snw_viewer.wasm");
if (!existsSync(wasm)) {
    console.error(`缺少 ${wasm}：先在 arena 目录运行 cargo viewer-wasm`);
    process.exit(1);
}
mkdirSync(dist, { recursive: true });
for (const name of ["index.html", "style.css"]) {
    copyFileSync(join(root, "src", name), join(dist, name));
}
const textures = join(dist, "textures");
mkdirSync(textures, { recursive: true });
for (const id of ["Ground037", "Ground110", "Rock051"]) {
    for (const map of ["Color", "Displacement"]) {
        const name = id + "_1K-JPG_" + map + ".jpg";
        copyFileSync(join(root, "src", "textures", name), join(textures, name));
    }
}
copyFileSync(wasm, join(dist, "snw_viewer.wasm"));
// Why: 播放器不打包，Three.js 原样放进 vendor 目录，页面用导入映射按名字加载（《引擎实现说明》8.8）。
const three = join(root, "node_modules", "three");
const vendor = join(dist, "vendor");
mkdirSync(vendor, { recursive: true });
// Why: 泛光和输出用 Three.js 附带的后期处理模块，只复制用到的几个文件，保持它们在 examples/jsm 下的相对位置。
const addons = ["postprocessing/Pass.js", "postprocessing/UnrealBloomPass.js", "postprocessing/OutputPass.js", "shaders/CopyShader.js", "shaders/LuminosityHighPassShader.js", "shaders/OutputShader.js"];
for (const [from, to] of [
    [join(three, "build", "three.module.js"), "three.module.js"],
    [join(three, "build", "three.core.js"), "three.core.js"],
    [join(three, "LICENSE"), "three.LICENSE"],
    ...addons.map((path) => [join(three, "examples", "jsm", path), join("addons", path)]),
]) {
    if (!existsSync(from)) {
        console.error(`缺少 ${from}：先在 viewer 目录运行 npm ci`);
        process.exit(1);
    }
    mkdirSync(dirname(join(vendor, to)), { recursive: true });
    copyFileSync(from, join(vendor, to));
}
