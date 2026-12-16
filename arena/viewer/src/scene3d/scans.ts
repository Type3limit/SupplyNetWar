import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, SRGBColorSpace } from "three";

export interface Scans {
    mossMap: DataTexture;
    shaleMap: DataTexture;
    gravelMap: DataTexture;
}

async function image(file: string): Promise<HTMLImageElement> {
    const source = new Image();
    source.src = new URL("../textures/" + file, import.meta.url).href;
    await source.decode();
    return source;
}

async function layer(id: string): Promise<DataTexture> {
    const [color, height] = await Promise.all([image(id + "_1K-JPG_Color.jpg"), image(id + "_1K-JPG_Displacement.jpg")]);
    const canvas = document.createElement("canvas");
    const w = canvas.width = color.naturalWidth;
    const h = canvas.height = color.naturalHeight;
    const context = canvas.getContext("2d", { willReadFrequently: true })!;
    context.drawImage(color, 0, 0);
    const pixels = context.getImageData(0, 0, w, h).data;
    context.drawImage(height, 0, 0);
    const relief = context.getImageData(0, 0, w, h).data;
    // Why: 色彩和高度共用一组采样坐标与 mipmap，sRGB 解码只作用于 RGB。
    for (let at = 0; at < pixels.length; at += 4) pixels[at + 3] = relief[at]!;
    const texture = new DataTexture(new Uint8Array(pixels.buffer), w, h);
    texture.name = "ambientCG " + id + " CC0";
    texture.colorSpace = SRGBColorSpace;
    texture.wrapS = texture.wrapT = RepeatWrapping;
    texture.magFilter = LinearFilter;
    texture.minFilter = LinearMipmapLinearFilter;
    texture.anisotropy = 2;
    texture.generateMipmaps = true;
    texture.needsUpdate = true;
    return texture;
}

export async function loadScans(): Promise<Scans | undefined> {
    try {
        const [mossMap, gravelMap, shaleMap] = await Promise.all([layer("Ground037"), layer("Ground110"), layer("Rock051")]);
        return { mossMap, gravelMap, shaleMap };
    } catch {
        return undefined;
    }
}
