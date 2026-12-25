import type { Builder } from "./kit.js";
import { Maker, P, coat, armed, type Model } from "./parts.js";
import { ANKLE, ARMS, HIP, LEG, NECK, PALM, SHOULDER } from "./stride.js";

const KNEE = HIP - LEG;
const SIDES = [-1, 1];

function leg(m: Maker, side: number, detail: boolean): void {
    const z = 0.071 * side;
    const thigh = m.joint("thigh" + side, "body", "thigh", [0, HIP, z], 0);
    const shin = m.joint("shin" + side, "body", "shin", [0, KNEE, z], 0);
    const foot = m.joint("foot" + side, "body", "foot", [0, ANKLE, z], 0);
    if (!detail) {
        coat(thigh, P.cloth).prism(0, KNEE - 0.03, z, 0.061, 0.082, LEG + 0.062, 6, 0);
        coat(shin, P.cloth).prism(0, ANKLE - 0.014, z, 0.05, 0.063, KNEE - ANKLE + 0.06, 6, 0);
        coat(foot, P.leather).block(0.029, 0, z, 0.185, 0.097, 0.105);
        return;
    }
    coat(thigh, P.cloth).loft(0, z, [
        [0.261, 0.046, 0.045, 0], [0.298, 0.064, 0.06, 0.002], [0.327, 0.059, 0.055, 0],
        [0.352, 0.074, 0.063, 0.005], [0.368, 0.064, 0.062, 0.002], [0.424, 0.079, 0.065, 0.002],
        [0.479, 0.081, 0.071, 0.001], [0.527, 0.081, 0.067, -0.006], [0.553, 0.049, 0.046, 0],
    ], 9);
    coat(thigh, P.canvas).slab(-0.006, 0.368, z * 1.86, 0.109, 0.099, 0.051, 0.016);
    coat(thigh, P.webbing).slab(-0.006, 0.435, z * 1.92, 0.116, 0.033, 0.052, 0.008);
    coat(thigh, P.loop).block(0, 0.411, z * 2.295, 0.019, 0.039, 0.006);
    coat(thigh, P.webbing).prism(0, 0.314, z, 0.066, 0.066, 0.015, 9, 0);
    coat(shin, P.cloth).loft(0, z, [
        [0.066, 0.044, 0.04, 0], [0.122, 0.049, 0.046, 0], [0.15, 0.058, 0.056, -0.006],
        [0.17, 0.05, 0.045, -0.006], [0.181, 0.062, 0.054, -0.005], [0.214, 0.066, 0.056, -0.007],
        [0.256, 0.054, 0.053, 0.003], [0.29, 0.06, 0.061, 0], [0.344, 0.04, 0.046, 0],
    ], 8);
    coat(shin, P.webbing).prism(-0.005, 0.223, z, 0.068, 0.064, 0.016, 9, 0);
    coat(shin, P.black).oval(0.043, KNEE, z, 0.04, 0.067, 0.062, 9);
    coat(shin, P.olive).slab(0.066, KNEE - 0.046, z, 0.04, 0.097, 0.093, 0.016);
    coat(shin, P.leather).prism(0, 0.067, z, 0.052, 0.056, 0.077, 9, 0);
    coat(shin, P.rim).prism(0, 0.124, z, 0.057, 0.058, 0.01, 9, 0);
    coat(foot, P.leather).loft(0, z, [
        [0.014, 0.085, 0.053, 0.036], [0.043, 0.09, 0.057, 0.036],
        [0.064, 0.08, 0.053, 0.027], [0.091, 0.052, 0.047, 0.003], [0.107, 0.045, 0.041, 0],
    ], 10);
    coat(foot, P.black).slab(0.035, 0, z, 0.185, 0.027, 0.109, 0.013);
    for (let i = 0; i < 3; i++) coat(foot, P.loop).block(0.049 + i * 0.012, 0.086 - i * 0.007, z, 0.008, 0.008, 0.062);
}

function helmet(head: Builder, detail: boolean): void {
    if (!detail) {
        coat(head, P.webbing).prism(0.072, 0.865, 0, 0.064, 0.08, 0.111, 7, 0);
        coat(head, P.olive).prism(0.063, 0.959, 0, 0.106, 0.077, 0.088, 8, 0);
        return;
    }
    coat(head, P.webbing).loft(0.065, 0, [
        [0.855, 0.055, 0.053, 0], [0.883, 0.071, 0.058, 0.017], [0.902, 0.076, 0.064, 0.018],
        [0.92, 0.084, 0.071, 0.012], [0.947, 0.079, 0.07, 0.006], [0.984, 0.072, 0.068, 0.001],
    ], 10);
    coat(head, P.skin).oval(0.133, 0.951, 0, 0.021, 0.022, 0.058, 10);
    coat(head, P.black).oval(0.138, 0.954, 0, 0.038, 0.032, 0.079, 10);
    for (const side of SIDES) {
        coat(head, P.glass).at(0.155, 0.955, side * 0.033, -side * 0.28).oval(0, 0, 0, 0.022, 0.021, 0.036, 9).pop();
        coat(head, P.black).beam([0.122, 0.949, side * 0.066], [0.02, 0.964, side * 0.074], 0.017, 5);
        coat(head, P.black).oval(0.044, 0.933, side * 0.072, 0.037, 0.048, 0.026, 8);
        coat(head, P.olive).oval(0.044, 0.937, side * 0.09, 0.031, 0.039, 0.017, 8);
        coat(head, P.rim).block(0.048, 0.931, side * 0.105, 0.023, 0.015, 0.006);
        coat(head, P.loop).beam([0.037, 0.941, side * 0.077], [0.102, 0.87, side * 0.043], 0.011, 4);
    }
    coat(head, P.black).beam([0.039, 0.923, -0.1], [0.142, 0.907, -0.071], 0.007, 4);
    head.beam([0.142, 0.907, -0.071], [0.165, 0.907, -0.027], 0.008, 4);
    head.oval(0.165, 0.907, -0.029, 0.012, 0.008, 0.019, 6);
    coat(head, P.cloth).loft(0.052, 0, [
        [0.951, 0.092, 0.085, -0.009], [0.976, 0.115, 0.095, 0.004],
        [0.998, 0.111, 0.096, 0.004], [1.033, 0.087, 0.081, 0],
        [1.05, 0.06, 0.059, 0], [1.057, 0.025, 0.029, 0.002],
    ], 14);
    coat(head, P.webbing).loft(0.052, 0, [
        [0.971, 0.114, 0.097, 0.006], [0.98, 0.119, 0.1, 0.006], [0.99, 0.116, 0.1, 0.004],
    ], 14);
    coat(head, P.black).slab(0.163, 0.976, 0, 0.023, 0.039, 0.055, 0.006);
    coat(head, P.rim).block(0.175, 0.985, 0, 0.007, 0.022, 0.031);
    coat(head, P.loop).block(0.046, 1.053, 0, 0.074, 0.008, 0.024);
    coat(head, P.black).slab(-0.053, 0.96, 0, 0.025, 0.054, 0.094, 0.009);
    coat(head, P.trim).block(-0.066, 0.976, 0, 0.006, 0.012, 0.051);
}

function pack(body: Builder, team: Builder): void {
    coat(body, P.webbing).slab(-0.106, 0.583, 0, 0.115, 0.259, 0.202, 0.033);
    coat(body, P.canvas).slab(-0.154, 0.621, 0, 0.065, 0.144, 0.184, 0.022);
    for (const side of SIDES) {
        const z = 0.066 * side;
        coat(body, P.loop).block(-0.187, 0.602, z, 0.012, 0.175, 0.016);
        coat(body, P.trim).block(-0.196, 0.685, z, 0.008, 0.019, 0.024);
        coat(body, P.canvas).slab(-0.059, 0.534, side * 0.122, 0.086, 0.099, 0.06, 0.015);
        coat(body, P.loop).block(-0.059, 0.608, side * 0.124, 0.089, 0.022, 0.063);
        coat(body, P.canvas).beam([-0.085, 0.816, z], [0.032, 0.851, z], 0.045, 5);
        body.beam([0.032, 0.851, z], [0.142, 0.736, z], 0.031, 4);
        coat(body, P.trim).block(0.099, 0.798, z, 0.021, 0.019, 0.033);
    }
    team.slab(-0.185, 0.707, 0, 0.012, 0.039, 0.097, 0.005);
    coat(body, P.pale).block(-0.193, 0.715, 0.012, 0.005, 0.022, 0.013);
    body.block(-0.193, 0.715, -0.012, 0.005, 0.022, 0.013);
}

function sleeve(part: Builder, from: readonly number[], to: readonly number[], width: number, wrist: boolean): void {
    const d = coat(part, P.cloth).along(from, to);
    part.loft(0, 0, [
        [-0.015, width * 0.72, width * 0.73, 0],
        [d * 0.09, width, width * 0.98, 0],
        [d * 0.31, width * 1.02, width * 0.94, -0.003],
        [d * 0.45, width * 0.92, width * 0.88, 0.002],
        [d * 0.56, width * 0.97, width * 0.95, -0.003],
        [d * 0.67, width * 0.81, width * 0.85, 0.003],
        [d * 0.74, width * 0.89, width * 0.86, -0.001],
        [d * 0.92, width * 0.74, width * 0.73, 0],
        [d, width * 0.66, width * 0.69, 0],
    ], 9);
    if (wrist) {
        coat(part, P.loop).prism(0, d * 0.79, 0, 0.047, 0.042, d * 0.139, 9, 0.12);
        coat(part, P.black).prism(0, d * 0.88, 0, 0.044, 0.043, 0.009, 9, 0.12);
    }
    part.pop();
}

const KNUCKLES = [0.304, 0.752, 0.035] as const;

function glove(m: Maker, palm: Builder): void {
    const hinge = KNUCKLES;
    coat(palm, P.leather).oval(...PALM, 0.044, 0.032, 0.036, 9);
    coat(palm, P.black).oval(0.276, 0.769, 0.059, 0.014, 0.028, 0.015, 6);
    const fingers = coat(m.joint("fingers", "body", "fingers", hinge, 0), P.leather);
    for (let k = 0; k < 4; k++) {
        const x = hinge[0] + (k - 1.5) * 0.017;
        const y = hinge[1] + 0.052 - (k - 1.32) ** 2 * 0.004;
        const z = hinge[2];
        coat(fingers, P.leather).beam([x, hinge[1] - 0.007, z], [x, y - 0.014, z - 0.006], 0.019, 6);
        coat(fingers, P.black).beam([x, y - 0.019, z - 0.006], [x, y, z + 0.003], 0.017, 6);
    }
}

function sleeves(m: Maker, hands: Builder, detail: boolean): void {
    for (const side of SIDES) {
        const shoulder = [SHOULDER[0], SHOULDER[1], side * 0.131] as const;
        const { elbow, wrist } = ARMS[side < 0 ? "left" : "right"];
        const body = m.joint("shoulder" + side, "body", "shoulder", shoulder, 0);
        const team = m.joint("badge" + side, "team", "shoulder", shoulder, 0);
        const forearm = m.joint("elbow" + side, "body", "elbow", elbow, 0);
        if (!detail) {
            coat(body, P.cloth).beam(shoulder, elbow, 0.109, 5);
            coat(forearm, P.cloth).beam(elbow, wrist, 0.09, 4);
            team.prism(0.027, 0.746, side * 0.138, 0.069, 0.058, 0.106, 6, 0);
            if (side < 0) {
                coat(forearm, P.leather).block(0.293, 0.719, 0.03, 0.071, 0.046, 0.062);
                coat(m.joint("fingers", "body", "fingers", KNUCKLES, 0), P.black).block(0.304, 0.748, 0.035, 0.064, 0.044, 0.024);
            }
            continue;
        }
        sleeve(body, shoulder, elbow, 0.064, false);
        sleeve(forearm, elbow, wrist, 0.054, true);
        body.oval(...shoulder, 0.071, 0.071, 0.063, 9);
        coat(forearm, P.cloth).oval(elbow[0], elbow[1], elbow[2], 0.055, 0.056, 0.054, 8);
        const slope = side > 0 ? 0.332 : 0.7;
        team.at(...shoulder, 0).tilt(slope).prism(0, -0.068, 0, 0.061, 0.069, 0.047, 10, 0).pop().pop();
        coat(body, P.webbing).at(...shoulder, 0).tilt(slope);
        body.prism(0, -0.079, 0, 0.06, 0.062, 0.011, 10, 0);
        coat(body, P.pale).block(-0.009, -0.063, side * 0.065, 0.008, 0.034, 0.004);
        body.block(0.009, -0.063, side * 0.065, 0.008, 0.034, 0.004);
        body.pop().pop();
        coat(forearm, P.webbing).oval(elbow[0] - 0.014, elbow[1] - 0.017, side * 0.184, 0.052, 0.05, 0.043, 7);
        if (side < 0) {
            glove(m, forearm);
            continue;
        }
        coat(hands, P.leather).oval(wrist[0] + 0.023, 0.748, 0.069, 0.054, 0.041, 0.044, 9);
        for (let i = 0; i < 3; i++) {
            coat(hands, P.black).oval(wrist[0] + i * 0.016, 0.757, 0.096, 0.012, 0.027, 0.012, 6);
        }
    }
}

function jacket(body: Builder, team: Builder): void {
    coat(body, P.cloth).loft(0, 0, [
        [0.469, 0.067, 0.097, -0.014], [0.528, 0.091, 0.136, -0.009], [0.577, 0.082, 0.112, 0],
        [0.663, 0.097, 0.124, 0.009], [0.738, 0.108, 0.15, 0.009], [0.795, 0.103, 0.149, 0.018],
        [0.833, 0.088, 0.133, 0.024], [0.858, 0.058, 0.073, 0.035],
    ], 12);
    coat(body, P.leather).loft(0, 0, [[0.546, 0.099, 0.142, 0], [0.579, 0.099, 0.137, 0]], 12);
    coat(body, P.loop).slab(0.101, 0.549, 0, 0.016, 0.027, 0.061, 0.005);
    coat(body, P.webbing).slab(0.089, 0.596, 0, 0.084, 0.209, 0.222, 0.024);
    coat(body, P.canvas).slab(0.126, 0.693, 0, 0.021, 0.089, 0.164, 0.007);
    for (const z of [-0.081, -0.027, 0.027, 0.081]) {
        coat(body, P.canvas).slab(0.129, 0.595, z, 0.068, 0.098, 0.051, 0.009);
        coat(body, P.loop).slab(0.142, 0.664, z, 0.055, 0.031, 0.053, 0.008);
        coat(body, P.webbing).block(0.167, 0.639, z, 0.008, 0.036, 0.016);
    }
    for (const h of [0.704, 0.721, 0.738]) coat(body, P.loop).block(0.138, h, 0, 0.007, 0.009, 0.177);
    team.block(0.14, 0.755, 0, 0.007, 0.03, 0.098);
    coat(body, P.webbing).prism(0.043, 0.823, 0, 0.095, 0.075, 0.063, 10, 0);
    coat(body, P.loop).prism(0.048, 0.854, 0, 0.092, 0.086, 0.019, 12, 0);
    pack(body, team);
}

export function infantry(detail: boolean): Model {
    return soldier(detail, false);
}

export function assault(detail: boolean): Model {
    return soldier(detail, true);
}

function soldier(detail: boolean, armored: boolean): Model {
    const m = new Maker();
    const body = m.joint("chest", "body", "torso", [0, HIP, 0], 0);
    const team = m.joint("insignia", "team", "torso", [0, HIP, 0], 0);
    const head = m.joint("head", "body", "head", NECK, 0);
    if (detail) {
        jacket(body, team);
    } else {
        coat(body, P.cloth).prism(0, 0.466, 0, 0.117, 0.14, 0.395, 6, 0);
        coat(body, P.webbing).block(-0.118, 0.585, 0, 0.117, 0.256, 0.201);
        team.block(0, 0.768, 0, 0.37, 0.055, 0.163);
    }
    head.at(...NECK, 0).scale(0.88).at(-NECK[0], -NECK[1], 0, 0);
    helmet(head, detail);
    head.pop().pop().pop();
    const hands = m.joint("hands", "body", "hands", SHOULDER, 0);
    sleeves(m, hands, detail);
    coat(hands, P.dark).beam([0.041, 0.785, 0.091], [0.527, 0.804, 0.054], 0.044, 6);
    coat(hands, P.black).slab(0.237, 0.756, 0.071, 0.263, 0.077, 0.059, 0.01);
    if (armored) {
        for (const side of SIDES) {
            coat(body, P.armor).slab(0.012, 0.776, 0.158 * side, 0.19, 0.128, 0.078, 0.025);
            coat(team, P.team).slab(0.01, 0.844, 0.158 * side, 0.14, 0.015, 0.068, 0.006);
        }
        coat(body, P.plate).slab(0.158, 0.68, 0, 0.043, 0.175, 0.24, 0.018);
        coat(hands, P.gunmetal).slab(0.399, 0.8, 0.065, 0.186, 0.095, 0.082, 0.014);
        coat(hands, P.black).prism(0.29, 0.641, 0.08, 0.06, 0.06, 0.105, 10, 0);
    }
    for (const side of SIDES) leg(m, side, detail);
    return armed(m.done(1.058, 0.74), 0.544, 0.803);
}

export function fieldKit(radio: boolean): Model {
    const m = new Maker();
    const body = m.joint("bag", "body", "torso", [0, HIP, 0], 0);
    if (radio) {
        coat(body, P.black).slab(-0.119, 0.648, -0.116, 0.059, 0.142, 0.045, 0.007);
        body.beam([-0.119, 0.768, -0.12], [-0.171, 1.11, -0.12], 0.007, 4);
        body.beam([-0.119, 0.768, -0.12], [-0.127, 0.843, -0.12], 0.014, 5);
        coat(body, P.loop).slab(-0.117, 0.647, 0.116, 0.084, 0.134, 0.054, 0.012);
        coat(body, P.webbing).block(-0.119, 0.731, 0.13, 0.082, 0.012, 0.047);
    } else {
        coat(body, P.cloth).beam([-0.136, 0.806, -0.127], [-0.136, 0.806, 0.127], 0.113, 10);
        for (const side of SIDES) {
            const z = 0.066 * side;
            coat(body, P.webbing).beam([-0.136, 0.806, z], [-0.136, 0.806, z + side * 0.022], 0.119, 10);
            coat(body, P.loop).beam([-0.136, 0.806, 0.127 * side], [-0.136, 0.806, 0.129 * side], 0.069, 10);
        }
    }
    return m.done(1.058, 0.74);
}
