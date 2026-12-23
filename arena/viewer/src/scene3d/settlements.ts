import { Matrix4, type InstancedMesh } from "three";
import type { GroundUniforms } from "./ground.js";
import { groundAt, hash, type Heights } from "./heights.js";
import { homestead } from "./homestead.js";
import { meadow, type Clump } from "./meadow.js";
import type { Site } from "./rural.js";
import type { Scans } from "./scans.js";
import { screenedDepth } from "./screening.js";
import type { Surface } from "./surface.js";
import type { LandscapeTiles } from "./tiles.js";
import { weathered } from "./weathering.js";

const RADIUS: Record<Site, number> = { apartment: 3.15, mill: 1.62, house: 2.76, cottage: 2.36, barn: 2.87, silo: 2.14, fence: 2.62, hay: 1.49, cart: 1.29, logs: 0.94, casks: 0.62 };

export function settlements(heights: Heights, surface: Surface, uniforms: GroundUniforms, facades: Scans | undefined): Map<Site, InstancedMesh> {
    const groups = new Map<Site, Clump[]>();
    for (const { x, z, size, yaw, site } of surface.rural.lots) {
        const instances = groups.get(site) ?? [];
        const ground = groundAt(heights, x, z);
        const tone = hash(Math.floor(x * 7), Math.floor(z * 11));
        const matrix = new Matrix4().makeRotationY(yaw);
        if (site === "fence" || site === "hay" || site === "cart" || site === "logs" || site === "casks") {
            const reach = Math.min(RADIUS[site], 1.5);
            const dx = Math.cos(yaw) * reach;
            const dz = -Math.sin(yaw) * reach;
            const rise = groundAt(heights, x + dx, z + dz) - groundAt(heights, x - dx, z - dz);
            matrix.multiply(new Matrix4().makeRotationZ(Math.atan(rise / (2 * reach))));
        }
        matrix.multiply(new Matrix4().makeScale(size, size, size)).setPosition(x, ground, z);
        instances.push({ matrix, color: [0.76 + tone * 0.44, 0.78 + tone * 0.41, 0.91 + tone * 0.17] });
        groups.set(site, instances);
    }
    const result = new Map<Site, InstancedMesh>();
    const material = weathered(uniforms, facades, true, false);
    const depth = screenedDepth(uniforms, false);
    for (const [kind, group] of groups) {
        const shape = homestead(kind, true);
        const mill = kind === "mill";
        const mesh = meadow(shape, mill ? weathered(uniforms, facades, true, true) : material, group);
        mesh.customDepthMaterial = mill ? screenedDepth(uniforms, true) : depth;
        mesh.castShadow = true;
        shape.computeBoundingBox();
        for (const { matrix } of group) {
            const m = matrix.elements;
            surface.screening.add(m[12], m[14], RADIUS[kind] * m[5], m[13] + shape.boundingBox!.max.y * m[5], false);
        }
        result.set(kind, mesh);
    }
    return result;
}

export function tileSettlements(tiles: LandscapeTiles, meshes: Map<Site, InstancedMesh>): void {
    for (const [kind, mesh] of meshes) {
        if (kind === "cart" || kind === "logs" || kind === "casks") tiles.add(mesh, 55, null);
        else tiles.add(mesh, 0, { geometry: homestead(kind, false), minPixels: 18, range: 94 });
    }
}
