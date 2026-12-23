import { DataArrayTexture, DataTexture, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, RGFormat, SRGBColorSpace } from "three";
import type { Season } from "./surface.js";

const SIZE = 1024;
export const ATLAS_SIZE = 2048;
export const CRAG_SIZE = 1536;
const LAYERS: Record<Season, readonly string[]> = {
    autumn: ["mud", "gravel", "cliff", "meadow", "heath", "turf", "litter"],
    winter: ["mud", "gravel", "cliff", "tundra", "snow", "thaw", "slush"],
};

const FACADE_SIZE = 512;
const FACADES = ["coat", "steel", "concrete", "tiles", "plaster", "planks", "masonry", "thatch"];

// Why: 面材存的是“比自身平均色亮多少倍”，乘在模型的底色上，同一张旧漆钢板可以是任何一队的颜色；法线按屏幕导数求切线，模型不用带切线。
export const FACADE_GLSL = `${FACADES.map((name, layer) => `#define ${name.toUpperCase()} ${layer}.0`).join("\n")}
uniform highp sampler2DArray facadeColor;
uniform highp sampler2DArray facadeRelief;
struct Facade { vec3 tint; float height; vec2 bend; };
Facade facade(float layer, vec2 uv) {
    vec4 c = texture(facadeColor, vec3(uv, layer));
    return Facade(c.rgb * 4.0, c.a, 2.0 * texture(facadeRelief, vec3(uv, layer)).rg - 1.0);
}
vec3 facadeNormal(vec3 n, vec3 eye, vec2 uv, vec2 bend) {
    vec3 a = dFdx(eye);
    vec3 b = dFdy(eye);
    vec2 s = dFdx(uv);
    vec2 t = dFdy(uv);
    vec3 u = cross(b, n);
    vec3 v = cross(n, a);
    vec3 across = u * s.x + v * t.x;
    vec3 along = u * s.y + v * t.y;
    float size = max(dot(across, across), dot(along, along));
    return size > 0.0 ? normalize((across * bend.x + along * bend.y) * inversesqrt(size) + n * sqrt(max(0.05, 1.0 - dot(bend, bend)))) : n;
}`;

// Why: 着色器按层号取样，层号从上面的顺序生成，两处不会对不上。
export const LAYER_GLSL = Object.values(LAYERS).flatMap(names => names.map((name, layer) => [name, layer] as const))
    .filter(([name], at, all) => all.findIndex(([other]) => other === name) === at)
    .map(([name, layer]) => `#define ${name.toUpperCase()} ${layer}.0`).join("\n");

export interface Scans {
    color: DataArrayTexture;
    relief: DataArrayTexture;
}

export interface Atlas {
    color: DataTexture;
    relief: DataTexture;
}

export async function pixels(file: string): Promise<ImageData> {
    const source = new Image();
    source.src = new URL("../textures/" + file, import.meta.url).href;
    await source.decode();
    const context = new OffscreenCanvas(source.naturalWidth, source.naturalHeight).getContext("2d", { willReadFrequently: true })!;
    context.drawImage(source, 0, 0);
    return context.getImageData(0, 0, source.naturalWidth, source.naturalHeight);
}

// Why: 颜色和高度（植被是透明度）共用一组采样坐标与 mipmap，sRGB 解码只作用于 RGB；法线只存水平的两个分量。
async function unpack(name: string, color: Uint8Array, relief: Uint8Array, from: number): Promise<void> {
    const [albedo, bumps] = await Promise.all([pixels(name + ".avif"), pixels(name + "-relief.avif")]);
    for (let k = 0; k < albedo.width * albedo.height; k += 1) {
        const at = 4 * (from + k);
        color[at] = albedo.data[4 * k]!;
        color[at + 1] = albedo.data[4 * k + 1]!;
        color[at + 2] = albedo.data[4 * k + 2]!;
        color[at + 3] = bumps.data[4 * k + 2]!;
        relief[at / 2] = bumps.data[4 * k]!;
        relief[at / 2 + 1] = bumps.data[4 * k + 1]!;
    }
}

function sharpen(color: DataTexture | DataArrayTexture, relief: DataTexture | DataArrayTexture): void {
    color.colorSpace = SRGBColorSpace;
    relief.format = RGFormat;
    for (const texture of [color, relief]) {
        texture.magFilter = LinearFilter;
        texture.minFilter = LinearMipmapLinearFilter;
        texture.generateMipmaps = true;
        texture.anisotropy = 8;
        texture.needsUpdate = true;
    }
}

export async function loadAtlas(name: string, size: number): Promise<Atlas> {
    const color = new Uint8Array(size * size * 4);
    const relief = new Uint8Array(size * size * 2);
    await unpack(name, color, relief, 0);
    const atlas = { color: new DataTexture(color, size, size), relief: new DataTexture(relief, size, size) };
    sharpen(atlas.color, atlas.relief);
    return atlas;
}

async function stack(names: readonly string[], size: number): Promise<Scans | undefined> {
    const color = new Uint8Array(size * size * 4 * names.length);
    const relief = new Uint8Array(size * size * 2 * names.length);
    try {
        await Promise.all(names.map((name, layer) => unpack(name, color, relief, size * size * layer)));
    } catch {
        return undefined;
    }
    const scans = { color: new DataArrayTexture(color, size, size, names.length), relief: new DataArrayTexture(relief, size, size, names.length) };
    for (const texture of Object.values(scans)) texture.wrapS = texture.wrapT = RepeatWrapping;
    sharpen(scans.color, scans.relief);
    return scans;
}

export const loadScans = (season: Season): Promise<Scans | undefined> => stack(LAYERS[season], SIZE);
export const loadFacades = (): Promise<Scans | undefined> => stack(FACADES, FACADE_SIZE);

export function facadeUniforms(facades: Scans): { facadeColor: { value: DataArrayTexture }; facadeRelief: { value: DataArrayTexture } } {
    return { facadeColor: { value: facades.color }, facadeRelief: { value: facades.relief } };
}
