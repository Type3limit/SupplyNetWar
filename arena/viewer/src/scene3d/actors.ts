import { Matrix4, Quaternion, Vector3, DynamicDrawUsage, InstancedBufferAttribute, InstancedMesh, type Material, type Object3D } from "three";
import type { Rgb } from "./kit.js";
import type { Model, Piece, Tint } from "./parts.js";
import { Joint, PALM, Stride, type Gesture } from "./stride.js";
import type { Machinery } from "./machinery.js";
import { Pivot, type Travel } from "./motion.js";
import { Collapse } from "./ruins.js";
import type { Heights } from "./heights.js";
import type { Fall } from "./ragdoll.js";

export interface Pose {
    x: number;
    y: number;
    z: number;
    yaw: number;
    width: number;
    rise: number;
    aim: number;
    spin: number;
    fill: number;
    kick: number;
    raise: number;
    stride: number;
    gait: number;
    sway: number;
    travel: number;
    suspension: number;
    fall: number;
    rubble: Heights | null;
    fallen: Fall | null;
    gesture: Gesture | null;
    drive: Travel | null;
    pivot: Pivot | null;
    machine: Machinery | null;
}

export interface Tints {
    body: Rgb;
    team: Rgb;
    light: Rgb;
    burn: number;
}

export function pose(): Pose {
    return { x: 0, y: 0, z: 0, yaw: 0, width: 1, rise: 1, aim: 0, spin: 0, fill: 1, kick: 0, raise: 0, stride: 0, gait: 0, sway: 0, travel: 0, suspension: 0, fall: 0, rubble: null, fallen: null, gesture: null, drive: null, pivot: null, machine: null };
}

// Why: 只有绕竖轴转、横向缩放、竖向缩放三种变换，矩阵按列直接写进实例缓冲，每帧不新建对象。
function write(target: Float32Array, at: number, x: number, y: number, z: number, yaw: number, width: number, rise: number, lift: number): void {
    const c = Math.cos(yaw) * width;
    const s = Math.sin(yaw) * width;
    target[at] = c;
    target[at + 1] = 0;
    target[at + 2] = -s;
    target[at + 3] = 0;
    target[at + 4] = 0;
    target[at + 5] = rise;
    target[at + 6] = 0;
    target[at + 7] = 0;
    target[at + 8] = s;
    target[at + 9] = 0;
    target[at + 10] = c;
    target[at + 11] = 0;
    target[at + 12] = x;
    target[at + 13] = y + lift;
    target[at + 14] = z;
    target[at + 15] = 1;
}

function writeTurned(target: Float32Array, at: number, pose: Pose, pivot: readonly [number, number, number], angle: number, joint: Joint | null): void {
    const { x, y, z, yaw, width, rise } = pose;
    const c = Math.cos(yaw + (joint?.yaw ?? 0)) * width;
    const s = Math.sin(yaw + (joint?.yaw ?? 0)) * width;
    const ct = Math.cos(angle);
    const st = Math.sin(angle);
    target[at] = c * ct;
    target[at + 1] = rise * st;
    target[at + 2] = -s * ct;
    target[at + 3] = 0;
    target[at + 4] = -c * st;
    target[at + 5] = rise * ct;
    target[at + 6] = s * st;
    target[at + 7] = 0;
    target[at + 8] = s;
    target[at + 9] = 0;
    target[at + 10] = c;
    target[at + 11] = 0;
    const dx = st * pivot[1] - ct * pivot[0];
    const dy = (joint?.y ?? pivot[1]) - st * pivot[0] - ct * pivot[1];
    const f = joint?.x ?? pivot[0];
    target[at + 12] = x + Math.cos(yaw) * width * f + c * dx;
    target[at + 13] = y + rise * dy;
    target[at + 14] = z - Math.sin(yaw) * width * f - s * dx;
    target[at + 15] = 1;
}

// Why: 炮管绕耳轴抬高，后坐沿炮管自己的方向退；piece.pivot 是耳轴位置，piece.rate 是造型里炮管本来的仰角。
function writeBarrel(target: Float32Array, at: number, pose: Pose, piece: Piece): void {
    const { x, y, z, width, rise } = pose;
    const [px, py] = piece.pivot;
    const c = Math.cos(pose.yaw + pose.aim) * width;
    const s = Math.sin(pose.yaw + pose.aim) * width;
    const ce = Math.cos(pose.raise);
    const se = Math.sin(pose.raise);
    const bx = px + pose.kick * Math.cos(piece.rate);
    const by = py + pose.kick * Math.sin(piece.rate);
    const lx = px - ce * bx + se * by;
    const ly = py - se * bx - ce * by;
    target[at] = c * ce;
    target[at + 1] = rise * se;
    target[at + 2] = -s * ce;
    target[at + 3] = 0;
    target[at + 4] = -c * se;
    target[at + 5] = rise * ce;
    target[at + 6] = s * se;
    target[at + 7] = 0;
    target[at + 8] = s;
    target[at + 9] = 0;
    target[at + 10] = c;
    target[at + 11] = 0;
    target[at + 12] = x + c * lx;
    target[at + 13] = y + rise * ly;
    target[at + 14] = z - s * lx;
    target[at + 15] = 1;
}

// Why: 履带左右两侧走过的路程差出转弯半径：转弯时一侧快一侧慢，原地掉头时一侧前进一侧倒退。路程只留下不满一个节距的部分；轮距按节距取整，车头转过整圈后链节仍对得上。
function treads(target: Float32Array, at: number, pose: Pose, piece: Piece): void {
    const step = piece.rate;
    const gauge = (step * Math.round((2 * Math.PI * piece.pivot[2]) / step)) / (2 * Math.PI);
    for (const side of [0, 1]) {
        const steps = (pose.travel + (side ? gauge : -gauge) * pose.yaw) / step;
        target[at + side] = (steps - Math.round(steps)) * step;
    }
}

function paint(mesh: InstancedMesh, slot: number, tint: Tint, tints: Tints): void {
    (mesh.instanceColor!.array as Float32Array).set(tints[tint], slot * 3);
    if (tint !== "light") (mesh.geometry.getAttribute("burnt").array as Float32Array)[slot] = tints.burn;
}

class Fingers {
    private readonly axis = new Vector3(0, 1, 0);
    private readonly aim = new Vector3();
    private readonly turn = new Quaternion();
    private readonly reach = new Quaternion();
    private readonly hinge = new Vector3();
    private readonly rotation = new Matrix4();

    pose(local: Matrix4, pivot: readonly [number, number, number], gesture: Gesture | null): void {
        if (!gesture) return;
        const { wave, listen, guard, wade, signal, touch, palmDown, adjust, recover } = gesture;
        const amount = Math.max(wave, listen, guard, wade, touch, palmDown, adjust, recover, gesture.counter, gesture.urge, gesture.brush);
        if (amount <= 0) return;
        this.aim.set(0.13 + 0.9 * signal + 0.41 * touch, 1 - 0.73 * signal - wade - 1.73 * touch, -0.31 - wade);
        this.aim.lerp(this.hinge.set(-0.58 * gesture.sweepWater, -0.27 - 0.47 * gesture.sweepWater, -0.84), wade);
        this.aim.lerp(this.hinge.set(0.59, -0.089, -0.81), gesture.counter);
        this.aim.lerp(this.hinge.set(0.231, 0.87 - 1.24 * gesture.sweep, -0.81), gesture.urge);
        this.aim.lerp(this.hinge.set(-0.46, 0.125, 0.76), adjust);
        this.aim.lerp(this.hinge.set(0.63, -0.63, 0.09), recover);
        this.aim.lerp(this.hinge.set(0.81 - 0.92 * gesture.part, -0.14, -0.91), gesture.brush);
        this.aim.lerp(this.hinge.set(1, -0.06, -0.17), palmDown);
        this.aim.normalize().applyQuaternion(this.turn.setFromRotationMatrix(local).invert());
        this.reach.setFromUnitVectors(this.axis, this.aim);
        this.turn.identity().slerp(this.reach, amount);
        this.rotation.makeRotationFromQuaternion(this.turn);
        const delta = this.aim.fromArray(pivot).applyQuaternion(this.turn);
        this.rotation.setPosition(this.hinge.fromArray(pivot).sub(delta));
        local.multiply(this.rotation);
    }
}

export class Figure {
    private readonly stride = new Stride();
    private readonly fingers = new Fingers();
    private readonly torso = new Pivot();
    private readonly root = new Matrix4();
    private readonly segment = new Matrix4();
    private readonly thigh = new Vector3();

    place(where: Pose): void {
        const { x, y, z, yaw, width, rise } = where;
        this.stride.update(where.stride, where.gait, where.sway, where.gesture);
        const c = Math.cos(yaw) * width;
        const s = Math.sin(yaw) * width;
        this.root.set(c, 0, s, x, 0, rise, 0, y, -s, 0, c, z, 0, 0, 0, 1);
        if (!where.gesture) return;
        const { torso, bank, twist } = this.stride;
        this.torso.place(x + Math.cos(yaw) * torso.x * width, y + torso.y * rise, z - Math.sin(yaw) * torso.x * width, yaw, bank, 0, twist, 0);
        const g = where.gesture;
        if (g.touch + g.palmDown + g.recover <= 0) return;
        const world = this.segment.multiplyMatrices(this.torso.matrix, this.root);
        const arm = this.stride.leftArm;
        if (g.touch + g.palmDown > 0) arm.plant(world, g.target, g.touch || g.palmDown);
        else {
            const knee = this.stride.left.shin;
            this.thigh.set(knee.x * 0.84 + torso.x * 0.16, knee.y + 0.109, knee.z - 0.101).applyMatrix4(this.root);
            arm.plant(world, this.thigh, g.recover);
        }
    }

    palm(point: Vector3): void {
        point.set(...PALM).applyMatrix4(this.stride.leftArm.elbow.matrix).applyMatrix4(this.root).applyMatrix4(this.torso.matrix);
    }

    private leg(matrices: Float32Array, at: number, joint: Joint, pivot: Piece["pivot"]): void {
        const cos = Math.cos(joint.pitch);
        const sin = Math.sin(joint.pitch);
        const c = Math.cos(joint.roll);
        const s = Math.sin(joint.roll);
        const [, y, z] = pivot;
        if (joint.yaw !== 0) {
            const a = Math.cos(joint.yaw);
            const b = Math.sin(joint.yaw);
            this.segment.set(
                a * cos, -a * sin, b, joint.x + a * sin * y - b * z,
                sin, cos, 0, joint.y - cos * y,
                -b * cos, b * sin, a, joint.z + z - b * sin * y - a * z,
                0, 0, 0, 1,
            );
            this.segment.premultiply(this.root).toArray(matrices, at);
            return;
        }
        this.segment.set(
            cos, -sin * c, sin * s, joint.x + sin * (c * y - s * z),
            sin, cos * c, -cos * s, joint.y - cos * (c * y - s * z),
            0, s, c, joint.z + z - s * y - c * z,
            0, 0, 0, 1,
        );
        this.segment.premultiply(this.root).toArray(matrices, at);
    }

    write(matrices: Float32Array, at: number, piece: Piece, where: Pose): void {
        const rig = this.stride;
        const { motion, pivot } = piece;
        const right = pivot[2] > 0;
        let joint: Joint;
        switch (motion) {
            case "fingers":
                this.segment.copy(rig.leftArm.elbow.matrix);
                this.fingers.pose(this.segment, piece.pivot, where.gesture);
                this.segment.premultiply(this.root);
                if (where.gesture) this.segment.premultiply(this.torso.matrix);
                this.segment.toArray(matrices, at);
                return;
            case "shoulder":
            case "elbow":
                this.segment.multiplyMatrices(this.root, (right ? rig.rightArm : rig.leftArm)[motion].matrix);
                if (where.gesture) this.segment.premultiply(this.torso.matrix);
                this.segment.toArray(matrices, at);
                return;
            case "thigh":
            case "shin":
            case "foot":
                joint = (right ? rig.right : rig.left)[motion];
                if (joint.roll === 0 && joint.z === 0 && joint.yaw === 0) {
                    writeTurned(matrices, at, where, pivot, joint.pitch, joint);
                    return;
                }
                this.leg(matrices, at, joint, pivot);
                return;
            case "hands":
            case "torso":
            case "head":
                joint = rig[motion];
                break;
            default:
                throw new Error("未知的骨骼关节 " + motion);
        }
        writeTurned(matrices, at, where, pivot, joint.pitch, joint);
        if (where.gesture) this.torso.apply(matrices, at);
    }
}

export interface Attachment {
    x: number;
    y: number;
    z: number;
    chest: number;
}

interface Bounds {
    x0: number;
    z0: number;
    x1: number;
    z1: number;
}

export class Pool {
    meshes: InstancedMesh[] = [];
    private count = 0;
    private capacity: number;
    private readonly figure: Figure | null;
    private readonly hinge = new Joint();
    private carryPose: Matrix4 | undefined;
    private collapse: Collapse | undefined;
    private readonly hand: number;
    private readonly chest: number;
    private readonly head: number;
    private readonly gun: number;
    private readonly rest = new Matrix4();

    constructor(
        readonly model: Model,
        private materials: Record<Tint, Material>,
        private readonly parent: Object3D,
        capacity: number,
        private shadows: boolean,
        private readonly bounds: Bounds,
    ) {
        this.hand = model.pieces.findIndex(p => p.motion === "hands");
        this.chest = model.pieces.findIndex(p => p.motion === "torso");
        this.head = model.pieces.findIndex(p => p.motion === "head");
        const barrel = model.pieces.findIndex(p => p.motion === "recoil");
        this.gun = barrel < 0 ? model.pieces.findIndex(p => p.motion === "aim") : barrel;
        this.figure = this.chest >= 0 ? new Figure() : null;
        this.capacity = capacity;
        this.meshes = model.pieces.map((piece) => this.make(piece.tint, piece.geometry, capacity));
    }

    private make(tint: Tint, geometry: InstancedMesh["geometry"], capacity: number): InstancedMesh {
        const mesh = new InstancedMesh(geometry, this.materials[tint], capacity);
        mesh.instanceMatrix.setUsage(DynamicDrawUsage);
        mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(capacity * 3), 3).setUsage(DynamicDrawUsage);
        if (tint !== "light") geometry.setAttribute("burnt", new InstancedBufferAttribute(new Float32Array(capacity), 1).setUsage(DynamicDrawUsage));
        if (geometry.hasAttribute("gear")) geometry.setAttribute("run", new InstancedBufferAttribute(new Float32Array(capacity * 2), 2).setUsage(DynamicDrawUsage));
        mesh.count = 0;
        mesh.frustumCulled = false;
        mesh.castShadow = this.shadows && tint !== "light";
        mesh.receiveShadow = tint !== "light";
        this.parent.add(mesh);
        return mesh;
    }

    private grow(): void {
        const capacity = this.capacity * 2;
        this.meshes = this.meshes.map((old, index) => {
            const piece = this.model.pieces[index]!;
            const extras = ["run", "burnt"].map(name => piece.geometry.getAttribute(name));
            const mesh = this.make(piece.tint, piece.geometry, capacity);
            for (const [i, name] of ["run", "burnt"].entries()) {
                if (extras[i]) (piece.geometry.getAttribute(name).array as Float32Array).set(extras[i].array as Float32Array);
            }
            mesh.count = old.count;
            (mesh.instanceMatrix.array as Float32Array).set(old.instanceMatrix.array as Float32Array);
            (mesh.instanceColor!.array as Float32Array).set(old.instanceColor!.array as Float32Array);
            this.parent.remove(old);
            old.dispose();
            return mesh;
        });
        this.capacity = capacity;
    }

    setShadows(on: boolean): void {
        this.shadows = on;
        this.model.pieces.forEach((piece, index) => {
            this.meshes[index]!.castShadow = on && piece.tint !== "light";
        });
    }

    setMaterials(materials: Record<Tint, Material>): void {
        this.materials = materials;
        this.model.pieces.forEach((piece, index) => {
            this.meshes[index]!.material = materials[piece.tint];
        });
    }

    begin(): void {
        this.count = 0;
        for (const mesh of this.meshes) mesh.count = 0;
    }

    add(where: Pose, tints: Tints): void {
        const { x0, z0, x1, z1 } = this.bounds;
        if (where.x < x0 || where.x > x1 || where.z < z0 || where.z > z1) return;
        if (this.count === this.capacity) {
            this.grow();
        }
        this.count += 1;
        if (!where.fallen) this.figure?.place(where);
        this.model.pieces.forEach((piece, index) => {
            // 零高度会使实例法线变换除以零，泛光会把异常值扩散到整帧。
            if (piece.motion === "fill" && where.fill <= 0) return;
            const mesh = this.meshes[index]!;
            const slot = mesh.count++;
            const matrices = mesh.instanceMatrix.array as Float32Array;
            const at = slot * 16;
            switch (piece.motion) {
                case "aim":
                case "spin": {
                    const mount = piece.pivot[0] * where.width;
                    const turn = where.yaw + where[piece.motion];
                    write(matrices, at, where.x + mount * (Math.cos(where.yaw) - Math.cos(turn)), where.y, where.z - mount * (Math.sin(where.yaw) - Math.sin(turn)), turn, where.width, where.rise, 0);
                    break;
                }
                case "recoil":
                    writeBarrel(matrices, at, where, piece);
                    break;
                case "rotor":
                case "sweep": {
                    const { machine, yaw, width } = where;
                    const angle = machine ? machine[piece.motion === "rotor" ? "fan" : "sweep"] * piece.rate : 0;
                    const [px, , pz] = piece.pivot;
                    const cx = Math.cos(yaw) - Math.cos(yaw + angle);
                    const sz = Math.sin(yaw) - Math.sin(yaw + angle);
                    write(matrices, at, where.x + width * (px * cx + pz * sz), where.y, where.z + width * (pz * cx - px * sz), yaw + angle, width, where.rise, 0);
                    break;
                }
                case "lift":
                case "stroke": {
                    const lift = (where.machine?.[piece.motion] ?? 0) * piece.rate * where.rise;
                    write(matrices, at, where.x, where.y, where.z, where.yaw, where.width, where.rise, lift);
                    break;
                }
                case "dock": {
                    const travel = (where.machine?.pallet(piece.pivot[0]) ?? 0) * piece.rate * where.width;
                    write(matrices, at, where.x + travel * Math.sin(where.yaw), where.y, where.z + travel * Math.cos(where.yaw), where.yaw, where.width, where.rise, 0);
                    break;
                }
                case "door": {
                    const slide = (where.machine?.gate(piece.pivot[0]) ?? 0) * piece.rate * where.width;
                    write(matrices, at, where.x + slide * Math.cos(where.yaw), where.y, where.z - slide * Math.sin(where.yaw), where.yaw, where.width, where.rise, 0);
                    break;
                }
                case "fill":
                    write(matrices, at, where.x, where.y, where.z, where.yaw, where.width, where.rise * where.fill, where.rise * piece.pivot[1] * (1 - where.fill));
                    break;
                case "fixed":
                    write(matrices, at, where.x, where.y, where.z, where.yaw, where.width, where.rise, 0);
                    break;
                case "shoulder":
                case "elbow":
                case "fingers":
                case "hands":
                case "thigh":
                case "shin":
                case "foot":
                case "torso":
                case "head":
                    if (where.fallen) where.fallen.write(matrices, at, piece);
                    else this.figure!.write(matrices, at, piece, where);
                    break;
                case "fall":
                    (this.collapse ??= new Collapse()).write(matrices, at, piece, where);
                    break;
                case "track": {
                    write(matrices, at, where.x, where.y - where.suspension, where.z, where.yaw, where.width, where.rise, 0);
                    const run = piece.geometry.getAttribute("run");
                    if (run) treads(run.array as Float32Array, slot * 2, where, piece);
                    break;
                }
                case "flex":
                    writeTurned(matrices, at, where, piece.pivot, (where.drive?.flex ?? 0) * piece.rate, null);
                    break;
                case "roll": {
                    const [x, y, z] = piece.pivot;
                    const angle = (x > 0 && z ? where.drive?.steering ?? 0 : 0);
                    const h = this.hinge;
                    h.yaw = angle * (1 - angle * z * 0.49);
                    h.x = x;
                    h.y = y;
                    writeTurned(matrices, at, where, piece.pivot, -where.travel * piece.rate, h);
                    matrices[at + 13] = matrices[at + 13]! - where.suspension;
                    if (angle) {
                        matrices[at + 12] = matrices[at + 12]! + (Math.sin(where.yaw) - Math.sin(where.yaw + h.yaw)) * z;
                        matrices[at + 14] = matrices[at + 14]! + (Math.cos(where.yaw) - Math.cos(where.yaw + h.yaw)) * z;
                    }
                    break;
                }
            }
            where.drive?.apply(matrices, at, piece.motion === "track" || piece.motion === "roll");
            if (piece.motion === "roll") where.drive?.wheel(matrices, at, piece.pivot);
            where.pivot?.apply(matrices, at);
            paint(mesh, slot, piece.tint, tints);
        });
    }

    carry(wearer: Pool, local: Matrix4, tints: Tints): void {
        if (this.count === this.capacity) this.grow();
        const slot = this.count++;
        const chest = wearer.meshes[wearer.chest]!;
        const matrix = this.carryPose ??= new Matrix4();
        matrix.fromArray(chest.instanceMatrix.array, (chest.count - 1) * 16).multiply(local);
        for (let i = 0; i < this.meshes.length; i++) {
            const mesh = this.meshes[i]!;
            mesh.count++;
            mesh.setMatrixAt(slot, matrix);
            paint(mesh, slot, this.model.pieces[i]!.tint, tints);
        }
    }

    headPose(out: Matrix4): void {
        out.fromArray(this.meshes[this.head]!.instanceMatrix.array, (this.count - 1) * 16);
    }

    palm(point: Vector3): void {
        this.figure!.palm(point);
    }

    attachment(out: Attachment): void {
        const i = (this.count - 1) * 16;
        const hand = this.meshes[this.hand]!.instanceMatrix.array;
        const body = this.meshes[this.chest]!.instanceMatrix.array;
        const [x, y] = this.model.muzzle!;
        out.x = hand[i]! * x + hand[i + 4]! * y + hand[i + 8]! * 0.054 + hand[i + 12]!;
        out.y = hand[i + 1]! * x + hand[i + 5]! * y + hand[i + 9]! * 0.054 + hand[i + 13]!;
        out.z = hand[i + 2]! * x + hand[i + 6]! * y + hand[i + 10]! * 0.054 + hand[i + 14]!;
        out.chest = body[i + 1]! * 0.047 + body[i + 5]! * 0.716 + body[i + 13]!;
    }

    // 刚加进来的这一个的炮口在哪里。
    muzzle(out: Vector3): void {
        const mesh = this.meshes[this.gun]!;
        const [reach, lift] = this.model.muzzle!;
        out.set(reach, lift, 0).applyMatrix4(this.rest.fromArray(mesh.instanceMatrix.array, (mesh.count - 1) * 16));
    }

    commit(): void {
        for (const mesh of this.meshes) {
            mesh.visible = mesh.count > 0;
            if (mesh.count === 0) {
                continue;
            }
            mesh.instanceMatrix.clearUpdateRanges();
            mesh.instanceMatrix.addUpdateRange(0, mesh.count * 16);
            mesh.instanceMatrix.needsUpdate = true;
            mesh.instanceColor!.clearUpdateRanges();
            mesh.instanceColor!.addUpdateRange(0, mesh.count * 3);
            mesh.instanceColor!.needsUpdate = true;
            for (const name of ["run", "burnt"]) {
                const extra = mesh.geometry.getAttribute(name) as InstancedBufferAttribute | undefined;
                if (extra) extra.needsUpdate = true;
            }
        }
    }

    dispose(): void {
        for (const mesh of this.meshes) {
            this.parent.remove(mesh);
            mesh.dispose();
        }
        for (const piece of this.model.pieces) {
            piece.geometry.dispose();
        }
    }
}

// Why: 每种造型的每个部件一个实例化网格，单位和建筑再多绘制调用也不变（《引擎实现说明》8.9）。
export class Actors {
    private readonly bounds: Bounds = { x0: -Infinity, z0: -Infinity, x1: Infinity, z1: Infinity };
    private readonly pools = new Map<string, Pool>();
    private shadows: boolean;

    constructor(
        private readonly parent: Object3D,
        private materials: Record<Tint, Material>,
        shadows: boolean,
    ) {
        this.shadows = shadows;
    }

    setMaterials(materials: Record<Tint, Material>): void {
        this.materials = materials;
        for (const pool of this.pools.values()) {
            pool.setMaterials(materials);
        }
    }

    pool(key: string, make: () => Model, capacity: number): Pool {
        let pool = this.pools.get(key);
        if (pool === undefined) {
            pool = new Pool(make(), this.materials, this.parent, capacity, this.shadows, this.bounds);
            this.pools.set(key, pool);
        }
        return pool;
    }

    window(x0: number, z0: number, x1: number, z1: number): void {
        const margin = 14;
        this.bounds.x0 = x0 - margin;
        this.bounds.z0 = z0 - margin;
        this.bounds.x1 = x1 + margin;
        this.bounds.z1 = z1 + margin;
    }

    covers(x: number, z: number): boolean {
        const b = this.bounds;
        return x >= b.x0 && x <= b.x1 && z >= b.z0 && z <= b.z1;
    }

    crosses(ax: number, az: number, bx: number, bz: number): boolean {
        const b = this.bounds;
        return Math.min(ax, bx) <= b.x1 && Math.max(ax, bx) >= b.x0 && Math.min(az, bz) <= b.z1 && Math.max(az, bz) >= b.z0;
    }

    begin(): void {
        for (const pool of this.pools.values()) {
            pool.begin();
        }
    }

    commit(): void {
        for (const pool of this.pools.values()) {
            pool.commit();
        }
    }

    setShadows(on: boolean): void {
        this.shadows = on;
        for (const pool of this.pools.values()) {
            pool.setShadows(on);
        }
    }

    dispose(): void {
        for (const pool of this.pools.values()) {
            pool.dispose();
        }
        this.pools.clear();
    }
}
