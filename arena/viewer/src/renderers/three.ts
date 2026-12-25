import { isSoldier } from "../scene.js";
import {
    ACESFilmicToneMapping,
    DirectionalLight,
    Fog,
    HemisphereLight,
    InstancedMesh,
    MathUtils,
    Mesh,
    MeshBasicMaterial,
    PCFShadowMap,
    PerspectiveCamera,
    Scene as World,
    SRGBColorSpace,
    Vector3,
    WebGLRenderer,
    type Material,
    type WebGLRenderTarget,
} from "three";
import { toScreen, toWorld, type Camera, type Lens } from "../camera.js";
import { courseAt, drives } from "../course.js";
import { bit, findIndex } from "../frame.js";
import { playerColor, type Rgb as Srgb } from "../palette.js";
import { aimAngle, isLit, OUTAGE, powerOf, type Power } from "../power.js";
import { Pulses } from "../pulses.js";
import { airborneSeconds, eachRecent, pointVisible, unitRadius, visibleTo, supplyRadius, visibleUnit, type Pick, type Renderer, type RendererOptions, type View } from "../renderer.js";
import { rankOf } from "../roles.js";
import { objectiveAt, type Scene } from "../scene.js";
import { CODES, type Frame } from "../schema.js";
import { Actors, pose, type Attachment, type Pool, type Tints } from "../scene3d/actors.js";
import { Decals } from "../scene3d/decals.js";
import { DUST, GroundEffects, POWDER, SPRAY, Vapor, dragMarks, wheelMarks } from "../scene3d/trails.js";
import { landscape } from "../scene3d/environment.js";
import { Sky, skyEnvironment, skyUniforms } from "../scene3d/sky.js";
import { LandscapeTiles } from "../scene3d/tiles.js";
import { Snowfall } from "../scene3d/snowfall.js";
import { seasonOf, Surface } from "../scene3d/surface.js";
import { terrainMaterial } from "../scene3d/soil.js";
import { Timber } from "../scene3d/timber.js";
import { boulders, loadRocks, ramparts, type Rocks } from "../scene3d/cliffs.js";
import { forest, loadFlora, OUTER_FOREST_REACH, type Flora, type Forest, type Stand } from "../scene3d/flora.js";
import { hullMaterial } from "../scene3d/hull.js";
import { homeKey } from "../scene3d/rural.js";
import { settlements, tileSettlements } from "../scene3d/settlements.js";
import { CROP_REACH, cropGeometry } from "../scene3d/crops.js";
import { BRIDGE_STEPS, bridgeModel, Bridges, bridgeSite, bridgeYaw } from "../scene3d/bridges.js";
import { APPROACH, DECK, onDeck, ruleSpan, type Crossing } from "../scene3d/deck.js";
import { Airspace, Flight, layer } from "../scene3d/flight.js";
import { missile, PODS, ROTOR } from "../scene3d/gunship.js";
import { DISH_SPEED, STACKS } from "../scene3d/landmarks.js";
import { TRUNNION, TWIN } from "../scene3d/armor.js";
import { CLOUD_SECONDS, Missiles, SHATTER_SECONDS, trajectory } from "../scene3d/missiles.js";
import { Storm } from "../scene3d/storm.js";
import { groundAt, heightsOf, LEVEL, submerged, type Heights } from "../scene3d/heights.js";
import type { Rgb } from "../scene3d/kit.js";
import { Labels, type Probe } from "../scene3d/labels.js";
import { siteModel } from "../scene3d/industry.js";
import { Foundations } from "../scene3d/foundations.js";
import { Machinery } from "../scene3d/machinery.js";
import { Debris } from "../scene3d/debris.js";
import { Crash } from "../scene3d/crash.js";
import { ease, Pivot, Travel } from "../scene3d/motion.js";
import { chassisScale, TIRE, TRACKS, stepLength, wheelRoll } from "../scene3d/vehicles.js";
import { cadence, phaseAt, shoulderWidth, stature, stepRate, swayOf } from "../scene3d/stride.js";
import { ARC_FLIGHT_TICKS, ARCS, collectReactions, killFlight, REST_TICKS, SHOT_FLIGHT_TICKS } from "../scene3d/impacts.js";
import { Downed } from "../scene3d/downed.js";
import { Impulses, InfantryMotion } from "../scene3d/behavior.js";
import { Collapse, fractured } from "../scene3d/ruins.js";
import { Cinders } from "../scene3d/cinders.js";
import { FireEffects, inFrame } from "../scene3d/fire.js";
import { Gunnery, swivels, type Sight } from "../scene3d/gunnery.js";
import { Combustion } from "../scene3d/combustion.js";
import { CRAG_SIZE, loadAtlas, loadFacades, loadScans, type Atlas, type Scans } from "../scene3d/scans.js";
import { loadVolumes, type Volumes } from "../scene3d/volumes.js";
import { fieldKit } from "../scene3d/infantry.js";
import { closeModel, debrisModel, pennant, scaffoldModel, structureModel, unitModel, type Tint } from "../scene3d/models.js";
import { FrameQueue, Post } from "../scene3d/post.js";
import { Governor } from "../scene3d/quality.js";
import { Ripples, Wakes } from "../scene3d/ripples.js";
import { Ribbons } from "../scene3d/ribbons.js";
import { Clearance, FOV_Y, hitGround, onPlane, place, rayThrough, sightPitch, toCanvas, type Placement, type Viewport } from "../scene3d/rig.js";
import { BADGE, Badges, Flames, Glows, Puffs } from "../scene3d/sprites.js";
import { Flashes } from "../scene3d/flashes.js";
import { SUN, groundUniforms, gust, shadeGround, type GroundUniforms } from "../scene3d/ground.js";
import { rushes, tuftGeometry } from "../scene3d/meadow.js";
import { crystalField, updateCrystals, type Crystals } from "../scene3d/minerals.js";
import { pad, salvage } from "../scene3d/outworks.js";
import { groundProps, hubBeams, terrainMesh, waterMesh, type Props } from "../scene3d/terrain.js";

const STRUCTURE_CAPACITY = 256;
const UNIT_CAPACITY = 1024;
const SCAFFOLD_CAPACITY = 64;
const FOOTPRINT_MARGIN = 6;
const STRUCTURE_MARKER_PIXELS = 12;
const UNIT_MARKER_PIXELS = 6;
const PICK_UNIT_PIXELS = 6;
const PICK_UNIT_SCALE = 1.3;
const SPIN_PER_SECOND = 2.4;
const FLASH_TICKS = 1.5;
const IMPACT_TICKS = 3;
const WRECK_TICKS = 150;
const SINK_FROM_TICKS = 120;
const FIRE_TICKS = 22;
const BLAST_SECONDS = 1.5;
const BURN_TICKS = 80;
const CRATER_TICKS = 150;
const SHOCK_TICKS = 6;
const EMBER_TICKS = 18;
const FLAME_GAIN = 1.23;
const BLAST_TICKS = 24;
const SMOKE_TICKS = 50;
const DEBRIS_TICKS = 54;
const DEBRIS_CAPACITY = 512;
const GRAVITY = 30;

const REACTION_TICKS = 38;
const DRIVE_PIXELS = 9;
const CLOSE_PIXELS = 22;
const LAMP_LUMINANCE = 1.04;
const GLOW_GAIN = 2.4;
const TRACER_GAIN = 2.2;
const CABLE_GLOW_GAIN = 1.58;

const WHITE: Rgb = [1, 1, 1];
const DARK_LAMP: Rgb = [0.03, 0.035, 0.04];
const GHOST: Tints = { body: [0.42, 0.43, 0.45], team: [0.3, 0.31, 0.33], light: [0.03, 0.035, 0.04], burn: 0 };
const SCAFFOLD: Tints = { body: [1, 1, 1], team: [1, 1, 1], light: [1, 1, 1], burn: 0 };
const ENERGY: Srgb = [1, 0.84, 0.36];
const WARNING: Srgb = [1, 0.55, 0.12];
const DARKENED: Srgb = [0.5, 0.55, 0.7];
const CABLE_OFF: Srgb = [0.36, 0.38, 0.42];
const CABLE_BARE: Srgb = [0.1, 0.11, 0.13];
const HUB_IDLE: Rgb = [0.3, 0.36, 0.44];
const HUB_LAMP: Rgb = [1.05, 0.81, 0.47];
const LIGHT_FIRE: Srgb = [1, 0.92, 0.55];
const HEAVY_FIRE: Srgb = [1, 0.6, 0.25];
const BLAST: Srgb = [1, 0.51, 0.12];
const BLAST_CORE: Srgb = [1, 0.70, 0.28];
const SMOKE: Srgb = [0.33, 0.305, 0.275];
const SOOT: Srgb = [0.25, 0.24, 0.225];
const SHOCK: Rgb = [0.85, 0.8, 0.7];
const FIRE_LIGHT: Rgb = [1, 0.55, 0.22];
const MUZZLE_LIGHT: Rgb = [1, 0.8, 0.45];
const WIND_X = 0.6;
const WIND_Z = -0.8;
const SPARK: Srgb = [1, 0.93, 0.75];
const CHARRED: Tints = { body: [0.72, 0.68, 0.64], team: [0.34, 0.32, 0.3], light: [0.02, 0.02, 0.02], burn: 1 };
const SPLINTERED: Tints = { body: [0.9, 0.86, 0.8], team: WHITE, light: [0.02, 0.02, 0.02], burn: 0.42 };
const RUT: Rgb = [0.037, 0.025, 0.016];
const HEADLIGHT: Rgb = [1.98, 1.55, 1.12];
const CHIMNEY_SMOKE: Srgb = [0.62, 0.62, 0.6];
const DUST_SECONDS = 0.9;
const DUST_PUFFS = 5;
const UNIFORMS: readonly Rgb[] = [[1.06, 1, 0.89], [0.81, 0.91, 0.92], [1.22, 1.14, 1.03], [0.87, 0.81, 0.69], [1, 1.13, 1.17], [0.97, 0.97, 0.93]];
const WINTER_COATS: readonly Rgb[] = [[1.01, 1.04, 1.16], [0.81, 0.91, 1.08], [1.21, 1.03, 0.84], [0.81, 0.79, 0.69], [1.27, 1.53, 1.87], [0.96, 1, 0.94]];
const STEAM: Srgb = [0.84, 0.86, 0.88];
const ROCKET_SMOKE: Srgb = [0.7, 0.69, 0.67];
const BLADE: Srgb = [0.13, 0.13, 0.14];
const DANGER: Rgb = [1, 0.09, 0.04];
const GOLD: Srgb = [1, 0.78, 0.25];
const PINNED: Srgb = [0.58, 0.76, 1];
const PINCERED: Srgb = [1, 0.42, 0.2];
// 发射井里升起来的导弹，尾部离地多高。
const LAUNCH_LEVEL = 0.77;
// 防空车一次点射：几发曳光弹、每发隔几秒、每秒飞几格、飞多远自毁、整套画面留多少 tick。
const VOLLEY = { rounds: 4, gap: 0.1, pace: 170, reach: 58, ticks: 40 } as const;
const ROCKET_TICKS = 24;
const PLUNGE_TURNS = 2;
const ROTOR_STOP_SECONDS = 2.6;
const TREMOR_SECONDS = 1.6;
// 认旗插在车尾或背上：离单位中心多远、多高、多大。
const PENNANTS: Readonly<Record<string, readonly [number, number, number]>> = {
    assault: [-0.13, 0.62, 0.52],
    infantry: [-0.13, 0.62, 0.52],
    raider: [-0.74, 0.52, 0.95],
    scout: [-0.6, 0.6, 0.95],
    truck: [-0.95, 0.9, 0.95],
    heavy: [-0.72, 0.78, 1.1],
    destroyer: [-0.84, 0.56, 1.06],
    siege: [-0.92, 0.66, 1.1],
    flak: [-0.78, 0.62, 1.05],
};
const GAIT_TICKS = 4;
const DUSTY = new Set(["raider", "heavy", "siege", "destroyer", "truck", "pioneer", "flak"]);

function toLinear(color: Srgb): Rgb {
    const channel = (value: number): number => (value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4));
    return [channel(color[0]), channel(color[1]), channel(color[2])];
}

function grey(color: Rgb): Rgb {
    const luminance = 0.3 * color[0] + 0.59 * color[1] + 0.11 * color[2];
    return [(color[0] * 0.2 + luminance * 0.8) * 0.55, (color[1] * 0.2 + luminance * 0.8) * 0.55, (color[2] * 0.2 + luminance * 0.8) * 0.55];
}

// Why: 灯按队伍颜色发光，亮度统一缩放到亮过泛光的阈值，各队的灯一样亮。
function lamp(color: Rgb): Rgb {
    const lifted: Rgb = [color[0] + 0.08, color[1] + 0.08, color[2] + 0.08];
    const scale = LAMP_LUMINANCE / (0.2126 * lifted[0] + 0.7152 * lifted[1] + 0.0722 * lifted[2]);
    return [lifted[0] * scale, lifted[1] * scale, lifted[2] * scale];
}

// Why: 碎块、烟和火花的散布由事件编号算出的伪随机数决定，同一时刻每次画出来都一样。
function scatter(seed: number, k: number): number {
    let h = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(k + 0x632be5ab, 0xc2b2ae35);
    h = Math.imul(h ^ (h >>> 15), 0x27d4eb2f);
    h ^= h >>> 13;
    return (h >>> 0) / 4294967296;
}

function sagOf(length: number): number {
    return Math.min(length * 0.05, 2.5) + 0.15;
}

function facingBefore(view: View, tick: number, id: number): number {
    const units = view.frame(tick - 1)?.units;
    const index = units === undefined ? -1 : findIndex(units.id, units.rows, id);
    return units === undefined || index < 0 || !visibleTo(units.seen[index]!, units.owner[index]!, view.scene, view.perspective) ? 0 : Math.atan2(units.dir_y[index]!, units.dir_x[index]!);
}

function aimBefore(view: View, power: Power, tick: number, id: number): number {
    const structures = view.frame(tick - 1)?.structures;
    const index = structures === undefined ? -1 : findIndex(structures.id, structures.rows, id);
    return structures === undefined || index < 0 ? -Math.PI / 2 : aimAngle(structures, power, index);
}

function facingAt(frame: Frame, id: number, fx: number, fy: number, tx: number, ty: number): number {
    const units = frame.units;
    const index = findIndex(units.id, units.rows, id);
    return index < 0 ? Math.atan2(ty - fy, tx - fx) : Math.atan2(units.dir_y[index]!, units.dir_x[index]!);
}

function progressing(view: View, index: number): boolean {
    const s = view.next.structures;
    const previous = view.previous?.structures;
    const before = previous === undefined ? -1 : findIndex(previous.id, previous.rows, s.id[index]!);
    return previous === undefined || before < 0 || previous.progress[before]! < s.progress[index]!;
}

function facility(kind: string): boolean {
    return kind === "power_plant" || kind === "radar_station";
}

function health(fraction: number): readonly [number, number, number, number] {
    return fraction > 0.5 ? [0.35, 0.85, 0.4, 0.95] : fraction > 0.25 ? [0.95, 0.75, 0.2, 0.95] : [0.95, 0.3, 0.25, 0.95];
}

interface Palette {
    team: Rgb;
    grey: Rgb;
    lamp: Rgb;
    srgb: Srgb;
}

class ThreeRenderer implements Renderer {
    private readonly overlay = document.createElement("canvas");
    private readonly labels = new Labels(this.overlay);
    private readonly governor: Governor;
    private readonly world = new World();
    private readonly overlay3d = new World();
    private readonly post = new Post();
    private queue: FrameQueue | undefined;
    private readonly camera = new PerspectiveCamera();
    private readonly probe = new PerspectiveCamera();
    private readonly sun = new DirectionalLight(0xffd8a6, 6.6);
    private readonly sky = new HemisphereLight(0xa9cbff, 0x8a7355, 0.98);
    private readonly decals: Decals;
    private dustColor: Srgb = DUST;
    private readonly ripples = new Ripples(this.world);
    private readonly lines = new Ribbons(this.world, false, 3, 1, false);
    private readonly wakes = new Wakes(this.ripples, this.lines);
    private readonly cableGlow = new Ribbons(this.world, true, 4, CABLE_GLOW_GAIN, false);
    private readonly tracers = new Ribbons(this.world, true, 5, TRACER_GAIN, true);
    private readonly glows = new Glows(this.world, GLOW_GAIN);
    private readonly puffs: Puffs;
    private readonly vapor: Vapor;
    private readonly flames: Flames;
    private readonly fires: Flames;
    private foundations: Foundations | undefined;
    private readonly combustion: Combustion;
    private readonly flashes = new Flashes(this.world, this.camera);
    private readonly cinders = new Cinders(this.world);
    private readonly fire: FireEffects;
    private readonly missiles: Missiles;
    private readonly flight = new Flight();
    private readonly altitude = new Map<number, number>();
    private hover = 0;
    private readonly banner = pose();
    private readonly trace = pose();
    private readonly attitude = new Pivot();
    private readonly launch = new Vector3();
    private readonly target = new Vector3();
    private readonly nose = new Vector3();
    private readonly tail = new Vector3();
    private readonly tip = new Vector3();
    private readonly badges = new Badges(this.overlay3d);
    private readonly palettes = new Map<number, Palette>();
    private readonly where = pose();
    private readonly infantry = new InfantryMotion();
    private readonly palm = new Vector3();
    private readonly groundEffects: GroundEffects;
    private readonly downed = new Downed();
    private readonly anchors: Attachment[] = [];
    private readonly attachment = new Map<number, Attachment>();
    private readonly drive = new Travel();
    private readonly crash = new Crash();
    private readonly debris = new Debris();
    private readonly rubble = new Collapse();
    private readonly shard = pose();
    private readonly machinery = new Machinery();
    private readonly impulses = new Impulses();
    private readonly tints: Tints = { body: WHITE, team: WHITE, light: DARK_LAMP, burn: 0 };
    private readonly hubAt = new Map<string, number>();
    private readonly gunnery = new Gunnery();
    private readonly muzzles = new Map<number, Vector3>();
    private readonly barrels: Vector3[] = [];
    private readonly pulsedLamp: [number, number, number] = [0, 0, 0];
    private renderer: WebGLRenderer | undefined;
    private scene: Scene | undefined;
    private heights: Heights | undefined;
    private uniforms: GroundUniforms | undefined;
    private actors: Actors | undefined;
    private crystals: Crystals | undefined;
    private hubs: InstancedMesh | undefined;
    private scenery: Props | undefined;
    private skyDome: Sky | undefined;
    private snow: Snowfall | undefined;
    private soils: { detailed: Material; crags: Material; simple: Material } | undefined;
    private crags: Stand[] = [];
    private outer: Mesh | undefined;
    private trees: Forest | undefined;
    private timber: Timber | undefined;
    private hulls: { detailed: Record<Tint, Material>; simple: Record<Tint, Material> } | undefined;
    private environment: WebGLRenderTarget | undefined;
    private terrain: Mesh | undefined;
    private surface: Surface | undefined;
    private bridges: Bridges | undefined;
    private airspace: Airspace | undefined;
    private storm: Storm | undefined;
    private tiles: LandscapeTiles | undefined;
    private pulseTrack: Pulses | undefined;
    private placement: Placement | undefined;
    private clearance: Clearance | undefined;
    private readonly optics: Lens = { cinematic: false, bearing: 0, elevation: 0, rise: 0 };
    private last: View | undefined;
    private readonly drawn = { x: 0, y: 0, span: 0, supply: false, network: false };
    private readonly invalidate = (): void => { this.drawn.span = 0; };
    private tops = new Float32Array(0);
    private fogKey = "";
    private width = 1;
    private height = 1;
    private ratio = 1;
    private pixelScale = 1;
    private renderScale = 0;

    constructor(options: RendererOptions, private readonly scans: Scans | undefined, private readonly facades: Scans | undefined, private readonly outcrop: Atlas | undefined,
        private readonly flora: Flora, private readonly rocks: Rocks, private readonly volumes: Volumes) {
        this.governor = new Governor(options.quality);
        this.puffs = new Puffs(this.post.air, volumes.puff);
        this.vapor = new Vapor(this.puffs);
        this.flames = new Flames(this.post.air, volumes.blast, FLAME_GAIN, false);
        this.fires = new Flames(this.post.air, volumes.flame, FLAME_GAIN, true);
        this.combustion = new Combustion(this.post.air, volumes.blast);
        this.fire = new FireEffects(this.cinders, this.puffs, this.flames, this.fires, this.glows, this.flashes);
        this.missiles = new Missiles(this.puffs, this.flames, this.glows, this.flashes);
        this.decals = new Decals(this.governor.settings.decalSize);
        this.groundEffects = new GroundEffects(this.decals, this.wakes, this.lines, this.puffs);
    }

    mount(host: HTMLElement, scene: Scene): void {
        const renderer = new WebGLRenderer({ antialias: false, powerPreference: "high-performance" });
        this.renderer = renderer;
        this.queue = new FrameQueue(renderer);
        renderer.domElement.className = "renderer";
        renderer.domElement.addEventListener("webglcontextrestored", this.invalidate);
        this.overlay.className = "renderer overlay";
        host.append(renderer.domElement, this.overlay);
        renderer.outputColorSpace = SRGBColorSpace;
        renderer.toneMapping = ACESFilmicToneMapping;
        renderer.shadowMap.type = PCFShadowMap;
        this.scene = scene;
        this.pulseTrack = new Pulses(scene);
        const base = heightsOf(scene);
        this.surface = new Surface(scene, base);
        const heights = this.surface.heights;
        this.heights = heights;
        this.foundations = new Foundations(scene.map.side);
        const uniforms = groundUniforms(scene.map.side, this.surface, this.foundations.map);
        this.uniforms = uniforms;
        uniforms.decalMap.value = this.decals.target.texture;
        uniforms.bedMap.value = this.decals.pressure.bed;
        uniforms.bendMap.value = this.decals.pressure.map;
        uniforms.bendRect.value = this.decals.pressure.rect;
        renderer.domElement.dataset.season = this.surface.season;
        renderer.toneMappingExposure = uniforms.winter.value ? 0.8 : 1.12;
        const sky = skyUniforms(SUN, uniforms.time, uniforms.winter.value);
        this.world.background = sky.skyHorizon.value;
        this.world.fog = new Fog(sky.skyHorizon.value, 100, 1000);
        if (uniforms.winter.value) {
            this.sun.color.setHex(0xffe4c6);
            this.sun.intensity = 6.4;
            this.sky.color.setHex(0x86adff);
            this.sky.groundColor.setHex(0x8a9bb8);
            this.sky.intensity = 0.72;
            this.dustColor = POWDER;
            this.snow = new Snowfall(uniforms);
            this.world.add(this.snow.mesh);
        }
        this.post.air.daylight.sunTone.value.copy(this.sun.color).multiplyScalar(this.sun.intensity / Math.PI);
        this.post.air.daylight.skyTone.value.copy(this.sky.color).multiplyScalar(this.sky.intensity / Math.PI);
        this.storm = new Storm(this.world, this.sun, this.sky, sky, this.post.air);
        this.skyDome = new Sky(sky);
        this.world.add(this.skyDome.mesh);
        this.soils = {
            detailed: terrainMaterial(uniforms, this.scans, undefined),
            crags: terrainMaterial(uniforms, this.scans, this.outcrop),
            simple: terrainMaterial(uniforms, undefined, undefined),
        };
        this.terrain = terrainMesh(scene, heights, this.soils.detailed);
        this.outer = landscape(heights, this.soils.detailed);
        this.world.add(this.terrain, this.outer);
        this.world.add(waterMesh(heights, this.surface, uniforms, sky));
        this.bridges = new Bridges(this.world, uniforms, this.facades);
        // 旧规则里没有桥，浅滩上的桥只是装饰，一直立着。
        if (scene.rules.map.bridges === undefined) for (const span of heights.bridges) this.bridges.show(span, false);
        this.crystals = crystalField(scene, heights, uniforms);
        this.world.add(this.crystals.mesh);
        this.crags = boulders(this.rocks.crags, this.soils.crags, ramparts(heights, this.rocks.crags.length));
        this.scenery = groundProps(scene, heights, uniforms, this.soils.detailed, this.surface, this.rocks.stones);
        this.world.add(...this.crags.concat(this.scenery.rocks).map(stand => stand.mesh), this.scenery.tufts, this.scenery.herbs, this.scenery.reeds, this.scenery.crops);
        this.trees = forest(heights, uniforms, this.flora, this.surface.trees, this.surface.scrub);
        this.world.add(...this.trees.stands.map(stand => stand.mesh), ...this.trees.bushes);
        if (scene.rules.structures.tree) this.timber = new Timber(this.world, this.trees, uniforms.winter.value, 1024);
        this.clearance = new Clearance(heights.side, OUTER_FOREST_REACH, this.crags.concat(this.scenery.rocks).map(stand => stand.mesh));
        for (const { mesh } of this.trees.stands) this.clearance.include(mesh, heights);
        this.tiles = new LandscapeTiles(this.terrain, this.outer);
        const houses = settlements(heights, this.surface, uniforms, this.facades);
        for (const mesh of houses.values()) this.world.add(mesh);
        tileSettlements(this.tiles, houses);
        for (const { mesh, distant } of this.crags) this.tiles.add(mesh, 0, { geometry: distant, minPixels: 13, range: 118 });
        for (const { mesh, distant } of this.scenery.rocks) this.tiles.add(mesh, 0, { geometry: distant, minPixels: 28, range: 68 });
        for (const { mesh, distant } of this.trees.stands) this.tiles.add(mesh, 0, { geometry: distant, minPixels: 13, range: 118 });
        for (const mesh of this.trees.bushes) this.tiles.add(mesh, 0, null);
        this.tiles.add(this.scenery.tufts, 108, { geometry: tuftGeometry(false), minPixels: 56, range: 52 });
        this.tiles.add(this.scenery.herbs, 47, null);
        this.tiles.add(this.scenery.crops, CROP_REACH, { geometry: cropGeometry(uniforms.winter.value, false), minPixels: 78, range: 18 });
        this.tiles.add(this.scenery.reeds, 92, { geometry: rushes(false), minPixels: 61, range: 27 });
        this.hubs = hubBeams(scene, heights, uniforms);
        this.world.add(this.hubs);
        scene.map.hubs.forEach((hub, index) => this.hubAt.set(`${hub.x},${hub.y}`, index));
        this.sun.shadow.bias = -0.0004;
        this.world.add(this.sun, this.sun.target, this.sky);
        const glowing = new MeshBasicMaterial({ vertexColors: true });
        shadeGround(glowing, uniforms, { decals: false, detail: false });
        const detailed = hullMaterial(uniforms, this.facades, false);
        const simple = hullMaterial(uniforms, undefined, true);
        this.hulls = { detailed: { body: detailed, team: detailed, light: glowing }, simple: { body: simple, team: simple, light: glowing } };
        const actors = this.actors = new Actors(this.world, this.hulls.detailed, this.governor.settings.shadowMap > 0);
        this.airspace = new Airspace(heights, (kind) => this.structurePool(actors, scene, kind).model.height);
        // 建筑切割只在场景初始化时进行，避免倒塌瞬间集中生成切面。
        const guises = new Set([...this.surface.rural.homes.values()].map(({ x, z }) => this.guise("house", x, z)));
        // 这局规则里没有的建筑和打不坏的中立设施都不会塌。
        const { structures } = scene.rules;
        const fragile = scene.structure_kinds.filter((kind) => structures[kind] !== undefined && !facility(kind));
        for (const kind of new Set([...fragile, ...guises])) {
            const building = this.structurePool(this.actors, scene, kind);
            this.actors.pool("ruin:" + kind, () => fractured(kind === "bridge" ? bridgeModel(true) : building.model), 12);
        }
        this.environment = skyEnvironment(renderer, sky);
        this.world.environment = this.environment.texture;
        this.applyTier();
        if (!this.governor.settings.bloom) return;
        // 预编译暂不可见的烟火等材质，使用与播放时一致的线性离屏目标，避免首次出现时阻塞绘制。
        const prior = renderer.getRenderTarget();
        try {
            renderer.setRenderTarget(this.post.air.buffer);
            renderer.compile(this.post.air, this.camera);
            renderer.compile(this.world, this.camera);
        } finally {
            renderer.setRenderTarget(prior);
        }
        renderer.compile(this.overlay3d, this.camera);
    }

    private applyTier(): void {
        this.invalidate();
        const renderer = this.renderer;
        if (renderer === undefined) {
            return;
        }
        const settings = this.governor.settings;
        renderer.setPixelRatio(Math.min(this.ratio, settings.maxRatio));
        renderer.setSize(this.width, this.height, false);
        const shadows = settings.shadowMap > 0;
        renderer.shadowMap.enabled = shadows;
        this.sun.castShadow = shadows;
        if (shadows && this.sun.shadow.mapSize.x !== settings.shadowMap) {
            this.sun.shadow.mapSize.set(settings.shadowMap, settings.shadowMap);
            this.sun.shadow.map?.dispose();
            this.sun.shadow.map = null;
        }
        this.actors?.setShadows(shadows);
        if (this.hulls !== undefined) {
            this.actors?.setMaterials(settings.detail ? this.hulls.detailed : this.hulls.simple);
        }
        if (this.terrain !== undefined && this.outer !== undefined && this.soils !== undefined) {
            this.terrain.castShadow = shadows;
            this.terrain.material = settings.detail ? this.soils.detailed : this.soils.simple;
            this.outer.material = this.terrain.material;
        }
        if (this.crystals !== undefined) {
            this.crystals.mesh.castShadow = shadows;
        }
        if (this.scenery !== undefined && this.soils !== undefined) {
            for (const { mesh } of this.crags.concat(this.scenery.rocks)) mesh.castShadow = shadows;
            for (const { mesh } of this.crags) mesh.material = settings.detail ? this.soils.crags : this.soils.simple;
            for (const { mesh } of this.scenery.rocks) mesh.material = settings.detail ? this.soils.detailed : this.soils.simple;
            this.scenery.tufts.visible = settings.grass;
        }
        this.flashes.setEnabled(settings.detail);
        this.renderScale = 0;
        if (this.trees !== undefined) {
            for (const mesh of [...this.trees.stands.map(stand => stand.mesh), ...this.trees.bushes]) mesh.castShadow = shadows;
            for (const mesh of this.trees.bushes) mesh.visible = settings.grass;
        }
        this.decals.resize(settings.decalSize);
        renderer.domElement.dataset.quality = this.governor.tier;
        renderer.domElement.dataset.terrain = settings.detail && this.scans ? "scans" : "procedural";
        renderer.domElement.dataset.bloom = settings.bloom ? "on" : "off";
    }

    resize(width: number, height: number, ratio: number): void {
        this.width = width;
        this.height = height;
        this.ratio = ratio;
        this.labels.resize(width, height, ratio);
        for (const layer of [this.lines, this.cableGlow, this.tracers]) {
            layer.resize(width, height);
        }
        this.badges.resize(width, height);
        this.applyTier();
    }

    private viewport(): Viewport {
        return { width: this.width, height: this.height };
    }

    private paletteOf(scene: Scene, owner: number): Palette {
        let palette = this.palettes.get(owner);
        if (palette === undefined) {
            const srgb = playerColor(scene, owner);
            const team = toLinear(srgb);
            palette = { team, grey: grey(team), lamp: lamp(team), srgb };
            this.palettes.set(owner, palette);
        }
        return palette;
    }

    // 民居有三种样子，都朝着村里的街（scene3d/rural.ts）；其余建筑只有一种。
    private guise(kind: string, x: number, z: number): string {
        const site = kind === "house" ? this.surface?.rural.homes.get(homeKey(x, z))?.site : undefined;
        return site === undefined || site === "cottage" ? kind : `${kind}/${site}`;
    }

    private facing(kind: string, x: number, z: number): number {
        return kind === "house" ? this.surface?.rural.homes.get(homeKey(x, z))?.yaw ?? 0 : 0;
    }

    private structurePool(actors: Actors, scene: Scene, kind: string): Pool {
        return actors.pool(`s:${kind}`, () => structureModel(kind, scene.rules.structures[kind]?.size ?? 4), kind === "tree" ? 1024 : STRUCTURE_CAPACITY);
    }

    private unitPool(actors: Actors, scene: Scene, kind: string): Pool {
        return actors.pool(`u:${kind}`, () => unitModel(kind, scene), UNIT_CAPACITY);
    }

    // Why: 视野里地面的范围取画布四角在参考平面上的点，阴影和地面贴图都只覆盖这一块，远近缩放时精度跟着变。
    private footprint(placement: Placement, side: number): [number, number, number, number] {
        const viewport = this.viewport();
        const corners = [
            [0, 0],
            [this.width, 0],
            [this.width, this.height],
            [0, this.height],
        ].map(([px, py]) => {
            if (!this.optics.cinematic) return onPlane(this.camera, viewport, px!, py!, placement.focus.y);
            const { origin, direction } = rayThrough(this.camera, viewport, px!, py!);
            const far = (this.world.fog as Fog).far * 1.25;
            const t = (origin.y + 1) / Math.max(0.001, -direction.y);
            return origin.addScaledVector(direction, Math.min(t, far));
        });
        const clampX = (value: number): number => MathUtils.clamp(value, -FOOTPRINT_MARGIN, side + FOOTPRINT_MARGIN);
        const x0 = clampX(Math.min(...corners.map((point) => point.x)) - FOOTPRINT_MARGIN);
        const x1 = clampX(Math.max(...corners.map((point) => point.x)) + FOOTPRINT_MARGIN);
        const z0 = clampX(Math.min(...corners.map((point) => point.z)) - FOOTPRINT_MARGIN);
        const z1 = clampX(Math.max(...corners.map((point) => point.z)) + FOOTPRINT_MARGIN);
        return [x0, z0, Math.max(x1, x0 + 1), Math.max(z1, z0 + 1)];
    }

    // Why: 阴影范围按 2 的 1/4 次幂分档、中心对齐阴影贴图的像素，镜头平移和缩放时阴影边缘不闪。不画阴影的档位也照样摆放太阳，光照方向和其他档位相同。
    private fitShadow(x0: number, z0: number, x1: number, z1: number): void {
        const size = Math.max(this.governor.settings.shadowMap, 1);
        const reach = Math.pow(2, Math.ceil(Math.log2(Math.hypot(x1 - x0, z1 - z0) / 2) * 4) / 4);
        const texel = (reach * 2) / size;
        const cx = Math.round((x0 + x1) / 2 / texel) * texel;
        const cz = Math.round((z0 + z1) / 2 / texel) * texel;
        const distance = reach * 2 + 40;
        this.sun.target.position.set(cx, 0, cz);
        this.sun.position.set(cx + SUN.x * distance, SUN.y * distance, cz + SUN.z * distance);
        const shadow = this.sun.shadow.camera;
        shadow.left = -reach;
        shadow.right = reach;
        shadow.top = reach;
        shadow.bottom = -reach;
        shadow.near = 1;
        shadow.far = distance + reach * 2 + 20;
        shadow.updateProjectionMatrix();
        this.sun.shadow.normalBias = texel * 1.2;
        this.sun.target.updateMatrixWorld();
    }

    private updateFog(view: View, scene: Scene, uniforms: GroundUniforms): void {
        uniforms.fowOn.value = view.perspective === 0 ? 0 : 1;
        const key = `${view.perspective}:${view.tick}`;
        if (view.perspective === 0 || key === this.fogKey) {
            return;
        }
        this.fogKey = key;
        const side = scene.map.side;
        const perRow = scene.map.words_per_row * 2;
        const visible = view.next.visible.word;
        const explored = view.explored;
        const texture = uniforms.fowMap.value;
        const pixels = texture.image.data as Uint8Array;
        for (let j = 0; j < side; j += 1) {
            for (let w = 0; w < perRow; w += 1) {
                const seen = visible[j * perRow + w] ?? 0;
                const known = explored[j * perRow + w] ?? 0;
                const base = j * side + w * 32;
                const limit = Math.min(32, side - w * 32);
                for (let b = 0; b < limit; b += 1) {
                    pixels[base + b] = (seen >>> b) & 1 ? 255 : (known >>> b) & 1 ? 110 : 0;
                }
            }
        }
        texture.needsUpdate = true;
    }

    private pixelsAt(x: number, y: number, z: number, cells: number): number {
        const position = this.camera.position;
        const distance = Math.hypot(x - position.x, y - position.y, z - position.z);
        return (cells * this.pixelScale) / Math.max(distance, 1e-3);
    }

    // Why: 桥能炸能修（规则 5.5）。能走的桥面只算此刻立着的桥，单位、车辙和点选都按它取高度；桥塌了露出河水和两头的残桩。
    private spans(view: View, scene: Scene, heights: Heights): void {
        const { cell, bridges: sites } = scene.map;
        const bridge = scene.structure_kinds.indexOf("bridge");
        const { structures: s, ghosts: g } = view.next;
        const standing: Crossing[] = [];
        for (let i = 0; i < s.rows; i += 1) {
            if (s.kind[i] !== bridge || (s.state[i]! & CODES.structure_state.built) === 0 || !visibleTo(s.seen[i]!, s.owner[i]!, scene, view.perspective)) continue;
            standing.push(ruleSpan(s.x[i]! / cell, s.y[i]! / cell, s.deck[i]!));
        }
        for (let i = 0; i < g.rows; i += 1) {
            if (g.kind[i] === bridge && g.built[i] !== 0) standing.push(ruleSpan(g.x[i]! / cell, g.y[i]! / cell, g.deck[i]!));
        }
        const lost = sites.map(({ x, y, deck }) => ruleSpan(x / cell, y / cell, deck)).filter((span) => !standing.some(({ x, z }) => x === span.x && z === span.z));
        // Why: 哪里有桥在开局时就公开，还没探明的桥位按完好的画。
        const known = ({ x, z }: Crossing): boolean => view.perspective === 0 || pointVisible(view, x * cell, z * cell)
            || bit(view.explored, scene.map.words_per_row, Math.floor(x), Math.floor(z));
        this.bridges!.begin();
        for (const span of lost) {
            if (known(span)) this.bridges!.show(span, true);
            else standing.push(span);
        }
        for (const span of standing) this.bridges!.show(span, false);
        heights.bridges = standing;
    }

    private structures(view: View, scene: Scene, heights: Heights, actors: Actors, power: Power): void {
        const s = view.next.structures;
        const cell = scene.map.cell;
        const seconds = view.time / scene.ticksPerSecond;
        const scaffold = actors.pool("scaffold", scaffoldModel, SCAFFOLD_CAPACITY);
        const where = this.where;
        const tints = this.tints;
        if (this.tops.length < s.rows) {
            this.tops = new Float32Array(s.rows * 2);
        }
        for (let index = 0; index < s.rows; index += 1) {
            this.tops[index] = 0;
            if (!visibleTo(s.seen[index]!, s.owner[index]!, scene, view.perspective)) {
                continue;
            }
            const x = s.x[index]! / cell;
            const z = s.y[index]! / cell;
            if (!actors.covers(x, z)) continue;
            const kind = scene.structure_kinds[s.kind[index]!] ?? "";
            const spec = scene.rules.structures[kind];
            const state = s.state[index]!;
            const built = (state & CODES.structure_state.built) !== 0;
            const bridge = kind === "bridge";
            const step = Math.min(Math.floor(s.progress[index]! * BRIDGE_STEPS / 1000), BRIDGE_STEPS - 1);
            const pool = bridge && !built ? actors.pool("bridge:" + step, () => bridgeSite(step), 8) : this.structurePool(actors, scene, this.guise(kind, x, z));
            const neutral = facility(kind);
            const lit = neutral ? s.holder[index] !== 0 : isLit(view, power, index);
            const palette = this.paletteOf(scene, neutral ? s.holder[index]! : s.owner[index]!);
            const y = bridge ? LEVEL.river : groundAt(heights, x, z) - 0.04;
            const size = (s.half[index]! * 2) / cell;
            where.x = x;
            where.y = y;
            where.z = z;
            where.yaw = bridge ? bridgeYaw(s.deck[index]!) : this.facing(kind, x, z);
            where.width = 1;
            where.rise = built || bridge ? 1 : 0.08 + 0.92 * (s.progress[index]! / 1000);
            const id = s.id[index]!;
            const armed = pool.model.muzzle !== undefined && built;
            const visible = this.pixelsAt(x, y, z, size);
            const bearing = aimAngle(s, power, index);
            if (armed) this.gunnery.aim(view, id, kind, s.x[index]!, s.y[index]!, bearing, power);
            where.aim = -(armed ? this.gunnery.turn : bearing);
            where.raise = armed ? this.gunnery.raise : 0;
            const active = (state & CODES.structure_state.working) !== 0;
            const landmark = kind === "tree" || kind === "house" || kind === "fort" || kind === "supply_station" || kind === "watchtower" || bridge;
            const site = !landmark && built && this.governor.settings.detail && visible > 83
                && inFrame(this.camera, x, y, z, 3.5 * size);
            const silo = built && kind === "silo";
            if (site || silo || (built && (kind === "extractor" || kind === "hubstation"))) {
                this.machinery.update(view, index, kind, lit);
                if (silo) this.arming(view, index);
                where.machine = this.machinery;
            }
            where.spin = kind === "radar_station" ? seconds * DISH_SPEED + id : where.machine?.spin ?? (active ? seconds * SPIN_PER_SECOND : 0);
            where.kick = armed ? this.gunnery.kick(id, kind) : 0;
            where.stride = 0;
            where.gait = 0;
            where.sway = 0;
            where.travel = 0;
            where.suspension = 0;
            where.fill = silo ? s.arm[index]! / 1000 : spec?.charge_max === undefined ? 1 : Math.min(s.charge[index]! / Math.max(spec.charge_max, 1), 1);
            tints.body = WHITE;
            tints.team = built && !lit && !landmark && kind !== "wall" ? palette.grey : palette.team;
            tints.light = lit ? this.lampAt(palette.lamp, kind, id, seconds) : DARK_LAMP;
            const tree = kind === "tree" && built && this.timber?.add(id, x, y, z, this.pixelsAt(x, y, z, 1), 1, 0, heights);
            // 立着的桥在 spans 里画。
            if (!tree && !(bridge && built)) pool.add(where, tints);
            if (armed) this.aimed(pool, id);
            if (!landmark) this.foundations?.support(actors, heights, where, tints, kind, size);
            if (site) {
                actors.pool("site:" + kind, () => siteModel(kind), 32).add(where, tints);
                this.siteEffects(id, kind, x, y, z, seconds, active && lit);
            }
            where.machine = null;
            const top = pool.model.height * where.rise;
            this.tops[index] = top;
            if (built && this.governor.settings.detail && s.hp[index]! < 0.58 * s.hp_max[index]! && visible > 25) {
                const a = bridge ? (id % 2) * Math.PI - where.yaw : scatter(id, 193) * 6.283;
                const dx = Math.cos(a) * size * 0.32;
                const dz = Math.sin(a) * size * 0.32;
                const lift = bridge ? DECK - LEVEL.river + 0.1 : top * (0.31 + 0.19 * scatter(id, 190));
                this.fire.damage(id, x + dx, y + lift, z + dz, bridge ? 1.1 : Math.min(2.1, size * 0.31), lift, 1 - s.hp[index]! / (0.58 * s.hp_max[index]!), seconds);
            }
            if (kind === "power_plant" && lit) {
                for (const [k, [dx, dy, dz]] of STACKS.entries()) this.steam(id * 3 + k, x + dx, y + dy, z + dz, dy, seconds);
            }
            if (kind === "relay" && lit) this.storm?.arcs(id, x, y + top, z, 1.5, this.cableGlow, this.glows);
            if (built && kind === "factory" && s.training[index] !== CODES.no_training) {
                const unit = (spec?.size ?? 4) / 6;
                this.chimney(id, x + 2.3 * unit, y + 3.8, z - 2.2 * unit, seconds);
            }
            if (!built) {
                if (!bridge) {
                    where.width = size;
                    where.rise = pool.model.height * 1.04;
                    where.fill = 1;
                    scaffold.add(where, SCAFFOLD);
                }
                if (progressing(view, index)) {
                    this.sparks(id, x, y, z, size, top, view.time);
                }
            }
            if (kind === "tree" && s.hp[index] === s.hp_max[index] && id !== view.selected) continue;
            if (!landmark) this.decals.foot(x, z, size * 0.82, true);
            if (!this.optics.cinematic) this.overhead(view, scene, index, x, y, z, size, top, palette);
        }
    }

    // Why: 充能进度双方都看得见（规则 5.10）：充到三成时井盖滑开，过半后导弹升出井口；发射后井盖再开一会儿才合上，下一枚沉在井底。
    private arming(view: View, index: number): void {
        const s = view.next.structures;
        const { strikes } = view.next;
        const arm = s.arm[index]! / 1000;
        let opening = ease((arm - 0.3) / 0.06);
        for (let i = 0; i < strikes.rows; i += 1) {
            if (strikes.from_x[i] !== s.x[index] || strikes.from_y[i] !== s.y[index]) continue;
            opening = Math.max(opening, 1 - ease((airborneSeconds(view, i) - 3) / 1.6));
        }
        this.machinery.opening = opening;
        this.machinery.lift = ease((arm - 0.5) / 0.5) - 0.5 * (1 - ease(arm / 0.3));
    }

    // 冷却塔口涌出的水汽，占领以后才有。
    private steam(seed: number, x: number, y: number, z: number, lift: number, seconds: number): void {
        for (let k = 0; k < 11; k += 1) {
            const p = (seconds * 0.17 + k / 11 + 0.06 * scatter(seed, k)) % 1;
            const turn = scatter(seed, k + 20) * 6.283 + p * 2;
            const rise = 5.8 * p;
            const carry = 3.4 * p * p;
            this.puffs.add(x + 0.5 * Math.cos(turn) * (0.4 + p) + WIND_X * carry, y + rise, z + 0.5 * Math.sin(turn) * (0.4 + p) + WIND_Z * carry,
                0.85 + 1.75 * p, STEAM, 0.62 * (1 - p) * Math.min(p * 7, 1), scatter(seed, k + 40), p * 1.4, 0, lift + rise);
        }
    }

    private siteEffects(id: number, kind: string, x: number, y: number, z: number, time: number, active: boolean): void {
        if (!active || !inFrame(this.camera, x, y, z, 8)) return;
        const { welding, stroke, lift, fan } = this.machinery;
        if (kind === "factory" && welding > 0.03) {
            const side = Math.sin(2.84 * time) > 0 ? 1 : -1;
            const dx = x + 1.42 * side + 0.56 * Math.sin(3.08 * time);
            const dz = z + 2.82;
            this.glows.add(dx, y + 1.44, dz, 0.59, [0.68, 0.87, 1], welding);
            this.flashes.add(dx, y + 0.83, dz, welding * 0.18, [0.37, 0.68, 1]);
            for (let k = 0; k < 11; k++) {
                const age = (time * (2.3 + scatter(id, 134 + k)) + scatter(id, 405 + k)) % 1;
                const speed = scatter(id, 217 + k) - 0.5;
                const px = dx + age * speed * 0.87;
                const py = y + 1.44 - 1.29 * age * age;
                this.cinders.add(px, py, dz + age * 0.35, speed * 0.05, -0.126 * age, 0.016, 0.0084, 1 - age, welding * (1 - age), speed + 0.5);
            }
        }
        if (kind === "extractor" || kind === "core") {
            const core = kind === "core";
            const phase = core ? lift : stroke;
            const force = 1 - MathUtils.smoothstep(phase, 0.031, 0.41);
            if (force <= 0) return;
            for (let k = 0; k < 4; k++) {
                const u = (time * 0.85 + 0.25 * k + scatter(id, 765)) % 1;
                const px = x + (core ? 1.69 : -1.19) + u * 0.55;
                const py = y + (core ? 2.14 : 2.04) + u * 0.84;
                const pz = z + (core ? 1.39 : -1.28) - u * 0.79;
                this.puffs.add(px, py, pz, 0.21 + 0.54 * u, CHIMNEY_SMOKE, force * 0.29 * Math.sin(u * Math.PI), scatter(id, k + 179), u, 0, 1);
            }
        }
        if (kind === "relay" || kind === "outpost") {
            const beacon = 0.59 + 0.41 * Math.sin(2 * fan);
            this.glows.add(x + (kind === "relay" ? 0 : 0.5), y + (kind === "relay" ? 6.62 : 4.13), z + (kind === "relay" ? 0 : 0.5), 0.296, WARNING, beacon * 0.55);
        }
    }

    // Why: 核心的灯随时间缓慢明暗，中继塔的灯每隔一段时间闪一下；相位由显示时刻和建筑编号决定。
    private lampAt(lamp: Rgb, kind: string, id: number, seconds: number): Rgb {
        const pulse = kind === "core" ? 1 + 0.22 * Math.sin(seconds * 2.2) : kind === "relay" ? 1 + 0.6 * Math.pow(Math.max(Math.sin(seconds * 2.1 + id * 1.3), 0), 12) : 1;
        if (pulse === 1) {
            return lamp;
        }
        const target = this.pulsedLamp;
        target[0] = lamp[0] * pulse;
        target[1] = lamp[1] * pulse;
        target[2] = lamp[2] * pulse;
        return target;
    }

    // Why: 训练单位时兵工厂的烟囱冒烟，烟往上升、朝爆炸烟的同一方向飘。
    private chimney(id: number, x: number, y: number, z: number, seconds: number): void {
        for (let k = 0; k < 4; k += 1) {
            const p = (seconds * 0.45 + k / 4 + scatter(id, k) * 0.1) % 1;
            const carry = 1.4 * p;
            this.puffs.add(x + WIND_X * carry, y + 0.2 + 1.6 * p, z + WIND_Z * carry, 0.3 + 0.55 * p, CHIMNEY_SMOKE, 0.34 * (1 - p) * Math.min(p * 6, 1), scatter(id, k + 9), p * 2, 0, 0.2 + 1.6 * p);
        }
    }

    // Why: 在陆地上行驶的车辆扬起尘土。每个尘团的扬起时刻在一个周期内固定，放在单位那个 tick 实际所在的位置，停在原地淡去；那个 tick 没有移动或在水里就不扬尘。
    private dust(view: View, scene: Scene, heights: Heights, id: number): void {
        const cell = scene.map.cell;
        const span = DUST_SECONDS * scene.ticksPerSecond;
        for (let k = 0; k < DUST_PUFFS; k += 1) {
            const p = (view.time / span + k / DUST_PUFFS + scatter(id, 70 + k)) % 1;
            const tick = Math.round(view.time - p * span);
            const units = view.frame(tick)?.units;
            const index = units === undefined ? -1 : findIndex(units.id, units.rows, id);
            if (units === undefined || index < 0 || (units.state[index]! & CODES.unit_state.moving) === 0 ||
                !visibleTo(units.seen[index]!, units.owner[index]!, scene, view.perspective)) {
                continue;
            }
            const course = courseAt(view, tick)!;
            const x = course.x[index]! / cell;
            const z = course.y[index]! / cell;
            if (this.wet(heights, x, z)) {
                continue;
            }
            this.puffs.add(x, groundAt(heights, x, z) + 0.2 + 0.4 * p, z, 0.35 + 0.65 * p, this.dustColor, 0.5 * (1 - p) * Math.min(p * 5, 1), scatter(id, 90 + k), p * 2, 0, 0.2 + 0.4 * p);
        }
    }

    private overhead(view: View, scene: Scene, index: number, x: number, y: number, z: number, size: number, top: number, palette: Palette): void {
        const s = view.next.structures;
        const badges = this.badges;
        const decals = this.decals;
        const state = s.state[index]!;
        const pixels = this.pixelsAt(x, y, z, size);
        let lift = 0;
        if (pixels < STRUCTURE_MARKER_PIXELS) {
            badges.add(x, y + top, z, 8, 8, 6, 1.5, [palette.srgb[0], palette.srgb[1], palette.srgb[2], 1], BADGE.square, 1);
            lift = 10;
        }
        const hp = s.hp[index]!;
        const hpMax = s.hp_max[index]!;
        if (hp < hpMax && hpMax > 0) {
            badges.add(x, y + top, z, Math.min(Math.max(pixels * 0.8, 22), 46), 5, lift + 8, 0, health(hp / hpMax), BADGE.bar, hp / hpMax);
            lift += 8;
        }
        if (s.training[index] !== CODES.no_training) {
            badges.add(x, y + top, z, 18, 18, lift + 16, 2.5, [0.94, 0.95, 0.97, 0.95], BADGE.ring, s.training_progress[index]! / 1000);
        }
        const kind = scene.structure_kinds[s.kind[index]!] ?? "";
        if (s.arm[index]! > 0) {
            const ready = s.arm[index]! >= 1000 ? 0.7 + 0.3 * Math.sin((view.time / scene.ticksPerSecond) * 9) : 0.95;
            badges.add(x, y + top, z, 22, 22, lift + 18, 3, [1, 0.3, 0.18, ready], BADGE.ring, s.arm[index]! / 1000);
        }
        const claims = scene.rules.facilities;
        if (claims && facility(kind)) {
            const reach = claims.range / scene.map.cell + size / 2;
            decals.ring(x, z, reach, Math.max(decals.pixel * 1.4, 0.12), palette.team, s.holder[index] === 0 ? 0.4 : 0.75, 1);
            if (s.claim[index]! > 0) {
                const { srgb, team } = this.paletteOf(scene, s.claimant[index]!);
                decals.ring(x, z, reach, Math.max(decals.pixel * 3, 0.4), team, 1, s.claim[index]! / 1000);
                badges.add(x, y + top, z, 22, 22, lift + 18, 3, [srgb[0], srgb[1], srgb[2], 1], BADGE.ring, s.claim[index]! / 1000);
            }
        }
        const owner = s.owner[index]!;
        const ownTeam = view.perspective === 0 || scene.teamOf.get(owner) === view.perspective;
        if ((state & CODES.structure_state.alert) !== 0 && ownTeam) {
            const reach = ((scene.rules.structures[kind]?.range ?? 0) + s.half[index]!) / scene.map.cell;
            const firing = (state & CODES.structure_state.fired) !== 0;
            decals.ring(x, z, reach, Math.max(decals.pixel * 1.2, 0.08), palette.team, firing ? 0.42 : 0.2, 1);
        }
        if (view.layers.network && s.cut[index]! > 0) {
            const beat = 0.65 + 0.3 * Math.sin((view.time / scene.ticksPerSecond) * Math.PI * 2);
            decals.ring(x, z, size * 0.85, Math.max(decals.pixel * 2, size * 0.1), toLinear(WARNING), beat, 1);
        }
        if (s.id[index] === view.selected) {
            decals.ring(x, z, size * 0.8, Math.max(decals.pixel * 2, 0.22), WHITE, 0.95, 1);
        }
    }

    private ghosts(view: View, scene: Scene, heights: Heights, actors: Actors): void {
        const g = view.next.ghosts;
        const cell = scene.map.cell;
        const scaffold = actors.pool("scaffold", scaffoldModel, SCAFFOLD_CAPACITY);
        const where = this.where;
        for (let index = 0; index < g.rows; index += 1) {
            const kind = scene.structure_kinds[g.kind[index]!] ?? "";
            where.x = g.x[index]! / cell;
            where.z = g.y[index]! / cell;
            const pool = this.structurePool(actors, scene, this.guise(kind, where.x, where.z));
            const built = g.built[index] !== 0;
            const bridge = kind === "bridge";
            if (bridge && built) continue;
            where.y = bridge ? LEVEL.river : groundAt(heights, where.x, where.z) - 0.04;
            where.yaw = bridge ? bridgeYaw(g.deck[index]!) : this.facing(kind, where.x, where.z);
            where.width = 1;
            where.rise = built ? 1 : 0.35;
            where.aim = Math.PI / 2;
            where.spin = 0;
            where.kick = 0;
            where.raise = 0;
            where.stride = 0;
            where.gait = 0;
            where.sway = 0;
            where.travel = 0;
            where.suspension = 0;
            where.fill = 1;
            const tree = kind === "tree" && this.timber?.add(g.id[index]!, where.x, where.y, where.z,
                this.pixelsAt(where.x, where.y, where.z, 1), 0.43, 0, heights);
            if (!tree) pool.add(where, GHOST);
            if (kind !== "tree" && kind !== "house" && !bridge) this.foundations?.support(actors, heights, where, GHOST, kind, scene.rules.structures[kind]?.size ?? 4);
            if (!built) {
                where.width = (scene.rules.structures[kind]?.size ?? 4) * 1;
                where.rise = pool.model.height * 1.04;
                scaffold.add(where, GHOST);
            }
        }
    }

    private collectFired(view: View, scene: Scene, heights: Heights): void {
        this.gunnery.collect(view, (frame, row) => this.sight(view, scene, heights, frame, row));
        this.muzzles.clear();
        this.impulses.reset();
        if (!this.governor.settings.detail) return;
        eachRecent(view, REACTION_TICKS, (frame, age) => collectReactions(this.impulses, frame, view, age));
    }

    // 防空车的这一发瞄着天上的哪里。
    private sight(view: View, scene: Scene, heights: Heights, frame: Frame, row: number): Sight | undefined {
        const { shots } = frame;
        if (shots.class[row] === CODES.class.structure || scene.unit_kinds[shots.kind[row]!] !== "flak") return undefined;
        const { cell } = scene.map;
        const [x, z] = [shots.from_x[row]! / cell, shots.from_y[row]! / cell];
        const at = this.missileAt(view, scene, heights, frame, shots.target[row]!)
            ?? new Vector3(shots.to_x[row]! / cell, this.heightOf(view, scene, frame, shots.target[row]!) ?? 0, shots.to_y[row]! / cell);
        return { x: at.x * cell, y: at.z * cell, lift: Math.atan2(at.y - groundAt(heights, x, z) - TRUNNION, Math.hypot(at.x - x, at.z - z)) };
    }

    // 编号是 id 的导弹这一刻飞到了哪里，刚被打掉的按前一个 tick 算；id 不是导弹时没有。
    private missileAt(view: View, scene: Scene, heights: Heights, frame: Frame, id: number): Vector3 | undefined {
        const { strike } = scene.rules;
        if (strike === undefined) return undefined;
        const { cell } = scene.map;
        for (const rows of [frame.strikes, view.frame(frame.tick - 1)?.strikes]) {
            const row = rows === undefined ? -1 : rows.id.indexOf(id);
            if (rows === undefined || row < 0) continue;
            const from = new Vector3(rows.from_x[row]! / cell, 0, rows.from_y[row]! / cell);
            const to = new Vector3(rows.x[row]! / cell, 0, rows.y[row]! / cell);
            from.y = groundAt(heights, from.x, from.z) + LAUNCH_LEVEL;
            to.y = groundAt(heights, to.x, to.z);
            const at = new Vector3();
            trajectory(at, from, to, 1 - rows.left_ms[row]! / strike.flight_ms);
            return at;
        }
        return undefined;
    }

    // 记下刚画的这门炮的炮口，火光、弹道和炮口烟从这里出发。
    private aimed(pool: Pool, id: number): void {
        const at = this.barrels[this.muzzles.size] ??= new Vector3();
        pool.muzzle(at);
        this.muzzles.set(id, at);
    }

    // Why: 步伐和车轮只按单位最近几个 tick 的实际位移动：引擎的“移动中”标记在边走边开火时逐 tick 闪烁，按它摆腿会一顿一顿的。
    private gaitOf(view: View, id: number, x: number, z: number, speed: number): number {
        const before = view.frame(view.tick - GAIT_TICKS)?.units;
        const at = before === undefined ? -1 : findIndex(before.id, before.rows, id);
        if (before === undefined || at < 0 || speed <= 0 || !visibleUnit(before, at, view.scene, view.perspective)) return 0;
        const delta = Math.hypot(before.x[at]! - x, before.y[at]! - z);
        const elapsed = (GAIT_TICKS - 1 + view.alpha) / view.scene.ticksPerSecond;
        return Math.min(delta / (speed * elapsed), 1);
    }

    private anchorPose(pool: Pool, id: number): void {
        const mark = this.anchors[this.attachment.size] ??= { x: 0, y: 0, z: 0, chest: 0 };
        pool.attachment(mark);
        this.attachment.set(id, mark);
    }

    private flies(scene: Scene, kind: string): boolean {
        return scene.rules.units[kind]?.mobility === "air";
    }

    // Why: 直升机离地好几格，近景镜头照旧对着地面就只拍得到它的影子。画面正中有直升机时把焦点抬到它那么高。
    private hovering(view: View, scene: Scene, heights: Heights): number {
        const { cell } = scene.map;
        const u = view.next.units;
        let lift = 0;
        for (let i = 0; i < u.rows; i += 1) {
            if (!this.flies(scene, scene.unit_kinds[u.kind[i]!] ?? "") || !visibleUnit(u, i, scene, view.perspective)) continue;
            const x = view.units.x[i]! / cell;
            const z = view.units.y[i]! / cell;
            const near = 1 - MathUtils.smoothstep(Math.hypot(x - view.camera.x / cell, z - view.camera.y / cell), 1, 4);
            if (near > 0) lift = Math.max(lift, near * (this.airspace!.over(view, view.next, x, z) + layer(u.id[i]!) - groundAt(heights, x, z)));
        }
        return lift;
    }

    // 刚画的这架直升机的火箭巢在哪里，以及旋翼转动的残影。
    private rotors(id: number, left: boolean, pixels: number): void {
        const { x, y, z, yaw, spin, pivot } = this.where;
        const { matrix } = pivot!;
        const point = (out: Vector3, forward: number, up: number, side: number): Vector3 =>
            out.set(x + forward * Math.cos(yaw) + side * Math.sin(yaw), y + up, z - forward * Math.sin(yaw) + side * Math.cos(yaw)).applyMatrix4(matrix);
        const pod = point(this.barrels[this.muzzles.size] ??= new Vector3(), 0.32, 0.5, left ? -PODS : PODS);
        this.muzzles.set(id, pod);
        if (pixels < 14) return;
        for (let k = 0; k < ROTOR.blades; k += 1) {
            for (let j = 1; j <= 6; j += 1) {
                const angle = spin + (k * Math.PI * 2) / ROTOR.blades - j * 0.115;
                const c = Math.cos(angle);
                const s = Math.sin(angle);
                point(this.tip, ROTOR.reach * c, ROTOR.level, -ROTOR.reach * s);
                point(this.tail, 0.26 * c, ROTOR.level, -0.26 * s);
                this.lines.add(this.tail.x, this.tail.y, this.tail.z, this.tip.x, this.tip.y, this.tip.z, 0.15, 0, BLADE, 0.24 * (1 - j / 7));
            }
        }
    }

    // Why: 战果多的单位背着认旗（杠数是军衔），电影镜头里没有图标，靠它认出是哪几个老兵。
    private pennant(actors: Actors, kind: string, rank: number, angle: number, tints: Tints): void {
        const spot = PENNANTS[kind];
        if (rank === 0 || spot === undefined) return;
        const { banner, where } = this;
        const [back, up, size] = spot;
        banner.x = where.x + back * Math.cos(angle);
        banner.z = where.z + back * Math.sin(angle);
        banner.y = where.y + up;
        banner.yaw = -angle + Math.PI;
        banner.width = size;
        banner.rise = size;
        actors.pool(`pennant:${rank}`, () => pennant(rank), 64).add(banner, tints);
    }

    private units(view: View, scene: Scene, heights: Heights, actors: Actors): void {
        const u = view.next.units;
        const cell = scene.map.cell;
        const seconds = view.time / scene.ticksPerSecond;
        const truck = scene.unit_kinds.indexOf("truck");
        const where = this.where;
        const tints = this.tints;
        const badges = this.badges;
        for (let index = 0; index < u.rows; index += 1) {
            if (!visibleUnit(u, index, scene, view.perspective)) {
                continue;
            }
            const x = view.units.x[index]! / cell;
            const z = view.units.y[index]! / cell;
            if (!actors.covers(x, z)) continue;
            const id = u.id[index]!;
            const kind = scene.unit_kinds[u.kind[index]!] ?? "";
            const ground = groundAt(heights, x, z);
            const aloft = this.flies(scene, kind);
            const level = aloft ? this.airspace!.over(view, view.next, x, z) + layer(id) : ground;
            const scale = this.pixelsAt(x, level, z, 1);
            const detailed = this.governor.settings.detail;
            const near = detailed && scale >= DRIVE_PIXELS && inFrame(this.camera, x, level, z, 4.7);
            const close = near && scale >= CLOSE_PIXELS;
            const pool = close ? actors.pool("u:" + kind + "-detail", () => closeModel(kind, scene), 64) : this.unitPool(actors, scene, kind);
            const palette = this.paletteOf(scene, u.owner[index]!);
            const state = u.state[index]!;
            const soldier = isSoldier(kind);
            const wheeled = kind === "truck" || kind === "raider" || kind === "scout";
            const speed = scene.rules.units[kind]?.speed ?? 0;
            const drive = near && !aloft && drives(kind) ? this.drive : null;
            drive?.sample(view, index, speed, wheeled);
            const belt = TRACKS[kind];
            const size = wheeled ? chassisScale(scene, kind) : 1;
            const radiusForTravel = wheeled ? TIRE[kind] * size : near && belt ? (5 * stepLength(belt)) / Math.PI : 0;
            const travel = radiusForTravel ? wheelRoll(view, index, radiusForTravel) : 0;
            const variant = id % UNIFORMS.length;
            const width = soldier ? shoulderWidth(id) : 1;
            const rate = soldier ? cadence(speed / cell, width) : 0;
            const motion = soldier && detailed && scale > 6 && (close || inFrame(this.camera, x, ground, z, 5.4)) ? this.infantry : null;
            motion?.update(view, index, heights, this.impulses, this.gunnery.since(id), speed, rate);
            const stride = motion?.stride ?? (soldier ? phaseAt(id, seconds, stepRate(id, rate)) : 0);
            const course = motion?.heading ?? drive?.heading ?? view.units.angle[index]!;
            const gait = motion?.gait ?? drive?.gait ?? this.gaitOf(view, id, view.units.x[index]!, view.units.y[index]!, speed);
            const armed = !soldier && pool.model.muzzle !== undefined;
            if (armed) this.gunnery.aim(view, id, kind, view.units.x[index]!, view.units.y[index]!, course, null);
            const bearing = armed ? this.gunnery.turn : course;
            const angle = aloft ? bearing : course;
            if (aloft) this.flight.place(view, index, this.airspace!, angle, speed);
            drive?.react(this.impulses, id, x, z);
            if (armed) drive?.recoil(this.gunnery.since(id), bearing - angle, this.gunnery.jolt(kind));
            drive?.place(heights, kind, x, ground, z, -angle);
            const bob = drive?.bounce ?? 0;
            const cargoMax = scene.rules.units[kind]?.cargo ?? 0;
            const base = aloft ? this.flight.y : ground;
            where.x = aloft ? this.flight.x : x;
            where.y = base + bob;
            where.z = aloft ? this.flight.z : z;
            where.yaw = -angle;
            where.width = width;
            where.rise = soldier ? stature(id) : 1;
            where.aim = angle - bearing;
            where.raise = armed ? this.gunnery.raise : 0;
            where.spin = aloft ? seconds * ROTOR.speed + id : kind === "scout" || kind === "flak" ? seconds * SPIN_PER_SECOND : 0;
            where.kick = armed ? this.gunnery.kick(id, kind) : 0;
            where.stride = stride;
            where.gait = gait;
            where.sway = soldier ? swayOf(id, seconds) : 0;
            where.travel = aloft ? seconds * ROTOR.tail : travel;
            where.pivot = aloft ? this.flight.pivot : null;
            where.suspension = bob;
            where.drive = drive;
            where.fill = cargoMax > 0 ? Math.min(u.cargo[index]! / cargoMax, 1) : 1;
            where.gesture = motion?.gesture ?? null;
            tints.body = soldier ? (this.snow ? WINTER_COATS : UNIFORMS)[variant]! : WHITE;
            tints.team = palette.team;
            const blink = aloft && (seconds * 1.3 + scatter(id, 9)) % 1 < 0.16;
            tints.light = kind === "truck" || kind === "raider" ? HEADLIGHT : blink ? palette.lamp : DARK_LAMP;
            pool.add(where, tints);
            if (motion) this.anchorPose(pool, id);
            const rank = rankOf(u.kills[index]!);
            if (aloft) {
                this.altitude.set(id, base + 0.7);
                this.rotors(id, Math.floor(u.fired_at[index]! / 30) % 2 === 0, scale);
                where.pivot = null;
            } else {
                if (armed) this.aimed(pool, id);
                if (detailed && scale > 12) this.pennant(actors, kind, rank, angle, tints);
            }
            if (this.snow && close && scale > 52) {
                if (motion) this.vapor.breath(pool, view, index, motion.gesture.exhale, gait);
                if (wheeled) this.vapor.exhaust(view, heights, id, kind === "truck");
            }
            if (close && motion && variant < 5) {
                const radio = variant < 2;
                const kit = actors.pool(radio ? "radio" : "bedroll", () => fieldKit(radio), 64);
                kit.carry(pool, motion.loadPose(radio), tints);
            }
            where.gesture = null;
            where.drive = null;
            if (drive && wheeled && (drive.acceleration < -0.09 || drive.reverse > 0.04)) {
                const brake = MathUtils.smoothstep(-drive.acceleration, 0.08, 0.68);
                const rear = (kind === "truck" ? -0.963 : -0.773) * size;
                const width = (kind === "truck" ? 0.342 : 0.279) * size;
                for (const offset of [-width, width]) {
                    const lx = x + rear * Math.cos(angle) - offset * Math.sin(angle);
                    const lz = z + rear * Math.sin(angle) + offset * Math.cos(angle);
                    const y = ground + 0.343 * size + bob;
                    if (brake > 0) this.glows.add(lx, y, lz, 0.192 * size, [1, 0.116, 0.04], 0.72 * brake);
                    if (drive.reverse > 0) this.glows.add(lx, y - 0.056, lz, 0.112 * size, HEADLIGHT, 0.47 * drive.reverse);
                }
            }
            const radius = unitRadius(scene, u.kind[index]!) / cell;
            if (close && !aloft) {
                const pressure = this.decals.pressure;
                pressure.sweep(view, heights, index, soldier ? 0.51 : radius * 1.16, angle);
                if (motion && motion.gesture.brush > 0) {
                    pool.palm(this.palm);
                    pressure.brush(heights, this.palm, angle, motion.gesture.brush);
                }
            }
            if (!aloft && !this.wet(heights, x, z)) this.decals.foot(x, z, radius * (isSoldier(kind) ? 0.85 : 1.54), false);
            const top = base + pool.model.height;
            const pixels = this.pixelsAt(x, level, z, radius * 2);
            if (!this.optics.cinematic) {
                // Why: 俯视时步兵只有十几个像素高，脚下垫一圈队伍色才看得出是谁的人；拉近后造型已经看得清，圈就淡掉。
                const strength = 1 - 0.8 * MathUtils.smoothstep(pixels, 24, 80);
                this.decals.soft(x, z, radius * 1.7, palette.team, 0.34 * strength);
                this.decals.ring(x, z, radius * 1.25, Math.max(this.decals.pixel * 1.4, 0.05), palette.team, 0.6 * strength, 1);
            }
            let lift = 4;
            if (pixels < UNIT_MARKER_PIXELS) {
                badges.add(x, top, z, 6, 6, 4, 1.2, [palette.srgb[0], palette.srgb[1], palette.srgb[2], 1], BADGE.disc, 1);
                lift = 10;
            }
            const hp = u.hp[index]!;
            const hpMax = u.hp_max[index]!;
            if (close && !soldier && hp < 0.53 * hpMax) {
                const lift = pool.model.height * 0.71;
                const r = 0.53 * radius;
                this.fire.damage(id, where.x - r * Math.cos(angle), base + lift, where.z - r * Math.sin(angle), radius * 0.88, base - ground + lift, 1 - hp / (0.53 * hpMax), seconds);
            }
            if (hp < hpMax && hpMax > 0) {
                badges.add(x, top, z, 20, 4, lift, 0, health(hp / hpMax), BADGE.bar, hp / hpMax);
                lift += 6;
            }
            if (u.kind[index] === truck && cargoMax > 0) {
                badges.add(x, top, z, 20, 3, lift, 0, [ENERGY[0], ENERGY[1], ENERGY[2], 0.95], BADGE.bar, u.cargo[index]! / cargoMax);
                lift += 6;
            }
            const rations = u.rations[index]!;
            const rationsMax = u.rations_max[index]!;
            if ((state & CODES.unit_state.starved) !== 0) {
                badges.add(x, top, z, 10, 10, lift + 5, 1.5, [0.95, 0.25, 0.2, 0.95], BADGE.ring, 1);
            } else if (rationsMax > 0 && rations < rationsMax) {
                badges.add(x, top, z, 9, 9, lift + 5, 1.2, [0.95, 0.8, 0.3, 0.6], BADGE.ring, rations / rationsMax);
            }
            if (pixels >= UNIT_MARKER_PIXELS) {
                if (rank > 0) badges.add(x, top, z, 13, 5 + 4.4 * rank, lift + 17, 0, [GOLD[0], GOLD[1], GOLD[2], 1], BADGE.rank, rank);
                if ((state & CODES.unit_state.flanked) !== 0) badges.add(x, top, z, 24, 9, lift + 17 + (rank > 0 ? 14 : 0), 0, [PINCERED[0], PINCERED[1], PINCERED[2], 1], BADGE.pincer, 1);
                else if ((state & CODES.unit_state.suppressed) !== 0) badges.add(x, top, z, 12, 9, lift + 17 + (rank > 0 ? 14 : 0), 0, [PINNED[0], PINNED[1], PINNED[2], 1], BADGE.pinned, 1);
            }
            if (!this.optics.cinematic && id === view.selected) {
                this.decals.ring(x, z, radius, Math.max(this.decals.pixel * 2, 0.07), WHITE, 0.95, 1);
            }
            if (aloft) continue;
            if (close && detailed && ground < LEVEL.water) this.wakes.bow(view, index, heights, soldier ? 0.22 : radius);
            if (detailed && scale >= 24 && soldier) {
                this.groundEffects.steps(view, heights, id, stride, motion?.rate ?? stepRate(id, rate), view.tick, this.snow !== undefined);
            } else if (close || this.wet(heights, x, z)) {
                this.wakes.trail(view, heights, id, soldier ? 0.18 : radius, close);
            }
            if (DUSTY.has(kind)) {
                this.dust(view, scene, heights, id);
                if (pixels > 9 && this.governor.settings.detail) wheelMarks(view, heights, this.decals, this.snow !== undefined, id, kind, x, z, view.time);
            }
        }
    }

    private wet(heights: Heights, x: number, z: number): boolean {
        return submerged(heights, x, z);
    }

    private order(view: View, scene: Scene): void {
        const units = view.next.units;
        const index = findIndex(units.id, units.rows, view.selected);
        if (index < 0) {
            return;
        }
        const order = units.order[index];
        if (order === CODES.order.none || order === CODES.order.hold || order === CODES.order.sheltered) {
            return;
        }
        const cell = scene.map.cell;
        const hostile = order === CODES.order.attack || order === CODES.order.attack_move;
        const color = toLinear(hostile ? [1, 0.45, 0.35] : [0.5, 0.9, 0.55]);
        const width = Math.max(this.decals.pixel * 1.5, 0.12);
        const tx = units.order_x[index]! / cell;
        const tz = units.order_y[index]! / cell;
        this.decals.line(view.units.x[index]! / cell, view.units.y[index]! / cell, tx, tz, width, color, 0.7);
        this.decals.ring(tx, tz, 0.5, width, color, 0.85, 1);
    }

    private layers(view: View, scene: Scene): void {
        const cell = scene.map.cell;
        const decals = this.decals;
        const zone = objectiveAt(scene, view.next);
        const { occupations, wrecks } = view.next;
        const t = scene.rules.tactics;
        if (t) {
            for (let i = 0; i < occupations.rows; i++) {
                const player = scene.teams.find(team => team.id === occupations.team[i])?.members[0] ?? 0;
                const color = this.paletteOf(scene, player).team;
                decals.ring(occupations.x[i]! / cell, occupations.y[i]! / cell, t.occupy_radius / cell, 0.32, color, 1, occupations.held_ms[i]! / t.occupy_ms);
            }
            for (let i = 0; i < wrecks.rows; i++) {
                const x = wrecks.x[i]! / cell, z = wrecks.y[i]! / cell;
                const energy = wrecks.energy[i]! > 0;
                const color = energy ? [1, 0.68, 0.12] as const : [0.22, 1, 0.54] as const;
                decals.ring(x, z, 0.62, Math.max(decals.pixel * 1.2, 0.05), color, 0.3, 1);
                if (wrecks.recovered_ms[i]) decals.ring(x, z, 0.9, 0.17, color, 1, wrecks.recovered_ms[i]! / t.recover_ms);
            }
        }
        if (zone) {
            decals.ring(zone.at.x / cell, zone.at.y / cell, zone.radius / cell, Math.max(decals.pixel * 2, 0.22), zone.active ? [1, 0.69, 0.21] : [0.38, 0.78, 1], 0.95, 1);
        }
        if (view.layers.supply) {
            const s = view.next.structures;
            for (let index = 0; index < s.rows; index += 1) {
                const range = supplyRadius(view, index) / cell;
                if (range === 0) {
                    continue;
                }
                const team = this.paletteOf(scene, s.owner[index]!).team;
                if (scene.rules.features?.strategy && scene.rules.strategy && scene.structure_kinds[s.kind[index]!] === "depot" && s.charge[index]! > 0) {
                    decals.ring(s.x[index]! / cell, s.y[index]! / cell, scene.rules.strategy.reserve_range / cell, Math.max(decals.pixel, 0.12), team, 0.65, 1);
                }
                decals.fill(s.x[index]! / cell, s.y[index]! / cell, range, [team[0] * 0.16, team[1] * 0.16, team[2] * 0.16]);
            }
            const u = view.next.units;
            const truck = scene.unit_kinds.indexOf("truck");
            const reach = scene.rules.supply.truck_range / cell;
            for (let index = 0; index < u.rows; index += 1) {
                if (u.kind[index] !== truck || u.cargo[index] === 0 || !visibleTo(u.seen[index]!, u.owner[index]!, scene, view.perspective)) {
                    continue;
                }
                decals.ring(view.units.x[index]! / cell, view.units.y[index]! / cell, reach, Math.max(decals.pixel * 1.5, 0.12), this.paletteOf(scene, u.owner[index]!).team, 0.7, 1);
            }
        }
        for (const [player, marks] of view.notes.marks) {
            for (const mark of marks) {
                decals.ring(mark.x / cell, mark.y / cell, 0.9, Math.max(decals.pixel * 2, 0.12), this.paletteOf(scene, player).team, 0.9, 1);
            }
        }
    }

    private anchor(view: View, scene: Scene, actors: Actors, index: number): number {
        if (index < 0) {
            return 2;
        }
        const s = view.next.structures;
        const kind = scene.structure_kinds[s.kind[index]!] ?? "";
        const built = (s.state[index]! & CODES.structure_state.built) !== 0;
        const rise = built ? 1 : 0.08 + 0.92 * (s.progress[index]! / 1000);
        return this.structurePool(actors, scene, kind).model.anchor * rise;
    }

    // Why: 电缆在两座建筑的挂点之间按抛物线下垂，分段画成朝向镜头的带子（《引擎实现说明》8.9）。
    private links(view: View, scene: Scene, heights: Heights, actors: Actors, power: Power): void {
        const links = view.next.links;
        const s = view.next.structures;
        const cell = scene.map.cell;
        const detailed = this.pixelScale / this.uniforms!.range.value > 9;
        // Why: 队伍色发光的线是给人看供电关系用的；打开电网图层才画亮，平时压暗，电影镜头里只是普通的黑色导线。
        const network = view.layers.network;
        const bare = this.optics.cinematic && !network;
        const wire = this.optics.cinematic ? 0.016 : network ? 0.065 : 0.032;
        for (let index = 0; index < links.rows; index += 1) {
            const ax = links.ax[index]! / cell;
            const az = links.ay[index]! / cell;
            const bx = links.bx[index]! / cell;
            const bz = links.by[index]! / cell;
            if (!actors.crosses(ax, az, bx, bz)) continue;
            const a = findIndex(s.id, s.rows, links.a[index]!);
            const b = findIndex(s.id, s.rows, links.b[index]!);
            const owner = a < 0 ? 0 : s.owner[a]!;
            if (!visibleTo(0, owner, scene, view.perspective) && !pointVisible(view, links.ax[index]!, links.ay[index]!)) {
                continue;
            }
            const on = a >= 0 && b >= 0 && isLit(view, power, a) && isLit(view, power, b);
            const ay = groundAt(heights, ax, az) + this.anchor(view, scene, actors, a);
            const by = groundAt(heights, bx, bz) + this.anchor(view, scene, actors, b);
            const length = Math.hypot(bx - ax, bz - az);
            const sag = sagOf(length);
            const segments = detailed ? MathUtils.clamp(Math.round(length / 2), 4, 12) : 3;
            const color = bare ? CABLE_BARE : on ? this.paletteOf(scene, owner).srgb : CABLE_OFF;
            let px = ax;
            let py = ay;
            let pz = az;
            for (let step = 1; step <= segments; step += 1) {
                const t = step / segments;
                const nx = ax + (bx - ax) * t;
                const nz = az + (bz - az) * t;
                const ny = ay + (by - ay) * t - sag * 4 * t * (1 - t);
                this.lines.add(px, py, pz, nx, ny, nz, wire, on && !bare ? 1.12 : 0.85, color, bare ? 0.72 : network ? 0.91 : on ? 0.7 : 0.5);
                if (on && network) this.cableGlow.add(px, py, pz, nx, ny, nz, wire * 3.0, 2.3, color, 0.23);
                px = nx;
                py = ny;
                pz = nz;
            }
        }
    }

    // Why: 施工中的火花落在正在升起的主体顶边上，从上方看得见，不被造型挡住。
    private sparks(id: number, x: number, y: number, z: number, size: number, top: number, time: number): void {
        const step = Math.floor(time / 3);
        const seed = id + step * 7919;
        const half = size * 0.47;
        for (let k = 0; k < 3; k += 1) {
            const flicker = Math.max(Math.sin((time - step * 3) * 2.1 + k * 1.7), 0);
            const side = Math.floor(scatter(seed, k) * 4);
            const along = (scatter(seed, k + 2) - 0.5) * size * 0.9;
            const sx = side === 0 ? half : side === 1 ? -half : along;
            const sz = side === 2 ? half : side === 3 ? -half : along;
            this.glows.add(x + sx, y + top + 0.05, z + sz, 0.6, SPARK, 1.6 * flicker);
        }
    }

    // Why: 光点沿两座建筑之间下垂的电缆走，高度按电缆的抛物线算（《引擎实现说明》8.6、8.9）。
    private pulses(view: View, scene: Scene, heights: Heights, actors: Actors): void {
        const s = view.next.structures;
        const cell = scene.map.cell;
        this.pulseTrack?.each(view, (from, to, t) => {
            const ax = s.x[from]! / cell;
            const az = s.y[from]! / cell;
            const bx = s.x[to]! / cell;
            const bz = s.y[to]! / cell;
            const ay = groundAt(heights, ax, az) + this.anchor(view, scene, actors, from);
            const by = groundAt(heights, bx, bz) + this.anchor(view, scene, actors, to);
            const x = ax + (bx - ax) * t;
            const z = az + (bz - az) * t;
            const y = ay + (by - ay) * t - sagOf(Math.hypot(bx - ax, bz - az)) * 4 * t * (1 - t);
            const lens = this.optics.cinematic;
            this.glows.add(x, y, z, Math.max(lens ? 0.147 : 0.35, (lens ? 2.1 : 5) / this.pixelsAt(x, y, z, 1)), ENERGY, lens ? 0.8 : 1.1);
            if (lens && t > 0.022) {
                const f = t - 0.022;
                const h = ay + (by - ay) * f - sagOf(Math.hypot(bx - ax, bz - az)) * 4 * f * (1 - f);
                this.cableGlow.add(ax + (bx - ax) * f, h, az + (bz - az) * f, x, y, z, 0.027, 0.91, ENERGY, 0.76);
            }
        });
    }

    // Why: 火光和弹道从造型登记的炮口出发；攻城炮和重炮台的炮弹走抛物线，落地处炸开并留下焦痕（《引擎实现说明》8.9）。
    private shots(view: View, scene: Scene, heights: Heights, actors: Actors): void {
        const cell = scene.map.cell;
        const glows = this.glows;
        const detail = this.governor.settings.detail;
        eachRecent(view, ARC_FLIGHT_TICKS + CRATER_TICKS, (frame, age) => {
            const shots = frame.shots;
            for (let index = 0; index < shots.rows; index += 1) {
                const structure = shots.class[index] === CODES.class.structure;
                const kind = (structure ? scene.structure_kinds : scene.unit_kinds)[shots.kind[index]!] ?? "";
                const arc = ARCS.has(kind);
                const flight = arc ? ARC_FLIGHT_TICKS : SHOT_FLIGHT_TICKS;
                const flak = kind === "flak";
                const fx = shots.from_x[index]!;
                const fy = shots.from_y[index]!;
                if (age >= flight + (arc ? CRATER_TICKS : flak ? VOLLEY.ticks : detail ? 13 : IMPACT_TICKS) || !pointVisible(view, fx, fy)) {
                    continue;
                }
                const tx = shots.to_x[index]!;
                const ty = shots.to_y[index]!;
                const model = structure ? this.structurePool(actors, scene, kind).model : this.unitPool(actors, scene, kind).model;
                const angle = swivels(kind) ? Math.atan2(ty - fy, tx - fx) : facingAt(frame, shots.shooter[index]!, fx, fy, tx, ty);
                const [reach, lift] = model.muzzle ?? [0, model.height * 0.6];
                const anchor = this.attachment.get(shots.shooter[index]!) ?? this.muzzles.get(shots.shooter[index]!);
                const x0 = anchor?.x ?? fx / cell + Math.cos(angle) * reach;
                const z0 = anchor?.z ?? fy / cell + Math.sin(angle) * reach;
                const y0 = anchor?.y ?? groundAt(heights, fx / cell, fy / cell) + lift;
                const x1 = tx / cell;
                const z1 = ty / cell;
                const at = this.attachment.get(shots.target[index]!);
                const floor = groundAt(heights, x1, z1);
                const height = this.heightOf(view, scene, frame, shots.target[index]!);
                const y1 = height ?? (!arc && at ? Math.max(floor + 0.09, at.chest) : floor + (arc ? 0.1 : 0.6));
                const gunship = !structure && this.flies(scene, kind);
                const heavy = structure || arc || kind === "heavy" || kind === "destroyer" || gunship;
                const color = heavy ? HEAVY_FIRE : LIGHT_FIRE;
                const seed = shots.shooter[index]! * 31 + frame.tick;
                const flare = scatter(seed, 49);
                if (flak) {
                    const missile = this.missileAt(view, scene, heights, frame, shots.target[index]!);
                    this.volley(seed, new Vector3(x0, y0, z0), missile ?? new Vector3(x1, y1, z1), age / scene.ticksPerSecond);
                    if (missile !== undefined) continue;
                }
                if (detail && age < flight + 13) {
                    if (!flak && age < (heavy ? 15 : 9) && this.pixelsAt(x0, y0, z0, 1) > 26 && inFrame(this.camera, x0, y0, z0, 2.7)) {
                        const t = age / scene.ticksPerSecond;
                        const direction = Math.atan2(ty - fy, tx - fx);
                        if (t < 0.125) this.fire.flash(seed, x0, y0, z0, direction, heavy, t, lift);
                        const ox = fx / cell + Math.cos(angle) * reach;
                        const oz = fy / cell + Math.sin(angle) * reach;
                        const oy = groundAt(heights, fx / cell, fy / cell) + lift * (isSoldier(kind) ? 0.81 : 1);
                        if (!gunship) this.fire.exhaust(seed, ox, oy, oz, direction, heavy, t, lift);
                    }
                    if (!arc && age >= flight && this.pixelsAt(x1, y1, z1, 1) > 19 && inFrame(this.camera, x1, y1, z1, 3.1)) {
                        const turn = scatter(seed, 45) * 6.283;
                        const hitX = x1 + Math.cos(turn) * 0.29;
                        const hitZ = z1 + Math.sin(turn) * 0.29;
                        const hitY = at ? floor + 0.063 : y1 + 0.48 * scatter(seed, 55) - 0.16;
                        const wet = this.wet(heights, x1, z1);
                        const t = (age - flight) / scene.ticksPerSecond;
                        if (at) this.fire.earth(seed, hitX, Math.max(hitY, LEVEL.water), hitZ, t, heavy, wet || this.snow !== undefined);
                        else this.fire.contact(seed, hitX, hitY, hitZ, t, heavy, wet, Math.max(LEVEL.water, floor));
                    }
                }
                if (gunship && detail && age < ROCKET_TICKS) this.contrail(seed, x0, y0, z0, x1, y1, z1, age, flight, floor);
                if (!flak && age < FLASH_TICKS) {
                    const fade = (1 - age / FLASH_TICKS) * (0.69 + 0.63 * flare);
                    glows.add(x0, y0, z0, heavy ? 0.82 : 0.337, color, 1.24 * fade * fade);
                    this.flashes.add(x0, y0, z0, (heavy ? 0.9 : 0.31) * fade, MUZZLE_LIGHT);
                }
                if (age < flight && arc) {
                    this.lob(x0, y0, z0, x1, y1, z1, age / flight, color);
                } else if (age < flight) {
                    if (!flak) this.tracer(x0, y0, z0, x1, y1, z1, age / flight, heavy, color, flare);
                } else if (arc) {
                    this.impact(shots.shooter[index]! * 31 + frame.tick, x1, y1, z1, age - flight, heights, actors, scene.ticksPerSecond);
                } else if (age < flight + IMPACT_TICKS) {
                    const after = age - flight;
                    glows.add(x1, y1, z1, (at ? 0.24 : heavy ? 1.1 : 0.6) * (1 + after * 0.2), color, (at ? 0.23 : 0.8) * (1 - after / IMPACT_TICKS));
                    if (heavy) {
                        this.flashes.add(x1, y1, z1, 0.5 * (1 - after / IMPACT_TICKS), FIRE_LIGHT);
                    }
                }
            }
        });
    }

    // Why: 防空车一次开火画成左右两管轮流打出的几发曳光弹，连起来是一串射向天空的火线。导弹还在远处时炮弹飞到头就自毁，在半空留下一团团黑烟。
    private volley(seed: number, from: Vector3, to: Vector3, seconds: number): void {
        const { tip, nose } = this;
        const distance = from.distanceTo(to);
        const reach = Math.min(distance, VOLLEY.reach);
        const life = Math.max(reach / VOLLEY.pace, 0.1);
        const bearing = Math.atan2(to.z - from.z, to.x - from.x);
        for (let k = 0; k < VOLLEY.rounds; k += 1) {
            const t = seconds - k * VOLLEY.gap;
            if (t < 0) break;
            const side = k % 2 === 0 ? -TWIN : TWIN;
            const [bx, bz] = [from.x - side * Math.sin(bearing), from.z + side * Math.cos(bearing)];
            const flash = 1 - t / 0.08;
            if (flash > 0) {
                this.glows.add(bx, from.y, bz, 0.52, LIGHT_FIRE, 1.6 * flash);
                this.flashes.add(bx, from.y, bz, 0.7 * flash, MUZZLE_LIGHT);
            }
            tip.lerpVectors(from, to, reach / distance);
            const miss = 0.02 * reach;
            tip.x += miss * (scatter(seed, 1400 + k) - 0.5);
            tip.y += miss * (scatter(seed, 1410 + k) - 0.5);
            tip.z += miss * (scatter(seed, 1420 + k) - 0.5);
            nose.set(bx, from.y, bz);
            if (t < life) {
                const head = t / life;
                const tail = Math.max(0, head - 0.3);
                const [hx, hy, hz] = [MathUtils.lerp(nose.x, tip.x, head), MathUtils.lerp(nose.y, tip.y, head), MathUtils.lerp(nose.z, tip.z, head)];
                this.tracers.add(MathUtils.lerp(nose.x, tip.x, tail), MathUtils.lerp(nose.y, tip.y, tail), MathUtils.lerp(nose.z, tip.z, tail), hx, hy, hz, 0.05, 1.5, LIGHT_FIRE, 0.95);
                this.glows.add(hx, hy, hz, 0.2, LIGHT_FIRE, 1);
                continue;
            }
            const p = (t - life) / 1.4;
            if (distance <= VOLLEY.reach || p >= 1) continue;
            this.glows.add(tip.x, tip.y, tip.z, 0.9, BLAST_CORE, 1.3 * Math.max(0, 1 - 9 * p));
            this.puffs.add(tip.x + WIND_X * p, tip.y, tip.z + WIND_Z * p, 0.4 + 0.75 * Math.sqrt(p), SOOT, 0.8 * (1 - p) ** 1.2, scatter(seed, 1430 + k), p * 2, 1.5 * Math.max(0, 1 - 8 * p), 9);
        }
    }

    // 空中目标的高度；这一发把它打了下来时按上一个 tick 的位置算。地面目标没有。
    private heightOf(view: View, scene: Scene, frame: Frame, id: number): number | undefined {
        const known = this.altitude.get(id);
        if (known !== undefined) return known;
        const units = view.frame(frame.tick - 1)?.units;
        const row = units === undefined ? -1 : findIndex(units.id, units.rows, id);
        if (units === undefined || row < 0 || !this.flies(scene, scene.unit_kinds[units.kind[row]!] ?? "")) return undefined;
        return this.airspace!.over(view, frame, units.x[row]! / scene.map.cell, units.y[row]! / scene.map.cell) + layer(id) + 0.7;
    }

    // 火箭飞过以后留在空中的一道烟。
    private contrail(seed: number, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, age: number, flight: number, floor: number): void {
        const count = MathUtils.clamp(Math.round(Math.hypot(x1 - x0, y1 - y0, z1 - z0) * 2.2), 5, 22);
        for (let k = 0; k < count; k += 1) {
            const u = (k + 0.5) / count;
            const since = age - u * flight;
            if (since < 0) continue;
            const p = since / (ROCKET_TICKS - flight);
            const y = y0 + (y1 - y0) * u + 0.16 * p;
            this.puffs.add(x0 + (x1 - x0) * u + WIND_X * 0.5 * p, y, z0 + (z1 - z0) * u + WIND_Z * 0.5 * p, 0.09 + 0.24 * Math.sqrt(p) + 0.05 * scatter(seed, k + 60),
                ROCKET_SMOKE, 0.62 * Math.max(0, 1 - p) ** 1.4, scatter(seed, k + 90), p, 1.1 * Math.max(0, 1 - since * 0.5), y - floor);
        }
    }

    // Why: 炮弹落地炸开，掀起一圈尘土和一道冲击波，留下带隆起边缘的弹坑，弹坑和焦痕停留约 7 秒后淡去；落进河谷和浅滩时溅起水花、荡开涟漪，不留弹坑（《引擎实现说明》8.9）。
    private impact(seed: number, x: number, y: number, z: number, after: number, heights: Heights, actors: Actors, ticksPerSecond: number): void {
        const fade = Math.min((CRATER_TICKS - after) / 40, 1);
        const ground = groundAt(heights, x, z);
        const wet = this.wet(heights, x, z);
        if (wet) {
            for (let k = 0; k < 2; k += 1) {
                const ripple = after - k * 4;
                if (ripple >= 0 && ripple < 24) {
                    this.ripples.add(x, z, 0.6 + ripple * 0.12, 0.08, 0.57 * (1 - ripple / 24));
                }
            }
        } else {
            this.decals.scar(x, z, 1.77, after, fade);
        }
        for (let k = 0; k < 6; k += 1) {
            const age = after - k * 0.6;
            if (age < 0 || age >= SMOKE_TICKS) {
                continue;
            }
            const p = age / SMOKE_TICKS;
            const angle = scatter(seed, 600 + k) * Math.PI * 2;
            const spread = (0.3 + 1.3 * scatter(seed, 620 + k)) * Math.min(p * 4, 1);
            const carry = 1.2 * p;
            const lift = wet ? 2.6 * Math.sin(Math.min(p * 2, 1) * Math.PI * 0.5) * (1 - p * 0.6) : 1.9 * p;
            const rise = 0.3 + lift * (0.6 + 0.6 * scatter(seed, 640 + k));
            this.puffs.add(x + Math.cos(angle) * spread + WIND_X * carry, Math.max(ground, LEVEL.water) + rise, z + Math.sin(angle) * spread + WIND_Z * carry, 0.45 + 0.95 * p, wet ? SPRAY : this.dustColor, (wet ? 0.65 : 0.55) * (1 - p) * Math.min(age / 2, 1), scatter(seed, 660 + k), p * 3, 0.27 * (1 - p), rise);
        }
        if (after < BLAST_TICKS + SMOKE_TICKS) {
            this.blast(seed, x, y + 0.3, z, 1.1, after, 4, heights, actors, ticksPerSecond);
        }
    }

    private tracer(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, progress: number, heavy: boolean, color: Srgb, flare: number): void {
        const tail = Math.max(progress - 0.11 - 0.21 * flare, 0);
        const light = (0.58 + 0.42 * flare) * (heavy ? 1 : 0.86);
        const tx = x0 + (x1 - x0) * progress;
        const ty = y0 + (y1 - y0) * progress;
        const tz = z0 + (z1 - z0) * progress;
        const head = progress * 0.65 + tail * 0.35;
        this.tracers.add(x0 + (x1 - x0) * tail, y0 + (y1 - y0) * tail, z0 + (z1 - z0) * tail, tx, ty, tz, heavy ? 0.064 : 0.015, 1.09, color, 0.59 * light);
        this.tracers.add(x0 + (x1 - x0) * head, y0 + (y1 - y0) * head, z0 + (z1 - z0) * head, tx, ty, tz, heavy ? 0.051 : 0.012, 0.85, BLAST_CORE, 0.98 * light);
        this.glows.add(tx, ty, tz, heavy ? 0.241 : 0.121, color, 0.92 * light);
    }

    private lob(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, progress: number, color: Srgb): void {
        const apex = MathUtils.clamp(Math.hypot(x1 - x0, z1 - z0) * 0.22, 1.2, 7);
        const tail = Math.max(progress - 0.5, 0);
        const segments = 6;
        let px = x0 + (x1 - x0) * tail;
        let py = y0 + (y1 - y0) * tail + apex * 4 * tail * (1 - tail);
        let pz = z0 + (z1 - z0) * tail;
        for (let k = 1; k <= segments; k += 1) {
            const t = tail + ((progress - tail) * k) / segments;
            const nx = x0 + (x1 - x0) * t;
            const ny = y0 + (y1 - y0) * t + apex * 4 * t * (1 - t);
            const nz = z0 + (z1 - z0) * t;
            this.tracers.add(px, py, pz, nx, ny, nz, 0.114, 1.55, color, 0.17 + (0.79 * k) / segments);
            px = nx;
            py = ny;
            pz = nz;
        }
        this.glows.add(px, py, pz, 0.5, color, 1);
    }

    private deaths(view: View, scene: Scene, heights: Heights, actors: Actors, power: Power): void {
        const cell = scene.map.cell;
        eachRecent(view, WRECK_TICKS, (frame, age) => {
            const events = frame.events;
            for (let row = 0; row < events.rows; row += 1) {
                if (events.what[row] !== CODES.what.vanished || !pointVisible(view, events.x[row]!, events.y[row]!)) {
                    continue;
                }
                const x = events.x[row]! / cell;
                const z = events.y[row]! / cell;
                if (events.class[row] === CODES.class.structure) {
                    this.collapse(view, scene, heights, actors, power, frame, row, x, z, age);
                } else {
                    this.wreck(view, scene, heights, actors, frame, row, x, z, age);
                }
            }
        });
    }

    // 这辆车掉进了河里：同一个 tick 塌掉的桥原来托着它。
    private drowned(view: View, scene: Scene, frame: Frame, x: number, z: number): boolean {
        const { events } = frame;
        const { cell } = scene.map;
        const bridge = scene.structure_kinds.indexOf("bridge");
        for (let i = 0; i < events.rows; i += 1) {
            if (events.what[i] !== CODES.what.vanished || events.class[i] !== CODES.class.structure || events.kind[i] !== bridge) continue;
            const span = ruleSpan(events.x[i]! / cell, events.y[i]! / cell, this.deckBefore(view, frame.tick, events.id[i]!));
            if ((onDeck([span], x, z) ?? -1) >= 0) return true;
        }
        return false;
    }

    private deckBefore(view: View, tick: number, id: number): number {
        const structures = view.frame(tick - 1)?.structures;
        const index = structures === undefined ? -1 : findIndex(structures.id, structures.rows, id);
        return index < 0 ? CODES.deck.across : structures!.deck[index]!;
    }

    // Why: 被打下来的直升机一路拖着火和黑烟，烟团留在冒出来的地方；坠落的路线由时间直接算出，跳转后烟的位置不变。
    private falling(view: View, tick: number, id: number, heights: Heights, x: number, z: number, height: number, elapsed: number): void {
        const { trace } = this;
        const ground = groundAt(heights, x, z);
        const burst = elapsed / 0.6;
        if (burst < 1) {
            const y = ground + height + 0.8;
            this.glows.add(x, y, z, 1.7, BLAST_CORE, 1.5 * (1 - burst));
            this.flashes.add(x, y, z, 3.4 * (1 - burst), FIRE_LIGHT);
            for (let k = 0; k < 5; k += 1) {
                const a = scatter(id, 300 + k) * 6.283;
                const r = (0.2 + 0.75 * Math.sqrt(burst)) * scatter(id, 310 + k);
                this.flames.add(x + r * Math.cos(a), y + 0.4 * r, z + r * Math.sin(a), 0.5 + 0.65 * burst, 1.3 * (1 - burst), scatter(id, 320 + k), burst, height);
            }
        }
        for (let k = 0; k < 30; k += 1) {
            const born = 0.055 * k;
            const age = elapsed - born;
            if (age < 0 || age > 1.9) continue;
            trace.x = x;
            trace.z = z;
            if (this.crash.plunge(view, tick, id, heights, trace, height, PLUNGE_TURNS, born) >= 0) break;
            const p = age / 1.9;
            const y = trace.y + 0.8 + 0.7 * age;
            this.puffs.add(trace.x + WIND_X * age * 0.7, y, trace.z + WIND_Z * age * 0.7, 0.32 + 0.95 * Math.sqrt(p), k % 3 ? SOOT : SMOKE, 0.82 * (1 - p), scatter(id, 340 + k), p * 2, 1.5 * Math.max(0, 1 - age * 4), y - this.crash.ground);
            if (age < 0.3) this.fires.add(trace.x, trace.y + 0.8, trace.z, 0.55 * (1 - age / 0.3), 1.1, scatter(id, 380 + k), age * 3, trace.y + 0.8 - this.crash.ground);
        }
    }

    private wreck(view: View, scene: Scene, heights: Heights, actors: Actors, frame: Frame, row: number, x: number, z: number, age: number): void {
        const events = frame.events;
        const id = events.id[row]!;
        const kind = scene.unit_kinds[events.kind[row]!] ?? "";
        if (!actors.covers(x, z)) return;
        const pixels = this.pixelsAt(x, 0, z, 1);
        const close = this.governor.settings.detail && pixels >= 24;
        if (isSoldier(kind)) {
            if (close && (this.snow || pixels > 38)) {
                const speed = (scene.rules.units[kind]?.speed ?? 0) / scene.map.cell;
                const rate = stepRate(id, cadence(speed, shoulderWidth(id)));
                const stride = phaseAt(id, view.time / scene.ticksPerSecond, rate);
                this.groundEffects.steps(view, heights, id, stride, rate, frame.tick - 1, this.snow !== undefined);
            }
            if (age > REST_TICKS) return;
        }
        const pool = close && !isSoldier(kind) ? actors.pool("u:" + kind + "-detail", () => closeModel(kind, scene), 64) : this.unitPool(actors, scene, kind);
        const ground = groundAt(heights, x, z);
        const delay = killFlight(scene, frame, id);
        const where = this.where;
        where.x = x;
        where.z = z;
        where.yaw = -facingBefore(view, frame.tick, id);
        where.width = 1;
        where.aim = 0;
        where.spin = 0;
        where.kick = 0;
        where.raise = 0;
        where.stride = 0;
        where.gait = 0;
        where.sway = 0;
        where.travel = 0;
        where.suspension = 0;
        where.fill = 1;
        if (isSoldier(kind) && this.governor.settings.detail && this.pixelsAt(x, ground, z, 1) >= 5.5) {
            const elapsed = (age - delay) / scene.ticksPerSecond;
            const sink = MathUtils.smoothstep(age, REST_TICKS - 19, REST_TICKS);
            const body = this.downed.place(view, frame, row, heights, pool.model, this.impulses, elapsed, 0.57 * sink);
            where.fallen = body;
            where.y = ground;
            where.rise = 1;
            this.tints.body = (this.snow ? WINTER_COATS : UNIFORMS)[id % UNIFORMS.length]!;
            this.tints.team = this.paletteOf(scene, events.owner[row]!).team;
            this.tints.light = DARK_LAMP;
            const near = this.pixelsAt(x, ground, z, 1) >= 24;
            const remains = near ? actors.pool("u:" + kind + "-detail", () => closeModel(kind), 64) : pool;
            remains.add(where, this.tints);
            this.anchorPose(remains, id);
            const variant = id % UNIFORMS.length;
            if (near && variant < 5) {
                const radio = variant < 2;
                actors.pool(radio ? "radio" : "bedroll", () => fieldKit(radio), 64).add(where, this.tints);
            }
            where.fallen = null;
            if (age < delay) return;
            const { center } = body;
            if (near && body.landed && elapsed >= body.landed) {
                this.decals.pressure.press(center.x, center.z, center.x, center.z, 0.52, 0.92 * (1 - sink));
            }
            if (near && this.decals.pixel < 0.081) dragMarks(body, this.decals, this.snow !== undefined, 1 - sink);
            if (!this.wet(heights, center.x, center.z)) this.decals.soft(center.x, center.z, 0.58, RUT, 0.59 * (1 - sink));
            this.groundEffects.landing(heights, body, elapsed, this.snow !== undefined);
            return;
        }
        if (age < delay && isSoldier(kind)) {
            where.y = ground;
            where.rise = 1;
            this.tints.body = WHITE;
            this.tints.team = this.paletteOf(scene, events.owner[row]!).team;
            this.tints.light = DARK_LAMP;
            pool.add(where, this.tints);
            return;
        }
        if (isSoldier(kind)) {
            const t = (age - delay) / 21;
            if (t >= 1) return;
            const wet = this.wet(heights, x, z);
            const base = Math.max(ground, LEVEL.water);
            for (let k = 0; k < 4; k++) {
                const a = scatter(id, k) * Math.PI * 2;
                const d = 0.13 + t * 0.34;
                const h = 0.08 + (0.19 + 0.47 * scatter(id, k + 13)) * Math.sqrt(t);
                this.puffs.add(x + d * Math.cos(a) + WIND_X * t, base + h, z + d * Math.sin(a) + WIND_Z * t, 0.24 + 0.48 * t, wet ? SPRAY : this.dustColor, 0.6 * (1 - t), scatter(id, k + 31), t * 1.36, 0.2 * (1 - t), h);
            }
            if (!wet) this.decals.soft(x, z, 0.48, RUT, 0.44 * (1 - t));
            return;
        }
        const sink = MathUtils.smoothstep(age, SINK_FROM_TICKS, WRECK_TICKS) * pool.model.height;
        const elapsed = (age - delay) / scene.ticksPerSecond;
        const aloft = this.flies(scene, kind);
        const drowned = !aloft && this.drowned(view, scene, frame, x, z);
        const height = aloft ? this.airspace!.over(view, frame, x, z) + layer(id) - ground : drowned ? Math.max(0, DECK - ground) : 0;
        // 掉到地面以后过了多少秒，本来就在地上的从被打掉时算起。
        const landed = height > 0 ? this.crash.plunge(view, frame.tick, id, heights, where, height, aloft ? PLUNGE_TURNS : 0, elapsed) : elapsed;
        if (aloft) {
            const run = MathUtils.clamp(elapsed, 0, ROTOR_STOP_SECONDS);
            where.spin = id + ROTOR.speed * ((frame.tick - 1 + Math.min(age, delay)) / scene.ticksPerSecond + run - run * run / (2 * ROTOR_STOP_SECONDS));
        }
        if (height > 0 && landed < 0) {
            this.crash.colors(this.tints, WHITE, this.paletteOf(scene, events.owner[row]!).team, CHARRED, drowned ? 0 : elapsed);
            pool.add(where, this.tints);
            this.tints.burn = 0;
            where.pivot = null;
            if (aloft && elapsed >= 0) this.falling(view, frame.tick, id, heights, x, z, height, elapsed);
            return;
        }
        this.crash.sample(view, frame.tick, id, kind, heights, where, landed, sink);
        if (!aloft && pixels > 9 && this.governor.settings.detail) {
            wheelMarks(view, heights, this.decals, this.snow !== undefined, id, kind, where.x, where.z, frame.tick - 1);
        }
        this.crash.colors(this.tints, WHITE, this.paletteOf(scene, events.owner[row]!).team, CHARRED, drowned ? 0 : elapsed);
        pool.add(where, this.tints);
        this.tints.burn = 0;
        where.pivot = null;
        if (age < delay) return;
        const cx = where.x;
        const cz = where.z;
        const base = this.crash.ground;
        if (drowned) {
            this.splash(id, cx, cz, landed);
            return;
        }
        if (aloft) this.falling(view, frame.tick, id, heights, x, z, height, elapsed);
        if (close && this.crash.slide > 0.15 && !this.wet(heights, cx, cz)) {
            const shadow = 1 - MathUtils.smoothstep(age, SINK_FROM_TICKS, WRECK_TICKS);
            this.decals.soft(cx, cz, 0.92, RUT, 0.69 * shadow);
            if (elapsed < 0.72) this.fire.earth(id, cx, base + 0.041, cz, elapsed * 0.73, true, this.snow !== undefined);
        }
        const [bx, bz] = aloft ? [cx, cz] : [x, z];
        const since = landed * scene.ticksPerSecond;
        if (!this.wet(heights, bx, bz)) this.decals.scar(bx, bz, 1.96, since, Math.min((WRECK_TICKS - age) / 30, 1));
        this.blast(id, bx, (aloft ? base : ground) + pool.model.height * 0.4, bz, aloft ? 1.7 : 1.3, since, 6, heights, actors, scene.ticksPerSecond);
        this.smolder(id, cx, base, cz, pool.model.height * 0.41, 0.7, since, scene.ticksPerSecond);
    }

    // 车掉进水里溅起的水柱和一圈圈涟漪。
    private splash(seed: number, x: number, z: number, seconds: number): void {
        if (seconds > 1.6) return;
        for (let k = 0; k < 3; k += 1) {
            const ripple = seconds - 0.17 * k;
            if (ripple >= 0) this.ripples.add(x, z, 0.5 + 2.1 * ripple, 0.11, 0.8 * Math.max(0, 1 - ripple / 1.5));
        }
        const p = seconds / 0.95;
        if (p >= 1) return;
        for (let k = 0; k < 16; k += 1) {
            const angle = scatter(seed, 400 + k) * 6.283;
            const reach = (0.25 + 1.15 * scatter(seed, 420 + k)) * Math.sqrt(p);
            const rise = Math.max(0.05, (2.1 + 2.6 * scatter(seed, 440 + k)) * p * (1 - p) * 1.7);
            this.puffs.add(x + reach * Math.cos(angle), LEVEL.water + rise, z + reach * Math.sin(angle), 0.24 + 0.5 * p, SPRAY, 0.78 * (1 - p), scatter(seed, 460 + k), p, 0, rise);
        }
    }

    private collapse(view: View, scene: Scene, heights: Heights, actors: Actors, power: Power, frame: Frame, row: number, x: number, z: number, age: number): void {
        const events = frame.events;
        const id = events.id[row]!;
        const kind = scene.structure_kinds[events.kind[row]!] ?? "";
        const guise = this.guise(kind, x, z);
        const pool = this.structurePool(actors, scene, guise);
        const size = scene.rules.structures[kind]?.size ?? 4;
        const bridge = kind === "bridge";
        const deck = bridge ? this.deckBefore(view, frame.tick, id) : CODES.deck.none;
        const ground = bridge ? LEVEL.river : groundAt(heights, x, z);
        const built = events.value[row] === 1;
        const height = pool.model.height;
        const after = age - killFlight(scene, frame, id);
        if (built && kind === "tree" && this.timber?.add(id, x, ground - 0.04, z, this.pixelsAt(x, ground, z, 1),
            1 - 0.53 * MathUtils.smoothstep(after, 0, 18), after / scene.ticksPerSecond, heights)) return;
        const where = this.where;
        where.x = x;
        where.z = z;
        where.yaw = bridge ? bridgeYaw(deck) : this.facing(kind, x, z);
        where.width = 1;
        where.aim = -aimBefore(view, power, frame.tick, id);
        where.spin = 0;
        where.kick = 0;
        where.raise = 0;
        where.stride = 0;
        where.gait = 0;
        where.sway = 0;
        where.travel = 0;
        where.suspension = 0;
        where.fill = 1;
        if (built && bridge) this.bridges!.show(ruleSpan(x, z, deck), after >= 0);
        if (built && after < 0) {
            if (bridge) return;
            where.y = ground - 0.04;
            where.rise = 1;
            this.tints.body = WHITE;
            this.tints.team = this.paletteOf(scene, events.owner[row]!).team;
            this.tints.light = DARK_LAMP;
            pool.add(where, this.tints);
            return;
        }
        if (after < 0) {
            return;
        }
        if (built) {
            const ruins = actors.pool("ruin:" + guise, () => fractured(bridge ? bridgeModel(true) : pool.model), 12);
            const settle = Math.max(0, age - SINK_FROM_TICKS) / (WRECK_TICKS - SINK_FROM_TICKS);
            where.y = ground - 0.04 - settle * Math.min(height, 3.4);
            where.fall = after / scene.ticksPerSecond;
            where.rubble = heights;
            where.sway = scatter(id, 571) * 2 - 1;
            where.rise = 1;
            ruins.add(where, bridge ? SPLINTERED : CHARRED);
            if (where.fall < 1.85 && this.governor.settings.detail && this.pixelsAt(x, ground, z, size) > 84 && inFrame(this.camera, x, ground, z, size * 2)) {
                const hit = this.rubble;
                for (const [i, component] of ruins.model.pieces.entries()) {
                    if (component.motion !== "fall") continue;
                    hit.landing(component, where);
                    const age = where.fall - hit.hit;
                    if (age <= 0 || age >= 0.53) continue;
                    const wet = this.wet(heights, hit.contactX, hit.contactZ);
                    const y = wet ? LEVEL.water : hit.contactY;
                    this.fire.earth(id + 431 * i, hit.contactX, y + 0.093, hit.contactZ, age, true, wet || this.snow !== undefined);
                    if (wet) this.ripples.add(hit.contactX, hit.contactZ, 0.31 + age * 2.2, 0.082, 0.75 * (1 - age / 0.53));
                }
            }
            where.rubble = null;
        }
        if (built && bridge) {
            this.blast(id, x, DECK + 0.3, z, 3.4, after, 14, heights, actors, scene.ticksPerSecond);
            const { dx, dz, half } = ruleSpan(x, z, deck);
            for (const side of [-1, 1]) {
                this.splash(id + side, x + side * 1.3 * dx, z + side * 1.3 * dz, after / scene.ticksPerSecond - 0.25);
                const reach = side * (half - APPROACH);
                this.smolder(id + side, x + reach * dx, DECK, z + reach * dz, 0.1, 0.62, after, scene.ticksPerSecond);
            }
            return;
        }
        if (!this.wet(heights, x, z)) this.decals.scar(x, z, size * (built ? 1.18 : 0.71), after, Math.min((WRECK_TICKS - age) / 30, 1));
        this.blast(id, x, ground + (built ? height * 0.35 : 0.6), z, built ? Math.max(size, 3) : size * 0.5, built ? after : after * 1.42, built ? 18 : 6, heights, actors, scene.ticksPerSecond);
        this.smolder(id, x, ground, z, built ? height * 0.2 : 0.2, built ? Math.max(size * 0.45, 1.4) : 0.57, built ? after : after * 2.4, scene.ticksPerSecond);
    }

    // Why: 火团、闪光、冲击波、烟、火星和碎块只由爆炸后的时间和事件编号算出，不保存粒子状态，跳转和倒退时画面一致；火团在 1 秒多里膨胀、上升、冷却，同时照亮周围（《引擎实现说明》8.5、8.9）。
    private blast(seed: number, x: number, y: number, z: number, size: number, ticks: number, pieces: number, heights: Heights, actors: Actors, ticksPerSecond: number): void {
        const seconds = ticks / ticksPerSecond;
        const elevation = y - Math.max(groundAt(heights, x, z), LEVEL.water);
        if (!inFrame(this.camera, x, y, z, size * 5 + 8)) return;
        if (this.governor.settings.detail && seconds < 3.03) {
            const pixels = this.pixelsAt(x, y, z, size);
            if (pixels > 29) {
                const wet = this.wet(heights, x, z);
                if (seconds < 1.28 && !wet) gust(this.uniforms!, x, z, Math.min(4.2, size), seconds);
                this.fire.burst(seed, x, y, z, size, seconds, wet, heights, pixels);
                if (!wet && pixels > 38) {
                    if (seconds < 1.41) this.fire.eject(seed, x, y - elevation, z, size, seconds, this.snow !== undefined, pixels > 96);
                    const spread = Math.min(size, 3.58) * Math.min(1.9, 0.44 + seconds * 1.61);
                    const shade = Math.min(seconds * 4, 1) * (1 - seconds / 3.03);
                    this.decals.soft(x + spread * 0.81, z - spread * 0.23, spread * 1.37, RUT, 0.58 * shade);
                }
            }
        }
        if (ticks < 5) {
            this.glows.add(x, y, z, size * 0.36, BLAST_CORE, 0.38 * (1 - ticks / 5));
        }
        const fire = Math.min(size, 3.35);
        const lasting = BLAST_SECONDS + 0.32 * fire;
        if (seconds < lasting) {
            const t = seconds / lasting;
            const carry = 0.9 * fire * t * t;
            this.combustion.add(x + WIND_X * carry, y - elevation, z + WIND_Z * carry, fire * 1.12, t, scatter(seed, 280));
        }
        if (ticks < FIRE_TICKS) {
            const t = ticks / FIRE_TICKS;
            const rise = fire * (0.081 + 0.73 * t);
            this.flashes.add(x, y + 0.18 * rise, z, fire * (3.36 * (1 - t) * (1 - t) + 0.92 * (1 - t)), FIRE_LIGHT);
            if (this.optics.cinematic) this.post.heat(this.camera, x, y + rise + fire * 0.6, z, fire * (1 - t * t));
        }
        if (ticks < SHOCK_TICKS) {
            this.decals.ring(x, z, size * (0.3 + 1.2 * (ticks / SHOCK_TICKS)), 0.16 * size, SHOCK, 0.085 * (1 - ticks / SHOCK_TICKS), 1);
        }
        if (ticks < 16 && size > 1.1) {
            const fraction = ticks / 16;
            const spread = size * (0.37 + 1.09 * Math.sqrt(fraction));
            const wet = this.wet(heights, x, z);
            for (let k = 0; k < 11; k += 1) {
                const angle = k * 2.39996 + seed;
                const r = spread * (0.76 + 0.39 * scatter(seed, 921 + k));
                const dx = x + Math.cos(angle) * r;
                const dz = z + Math.sin(angle) * r;
                const base = Math.max(LEVEL.water, groundAt(heights, dx, dz));
                const cloudSize = size * (0.31 + 0.30 * fraction) * (0.64 + 0.55 * scatter(seed, 939 + k));
                this.puffs.add(dx, base + cloudSize * 0.22, dz, cloudSize, wet ? SPRAY : this.dustColor, 0.72 * (1 - fraction), scatter(seed, 960 + k), fraction, 0.53 * (1 - fraction), cloudSize * 0.22);
            }
        }
        const puffs = Math.max(4, Math.round(size * 2.2));
        for (let k = 0; k < puffs; k += 1) {
            const age = ticks - 2 - k * 1.5;
            if (age < 0 || age >= SMOKE_TICKS) {
                continue;
            }
            const p = age / SMOKE_TICKS;
            const angle = scatter(seed, k) * Math.PI * 2;
            const drift = size * (0.22 + 0.41 * scatter(seed, k + 17)) * (0.75 + 0.5 * p);
            const carry = size * 1.67 * p;
            this.puffs.add(x + Math.cos(angle) * drift + WIND_X * carry, y + size * (0.3 + 1.4 * p), z + Math.sin(angle) * drift + WIND_Z * carry, size * (0.49 + 0.71 * p), SMOKE, 0.84 * (1 - p) * Math.min(age / 3, 1), scatter(seed, k + 500), p * 2, 1.33 * Math.max(0, 1 - ticks / FIRE_TICKS), elevation + size * (0.3 + 1.4 * p));
        }
        if (ticks < EMBER_TICKS) {
            const close = this.governor.settings.detail && this.pixelsAt(x, y, z, size) >= 72;
            const count = Math.min(close ? 64 : 21, 5 + Math.round(size * (close ? 14 : 5)));
            for (let k = 0; k < count; k += 1) {
                const angle = scatter(seed, 700 + k) * Math.PI * 2;
                const speed = size * (1.2 + 4.1 * scatter(seed, 725 + k));
                const up = 3 + 8 * scatter(seed, 750 + k);
                const dx = Math.cos(angle) * speed;
                const dz = Math.sin(angle) * speed;
                const ex = x + dx * seconds;
                const ez = z + dz * seconds;
                const ey = y + up * seconds - 0.5 * GRAVITY * seconds * seconds;
                if (ey < groundAt(heights, ex, ez)) continue;
                const strength = (1 - ticks / EMBER_TICKS) * (0.45 + scatter(seed, 784 + k));
                const fine = k >= 16;
                const tail = Math.max(0, seconds - (fine ? 0.006 : 0.022) - 0.026 * scatter(seed, 813 + k));
                const ty = y + up * tail - 0.5 * GRAVITY * tail * tail;
                this.tracers.add(x + dx * tail, ty, z + dz * tail, ex, ey, ez, fine ? 0.012 : 0.023, fine ? 0.47 : 0.65, BLAST, strength);
                this.glows.add(ex, ey, ez, fine ? 0.043 : 0.040 + 0.014 * size, BLAST_CORE, 0.69 * strength);
            }
        }
        if (ticks >= DEBRIS_TICKS) {
            return;
        }
        const pool = actors.pool("debris", debrisModel, DEBRIS_CAPACITY);
        const sink = MathUtils.smoothstep(ticks, DEBRIS_TICKS - 13, DEBRIS_TICKS);
        const close = this.governor.settings.detail && this.pixelsAt(x, y, z, size) > 36;
        const shards = this.debris.at(heights, seed, x, y, z, size, pieces);
        for (let k = 0; k < shards.length; k++) {
            const fragment = shards[k]!;
            const { water, landing, end } = fragment;
            const at = water ? end : landing;
            const dt = seconds - at.t;
            if (close && dt >= 0 && dt < 0.38) {
                const u = dt / 0.38;
                if (water) this.ripples.add(at.x, at.z, 0.078 + u * 0.63, 0.046, 0.54 * (1 - u));
                const rise = 0.044 + 0.29 * Math.sqrt(u);
                this.puffs.add(at.x + 0.031 * u * at.vx, at.y + rise, at.z + 0.031 * u * at.vz, 0.083 + 0.23 * u,
                    water ? SPRAY : this.dustColor, 0.67 * (1 - u), scatter(seed, k + 380), u, 0, rise);
            }
            if (water && dt > 0.29) continue;
            fragment.sample(this.shard, this.debris.pivot, seconds, sink);
            if (close && !water && dt >= 0) this.decals.soft(this.shard.x, this.shard.z, fragment.width * 0.88, RUT, 0.76 * (1 - sink));
            pool.add(this.shard, CHARRED);
        }
    }

    // Why: 残骸和废墟上冒烟、烧着残火：烟团在一个周期里从残骸升起、随风飘远，扬起时刻早于残骸出现的烟团不画，烟柱是逐渐长高的；火和烟随残骸的年龄减弱。
    private smolder(seed: number, x: number, ground: number, z: number, elevation: number, size: number, after: number, ticksPerSecond: number): void {
        if (after >= WRECK_TICKS || !inFrame(this.camera, x, ground, z, size * 5 + 8)) return;
        const y = ground + elevation;
        const seconds = after / ticksPerSecond;
        const fade = Math.min((WRECK_TICKS - after) / 30, 1);
        const column = 7 + Math.round(size * 3);
        const period = 2.6;
        for (let k = 0; k < column; k += 1) {
            const p = (seconds / period + k / column + scatter(seed, 800 + k)) % 1;
            if (p * period > seconds) {
                continue;
            }
            const phase = p * 5.6 + scatter(seed, 820 + k) * 6.28;
            const carry = size * (0.4 + 2.8 * p) * p;
            const swirl = size * (0.14 + 0.79 * p) * (0.45 + 0.55 * scatter(seed, 825 + k));
            const sx = x + Math.cos(phase) * swirl + WIND_X * carry;
            const sz = z + Math.sin(phase) * swirl + WIND_Z * carry;
            const rise = size * (0.24 + (2.34 + scatter(seed, 890 + k)) * p);
            const width = size * (0.33 + 1.01 * p) * (0.68 + 0.61 * scatter(seed, 913 + k));
            const alpha = 0.68 * (1 - p) * Math.min(p * 6, 1) * fade;
            const heat = 0.71 * Math.max(0, 1 - 2 * p) * Math.max(0, 1 - after / BURN_TICKS);
            this.puffs.add(sx, y + rise, sz, width, k % 4 === 0 ? SMOKE : SOOT, alpha, scatter(seed, 840 + k), p * 2.6, heat, elevation + rise);
        }
        if (after >= BURN_TICKS) {
            return;
        }
        const heat = Math.sqrt(1 - after / BURN_TICKS) * 1.04;
        const fires = 3 + Math.round(size * 2.3);
        for (let k = 0; k < fires; k += 1) {
            const angle = scatter(seed, 860 + k) * Math.PI * 2;
            const reach = size * 0.94 * Math.sqrt(scatter(seed, 880 + k));
            const flicker = 0.75 + 0.25 * Math.sin(seconds * 9 + k * 2.1);
            const width = size * (0.21 + scatter(seed, 820 + k) * 0.29) * flicker * (0.45 + 0.55 * heat);
            this.fires.add(x + Math.cos(angle) * reach, y + width * 0.6, z + Math.sin(angle) * reach, width, (0.55 + 0.45 * heat) * flicker, scatter(seed, 900 + k), seconds * 2 + k, elevation + width * 0.6);
        }
        if (this.governor.settings.detail && this.pixelsAt(x, y, z, size) > 24) {
            if (this.optics.cinematic) this.post.heat(this.camera, x, y + size * 0.76, z, size * heat);
            for (let k = 0; k < 28; k++) {
                const f = (seconds * (0.69 + scatter(seed, 1210 + k) * 0.86) + scatter(seed, 1226 + k)) % 1;
                const arc = scatter(seed, 1250 + k) * 6.283 + f * 2.1;
                const h = size * f * (0.68 + 1.44 * scatter(seed, 1280 + k));
                const d = size * (0.31 + 0.21 * Math.sin(3.9 * f + k));
                const ex = x + Math.cos(arc) * d + WIND_X * f * size;
                const ez = z + Math.sin(arc) * d + WIND_Z * f * size;
                const glow = Math.sin(f * Math.PI) * heat;
                const salt = scatter(seed, 1341 + k);
                this.cinders.add(ex, y + h, ez, 0.022 * size, 0.056 * size, -0.029 * size, 0.004 + 0.011 * salt, k % 5 ? heat : 0, glow, salt);
            }
        }
        this.flashes.add(x, y, z, size * 1.49 * heat, FIRE_LIGHT);
    }

    // Why: 导弹整局威力最大，从点火、飞越到落地全程公开（规则 5.10）。位置只由剩余的飞行时间算出，暂停和跳转后一致。
    private strikes(view: View, scene: Scene, heights: Heights, actors: Actors): void {
        const rules = scene.rules.strike;
        if (rules === undefined) return;
        const { cell } = scene.map;
        const rows = view.next.strikes;
        const flight = rules.flight_ms / 1000;
        const { launch, target, nose, tail, where, attitude } = this;
        for (let i = 0; i < rows.rows; i += 1) {
            const seconds = airborneSeconds(view, i);
            if (seconds < 0) continue;
            launch.set(rows.from_x[i]! / cell, 0, rows.from_y[i]! / cell);
            target.set(rows.x[i]! / cell, 0, rows.y[i]! / cell);
            const pad = groundAt(heights, launch.x, launch.z);
            launch.y = pad + LAUNCH_LEVEL;
            target.y = groundAt(heights, target.x, target.z);
            const progress = seconds / flight;
            const radius = rules.radius / cell;
            const beat = 0.62 + 0.38 * Math.sin(seconds * (flight - seconds < 3 ? 19 : 6.5));
            const line = Math.max(this.decals.pixel * 1.8, 0.26);
            this.decals.disc(target.x, target.z, radius, DANGER, 0.05 + 0.09 * beat);
            this.decals.ring(target.x, target.z, radius, line, DANGER, beat, 1);
            this.decals.ring(target.x, target.z, radius * Math.max(0.04, 1 - progress), line, DANGER, 0.85, 1);
            for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
                this.decals.line(target.x + dx * radius * 0.82, target.z + dz * radius * 0.82, target.x + dx * radius * 1.14, target.z + dz * radius * 1.14, line, DANGER, beat);
            }
            trajectory(tail, launch, target, progress - 0.002);
            trajectory(nose, launch, target, progress + 0.002);
            const heading = Math.atan2(target.z - launch.z, target.x - launch.x);
            const pitch = Math.atan2(nose.y - tail.y, Math.hypot(nose.x - tail.x, nose.z - tail.z));
            trajectory(tail, launch, target, progress);
            const seed = Math.round(launch.x * 31 + launch.z * 7) + Math.round(view.time - seconds * scene.ticksPerSecond);
            attitude.place(tail.x, tail.y, tail.z, -heading, 0, pitch, 0, 0);
            Object.assign(where, pose(), { x: tail.x, y: tail.y, z: tail.z, yaw: -heading, pivot: attitude });
            this.tints.body = WHITE;
            this.tints.team = this.paletteOf(scene, rows.by[i]!).team;
            this.tints.light = DARK_LAMP;
            actors.pool("missile", missile, 8).add(where, this.tints);
            where.pivot = null;
            this.missiles.ignition(seed, launch.x, pad + 0.6, launch.z, seconds);
            this.missiles.plume(seed, seconds, flight, tail, (back) => {
                trajectory(nose, launch, target, (seconds - back) / flight);
                return nose;
            });
        }
        eachRecent(view, Math.floor(CLOUD_SECONDS * scene.ticksPerSecond), (frame, age) => {
            const { events, tick } = frame;
            for (let i = 0; i < events.rows; i += 1) {
                const stopped = events.what[i] === CODES.what.intercepted;
                if (!stopped && events.what[i] !== CODES.what.struck) continue;
                const x = events.x[i]! / cell;
                const z = events.y[i]! / cell;
                const ground = groundAt(heights, x, z);
                const seed = tick * 13 + i;
                const radius = rules.radius / cell;
                if (stopped) {
                    const seconds = age / scene.ticksPerSecond;
                    const from = this.missileAt(view, scene, heights, frame, events.id[i]!);
                    if (from !== undefined && seconds < SHATTER_SECONDS) this.missiles.shatter(seed, from, target.set(x, ground, z), seconds, (px, pz) => groundAt(heights, px, pz));
                    if (seconds < 1.4) this.decals.ring(x, z, radius * (1 + 0.3 * ease(seconds / 1.4)), Math.max(this.decals.pixel * 2, 0.34), this.paletteOf(scene, events.value[i]!).team, 1 - seconds / 1.4, 1);
                    continue;
                }
                this.missiles.cloud(seed, x, Math.max(ground, LEVEL.water), z, age / scene.ticksPerSecond);
                if (!this.wet(heights, x, z)) this.decals.scar(x, z, radius * 0.86, age, Math.min((CLOUD_SECONDS * scene.ticksPerSecond - age) / 30, 1));
                this.blast(seed, x, ground + 1.2, z, radius * 0.56, age, 16, heights, actors, scene.ticksPerSecond);
                for (let k = 0; k < 6; k += 1) {
                    const late = age - 2 - 1.4 * k;
                    if (late < 0) continue;
                    const angle = (k * Math.PI) / 3 + scatter(seed, 5);
                    const bx = x + radius * 0.56 * Math.cos(angle);
                    const bz = z + radius * 0.56 * Math.sin(angle);
                    this.blast(seed + k + 1, bx, groundAt(heights, bx, bz) + 0.5, bz, radius * 0.24, late, 4, heights, actors, scene.ticksPerSecond);
                }
            }
        });
    }

    // Why: 导弹落地时电影镜头跟着抖一下，离得越近抖得越厉害；抖动由落地后的时间算出，不保存状态。
    private tremor(view: View, scene: Scene, placement: Placement): void {
        eachRecent(view, Math.ceil(TREMOR_SECONDS * scene.ticksPerSecond), ({ events }, age) => {
            for (let i = 0; i < events.rows; i += 1) {
                if (events.what[i] !== CODES.what.struck) continue;
                const { focus, distance } = placement;
                const seconds = age / scene.ticksPerSecond;
                const away = Math.hypot(events.x[i]! / scene.map.cell - focus.x, events.y[i]! / scene.map.cell - focus.z) + distance;
                const force = distance * 0.016 * Math.min(1, 60 / away) * (1 - ease(seconds / TREMOR_SECONDS));
                this.camera.position.x += force * Math.sin(seconds * 61);
                this.camera.position.y += force * Math.sin(seconds * 47 + 1.3);
                this.camera.updateMatrixWorld();
            }
        });
    }

    private effects(view: View, scene: Scene, power: Power): void {
        const cell = scene.map.cell;
        eachRecent(view, 16, (frame, age) => {
            const events = frame.events;
            for (let index = 0; index < events.rows; index += 1) {
                const x = events.x[index]!;
                const y = events.y[index]!;
                if (!pointVisible(view, x, y)) {
                    continue;
                }
                const what = events.what[index];
                const team = this.paletteOf(scene, events.owner[index]!).team;
                if (what === CODES.what.claimed || what === CODES.what.promoted) {
                    const claimed = what === CODES.what.claimed;
                    this.decals.ring(x / cell, y / cell, (claimed ? 4 : 0.8) + age * (claimed ? 0.35 : 0.11), claimed ? 0.4 : 0.14, claimed ? team : toLinear(GOLD), 0.95 * (1 - age / 16), 1);
                } else if (what === CODES.what.completed) {
                    this.decals.ring(x / cell, y / cell, 3 + age * 0.15, 0.22, team, 0.8 * (1 - age / 16), 1);
                } else if (what === CODES.what.appeared && events.class[index] === CODES.class.unit && age < 10) {
                    this.decals.ring(x / cell, y / cell, 0.9 + age * 0.06, 0.12, team, 0.7 * (1 - age / 10), 1);
                }
            }
        });
        const dark = toLinear(DARKENED);
        for (const darkening of power.darkenings) {
            if (darkening.age < 20 && pointVisible(view, darkening.x, darkening.y)) {
                this.decals.ring(darkening.x / cell, darkening.y / cell, 2 + darkening.age * 0.2, 0.26, dark, 0.6 * (1 - darkening.age / 20), 1);
            }
        }
        const spread = OUTAGE.spreadCellsPerTick;
        for (const outage of power.outages) {
            if (pointVisible(view, outage.x, outage.y)) {
                this.decals.ring(outage.x / cell, outage.y / cell, 1.5 + outage.age * spread, 0.38, dark, 0.7 * (1 - outage.age / OUTAGE.ticks), 1);
            }
        }
    }

    private props(view: View, scene: Scene, heights: Heights, actors: Actors): void {
        const crystals = this.crystals;
        const hubs = this.hubs;
        if (crystals === undefined || hubs === undefined) {
            return;
        }
        updateCrystals(crystals, view);
        const colors = hubs.instanceColor;
        if (colors === null) {
            return;
        }
        const array = colors.array as Float32Array;
        const owners: (Palette | undefined)[] = [];
        const s = view.next.structures;
        const station = scene.structure_kinds.indexOf("hubstation");
        for (let index = 0; index < s.rows; index += 1) {
            const working = (s.state[index]! & CODES.structure_state.working) !== 0;
            if (s.kind[index] !== station || !working || !visibleTo(s.seen[index]!, s.owner[index]!, scene, view.perspective)) {
                continue;
            }
            const hub = this.hubAt.get(`${s.x[index]},${s.y[index]}`);
            if (hub !== undefined) owners[hub] = this.paletteOf(scene, s.owner[index]!);
        }
        colors.needsUpdate = true;
        const size = scene.rules.structures["hubstation"]?.size ?? 6;
        const pads = actors.pool("pad", () => pad(size / 2), 16);
        const where = pose();
        scene.map.hubs.forEach((site, hub) => {
            const palette = owners[hub];
            array.set(palette?.team ?? HUB_IDLE, hub * 3);
            where.x = site.x / scene.map.cell;
            where.z = site.y / scene.map.cell;
            where.y = groundAt(heights, where.x, where.z);
            pads.add(where, { body: WHITE, team: palette?.team ?? HUB_IDLE, light: palette?.lamp ?? HUB_LAMP, burn: 0 });
        });
        const { wrecks } = view.next;
        for (let i = 0; i < wrecks.rows; i += 1) {
            const metal = wrecks.energy[i]! > 0;
            const seed = wrecks.x[i]! * 31 + wrecks.y[i]!;
            where.x = wrecks.x[i]! / scene.map.cell;
            where.z = wrecks.y[i]! / scene.map.cell;
            where.y = groundAt(heights, where.x, where.z);
            where.yaw = scatter(seed, 5) * 6.28;
            where.width = 0.8 + 0.45 * scatter(seed, 6);
            actors.pool(metal ? "scrap" : "cache", () => salvage(!metal), 32).add(where, metal ? CHARRED : SCAFFOLD);
            if (metal && !this.wet(heights, where.x, where.z)) this.decals.soft(where.x, where.z, 0.85 * where.width, RUT, 0.5);
        }
    }

    lens(lens: Lens): void {
        const { cinematic, bearing, elevation, rise } = this.optics;
        if (cinematic !== lens.cinematic || bearing !== lens.bearing || elevation !== lens.elevation || rise !== lens.rise) this.invalidate();
        Object.assign(this.optics, lens);
        this.overlay.hidden = lens.cinematic;
        this.overlay3d.visible = !lens.cinematic;
    }

    draw(view: View, frameTime: number): void {
        const renderer = this.renderer;
        const scene = this.scene;
        const heights = this.heights;
        const uniforms = this.uniforms;
        const actors = this.actors;
        if (renderer === undefined || scene === undefined || heights === undefined || uniforms === undefined || actors === undefined) {
            return;
        }
        // 多个窗口共用显卡时，回调实际开始的间隔可能掩盖画面时间的跳变。
        if (this.governor.sample(frameTime)) {
            this.applyTier();
        }
        const last = this.last;
        const drawn = this.drawn;
        const { camera, layers } = view;
        this.last = view;
        if (last?.next === view.next && last.time === view.time && last.perspective === view.perspective && last.selected === view.selected
            && drawn.x === camera.x && drawn.y === camera.y && drawn.span === camera.span
            && drawn.network === layers.network && drawn.supply === layers.supply) return;
        const canvas = renderer.domElement;
        const continuous = this.renderScale > 0 && last !== undefined && last.perspective === view.perspective
            && view.time > last.time && view.time - last.time <= scene.ticksPerSecond;
        const scale = this.governor.resolution(frameTime, canvas.width * canvas.height, continuous);
        const ratio = renderer.getPixelRatio() * scale;
        if (this.renderScale !== scale) {
            this.renderScale = scale;
            canvas.dataset.renderScale = String(scale);
            this.cinders.resize(this.width * ratio, this.height * ratio);
        }
        drawn.x = camera.x;
        drawn.y = camera.y;
        drawn.span = camera.span;
        drawn.network = layers.network;
        drawn.supply = layers.supply;
        if (scene.rules.map.bridges !== undefined) this.spans(view, scene, heights);
        this.hover = this.optics.cinematic ? this.hovering(view, scene, heights) : 0;
        const placement = place(this.camera, view.camera, scene.map.cell, this.viewport(), heights, this.optics, this.clearance, this.hover);
        this.placement = placement;
        if (this.optics.cinematic) this.tremor(view, scene, placement);
        this.pixelScale = this.height / (2 * Math.tan(MathUtils.degToRad(FOV_Y / 2)));
        const fog = this.world.fog as Fog;
        fog.near = placement.distance * (this.optics.cinematic ? 1.15 : 1.3);
        fog.far = placement.distance * (this.optics.cinematic ? 5.6 : 5);
        this.skyDome?.follow(this.camera);
        this.updateFog(view, scene, uniforms);
        this.foundations?.update(view);
        this.surface?.screening.update(view, this.camera, placement.focus, this.optics.cinematic);
        uniforms.range.value = placement.distance;
        uniforms.cinematic.value = this.optics.cinematic;
        uniforms.time.value = view.time / scene.ticksPerSecond;
        this.storm?.update(scene, uniforms.time.value);
        this.snow?.update(this.pixelScale * ratio, placement.distance, this.governor.settings.detail);
        const power = powerOf(view, scene);
        const [x0, z0, x1, z1] = this.footprint(placement, scene.map.side);
        if (this.optics.cinematic) {
            const { focus, distance } = placement;
            const half = distance * 1.05 + 6;
            this.fitShadow(focus.x - half, focus.z - half, focus.x + half, focus.z + half);
            this.decals.begin(focus.x - half, focus.z - half, focus.x + half, focus.z + half);
        } else {
            this.fitShadow(x0, z0, x1, z1);
            this.decals.begin(x0, z0, x1, z1);
        }
        uniforms.decalRect.value.copy(this.decals.rect.value);
        this.decals.pressure.begin(heights, placement.focus.x, placement.focus.z, placement.distance, this.governor.settings.grass);
        for (const layer of [this.lines, this.cableGlow, this.tracers, this.glows, this.puffs, this.flames, this.fires, this.combustion, this.cinders, this.badges, this.ripples]) {
            layer.reset();
        }
        uniforms.gustCount.value = 0;
        this.flashes.reset();
        this.post.clearHeat();
        if (this.scenery !== undefined) {
            const grass = this.governor.settings.grass && placement.distance < 216;
            this.scenery.tufts.visible = grass;
            this.scenery.reeds.visible = grass;
            this.scenery.crops.visible = grass && placement.distance < 136;
            this.scenery.herbs.visible = grass && placement.distance < 122;
        }
        this.tiles?.update(this.camera, this.pixelScale * ratio);
        actors.window(x0, z0, x1, z1);
        actors.begin();
        this.timber?.begin(this.governor.settings.shadowMap > 0);
        this.collectFired(view, scene, heights);
        this.altitude.clear();
        this.storm?.bolts(heights, placement.focus.x, placement.focus.z, this.cableGlow, this.glows, this.flashes);
        if (!this.optics.cinematic) this.layers(view, scene);
        this.structures(view, scene, heights, actors, power);
        this.ghosts(view, scene, heights, actors);
        this.attachment.clear();
        this.deaths(view, scene, heights, actors, power);
        this.units(view, scene, heights, actors);
        if (!this.optics.cinematic) this.order(view, scene);
        this.links(view, scene, heights, actors, power);
        this.pulses(view, scene, heights, actors);
        this.shots(view, scene, heights, actors);
        this.strikes(view, scene, heights, actors);
        if (!this.optics.cinematic) this.effects(view, scene, power);
        this.props(view, scene, heights, actors);
        actors.commit();
        this.timber?.commit(uniforms, this.puffs);
        this.decals.pressure.commit();
        for (const layer of [this.lines, this.cableGlow, this.tracers, this.glows, this.puffs, this.flames, this.fires, this.combustion, this.cinders, this.badges, this.ripples]) {
            layer.commit();
        }
        // Why: 上一帧仍在 GPU 执行时，先在 CPU 整理本帧的实例与特效，提交绘制前再等栅栏。
        this.queue?.begin(frameTime);
        uniforms.decalOn.value = this.decals.empty() ? 0 : 1;
        if (!this.decals.empty()) {
            this.decals.render(renderer);
        }
        this.post.render(renderer, this.world, this.overlay3d, this.camera, this.governor.settings.bloom, this.optics.cinematic ? placement.distance : 0, this.sun, uniforms, scale);
        this.queue?.end();
        if (!this.optics.cinematic) this.labels.draw(view, power, this.probeFor(scene, heights));
    }

    private probeFor(scene: Scene, heights: Heights): Probe {
        const cell = scene.map.cell;
        const viewport = this.viewport();
        const point = new Vector3();
        return {
            at: (x, y, lift) => {
                point.set(x / cell, 0, y / cell);
                point.y = groundAt(heights, point.x, point.z) + lift;
                const projected = point.clone().project(this.camera);
                if (projected.z > 1 || projected.z < -1) {
                    return undefined;
                }
                return toCanvas(this.camera, viewport, point);
            },
            pixels: (x, y, cells) => this.pixelsAt(x / cell, groundAt(heights, x / cell, y / cell), y / cell, cells),
            top: (index) => this.tops[index] ?? 0,
        };
    }

    ground(camera: Camera, x: number, y: number): [number, number] {
        const scene = this.scene;
        const heights = this.heights;
        if (scene === undefined || heights === undefined) {
            return toWorld(camera, this.viewport(), x, y);
        }
        const placement = place(this.probe, camera, scene.map.cell, this.viewport(), heights, this.optics, this.clearance, this.hover);
        const minY = this.optics.cinematic ? 0.5 * this.height * (1 - 0.55 * Math.tan(placement.pitch) * this.probe.projectionMatrix.elements[5]!) : -Infinity;
        const point = onPlane(this.probe, this.viewport(), x, Math.max(minY, y), placement.focus.y);
        return [point.x * scene.map.cell, point.z * scene.map.cell];
    }

    project(camera: Camera, x: number, y: number): [number, number] {
        const scene = this.scene;
        const heights = this.heights;
        if (scene === undefined || heights === undefined) {
            return toScreen(camera, this.viewport(), x, y);
        }
        const cell = scene.map.cell;
        place(this.probe, camera, cell, this.viewport(), heights, this.optics, this.clearance, this.hover);
        const point = new Vector3(x / cell, 0, y / cell);
        point.y = groundAt(heights, point.x, point.z);
        return toCanvas(this.probe, this.viewport(), point);
    }

    tilt(x: number, y: number): number {
        const { scene, heights } = this;
        return scene && heights ? sightPitch(heights, x / scene.map.cell, y / scene.map.cell, this.clearance) : 0;
    }

    // Why: 单位按球、建筑按占地方块加造型高度和射线求交，同类里取离镜头最近的；单位优先（《引擎实现说明》8.9）。
    pick(px: number, py: number): Pick {
        const view = this.last;
        const scene = this.scene;
        const heights = this.heights;
        const actors = this.actors;
        if (view === undefined || scene === undefined || heights === undefined || actors === undefined || this.placement === undefined) {
            return { x: 0, y: 0, id: 0 };
        }
        const cell = scene.map.cell;
        const { origin, direction } = rayThrough(this.camera, this.viewport(), px, py);
        const hit = hitGround(heights, origin, direction);
        const result: Pick = { x: hit.x * cell, y: hit.z * cell, id: 0 };
        const center = new Vector3();
        const units = view.next.units;
        let best = Infinity;
        for (let index = 0; index < units.rows; index += 1) {
            if (!visibleUnit(units, index, scene, view.perspective)) {
                continue;
            }
            const kind = scene.unit_kinds[units.kind[index]!] ?? "";
            const height = this.unitPool(actors, scene, kind).model.height;
            center.set(view.units.x[index]! / cell, 0, view.units.y[index]! / cell);
            center.y = this.altitude.get(units.id[index]!) ?? groundAt(heights, center.x, center.z) + height * 0.45;
            const distance = center.distanceTo(origin);
            const radius = Math.max((unitRadius(scene, units.kind[index]!) / cell) * PICK_UNIT_SCALE, (PICK_UNIT_PIXELS * distance) / this.pixelScale);
            const along = center.clone().sub(origin).dot(direction);
            const across = distance * distance - along * along;
            if (along > 0 && across <= radius * radius && along < best) {
                best = along;
                result.id = units.id[index]!;
            }
        }
        if (result.id !== 0) {
            return result;
        }
        const s = view.next.structures;
        for (let index = 0; index < s.rows; index += 1) {
            if (!visibleTo(s.seen[index]!, s.owner[index]!, scene, view.perspective)) {
                continue;
            }
            const x = s.x[index]! / cell;
            const z = s.y[index]! / cell;
            const y = groundAt(heights, x, z);
            const distance = Math.hypot(x - origin.x, y - origin.y, z - origin.z);
            const half = Math.max(s.half[index]! / cell, ((STRUCTURE_MARKER_PIXELS / 2) * distance) / this.pixelScale);
            const top = Math.max(this.tops[index] ?? 0, 0.5);
            const t = slab(origin, direction, x - half, y - 0.5, z - half, x + half, y + top, z + half);
            if (t !== undefined && t < best) {
                best = t;
                result.id = s.id[index]!;
            }
        }
        return result;
    }

    dispose(): void {
        this.actors?.dispose();
        this.environment?.dispose();
        this.snow?.dispose();
        this.decals.dispose();
        for (const layer of [this.lines, this.cableGlow, this.tracers, this.glows, this.puffs, this.flames, this.fires, this.combustion, this.cinders, this.badges, this.ripples]) {
            layer.dispose();
        }
        for (const atlas of [this.flora.needles, this.flora.leaves, this.outcrop, ...Object.values(this.volumes)]) {
            atlas?.color.dispose();
            atlas?.relief.dispose();
        }
        this.world.traverse((object) => {
            if (object instanceof InstancedMesh) object.dispose();
            if (object instanceof Mesh) {
                object.customDepthMaterial?.dispose();
                object.geometry.dispose();
                (object.material as Material).dispose();
            }
        });
        this.surface?.dispose();
        this.foundations?.map.dispose();
        for (const layers of [this.scans, this.facades]) {
            layers?.color.dispose();
            layers?.relief.dispose();
        }
        this.uniforms?.grainMap.value.dispose();
        this.uniforms?.fowMap.value.dispose();
        this.sun.shadow.dispose();
        this.post.dispose();
        this.queue?.dispose();
        this.renderer?.domElement.removeEventListener("webglcontextrestored", this.invalidate);
        this.renderer?.dispose();
        this.renderer?.forceContextLoss();
        this.renderer?.domElement.remove();
        this.labels.dispose();
        this.renderer = undefined;
    }
}

function slab(origin: Vector3, direction: Vector3, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): number | undefined {
    let near = 0;
    let far = Infinity;
    for (const [o, d, low, high] of [
        [origin.x, direction.x, x0, x1],
        [origin.y, direction.y, y0, y1],
        [origin.z, direction.z, z0, z1],
    ] as const) {
        if (Math.abs(d) < 1e-9) {
            if (o < low || o > high) {
                return undefined;
            }
            continue;
        }
        const a = (low - o) / d;
        const b = (high - o) / d;
        near = Math.max(near, Math.min(a, b));
        far = Math.min(far, Math.max(a, b));
        if (near > far) {
            return undefined;
        }
    }
    return near;
}

export async function create(options: RendererOptions, scene: Scene): Promise<Renderer> {
    const season = seasonOf(scene.setup.seed);
    const detailed = options.quality !== "low";
    const [scans, facades, crags, flora, rocks, volumes] = await Promise.all([
        detailed ? loadScans(season) : undefined, detailed ? loadFacades() : undefined, detailed ? loadAtlas("crags", CRAG_SIZE) : undefined,
        loadFlora(season), loadRocks(), loadVolumes(),
    ]);
    return new ThreeRenderer(options, scans, facades, crags, flora, rocks, volumes);
}
