export const SNOW_GLSL = `
vec3 snowField(vec2 p, vec2 biome, float macro, float slope, out float h) {
    vec2 uv = p / side;
    vec4 drifts = texture2D(grainMap, p * 0.031);
    vec4 clods = texture2D(grainMap, snwRotate(p) * 0.172 + (drifts.rg - 0.5) * 0.054);
    vec4 crust = texture2D(grainMap, p * vec2(0.135, 0.361) + 0.053 * drifts.gr);
    vec4 cover = texture2D(coverMap, uv);
    vec4 litter = texture2D(litterMap, snwRotate(p) * 0.115 + drifts.gr * 0.032);
    float near = groundFade(5.3);
    float inside = smoothstep(0.0, 2.0, min(min(p.x, p.y), side - max(p.x, p.y)));
    float path = texture2D(roadMap, uv).r * 3.0 + (1.0 - inside) * 3.0;
    float fleck = 0.47 * clods.g + 0.31 * crust.b + 0.22 * clods.a - 0.5;
    float wind = 0.55 * drifts.g + 0.28 * clods.r + 0.17 * macro - 0.5;
    vec3 tint = vec3(0.665, 0.719, 0.806) * (1.0 + 0.29 * wind + 0.13 * fleck);
    float bank = 1.0 - smoothstep(0.46, 1.72, biome.x + wind * 1.9 + fleck * 0.56);
    float gravel = 1.0 - smoothstep(0.51, 3.3, biome.y + 1.63 * wind);
    float works = smoothstep(0.18, 1.01, texture2D(worksMap, uv).r + 0.46 * wind);
    float grove = inside * cover.r;
    float ground = 0.58 * drifts.r + 0.42 * clods.r + 0.21 * fleck;
    float wear = max(works * 0.67, max(0.31 * slope, 0.77 * grove)) + 0.82 * bank + 0.27 * gravel;
    float pathEdge = path + wind * 0.56 + 0.48 * fleck;
    float packed = 1.0 - smoothstep(0.77, 1.48, pathEdge);
    float rut = abs(path + 0.075 * wind + 0.039 * fleck - 0.564);
    float footprint = groundFootprint();
    float aa = min(0.15, footprint);
    float tire = (1.0 - smoothstep(0.075 - 0.44 * aa, 0.158 + 0.52 * aa, rut)) * groundFade(1.5);
    float rim = (1.0 - smoothstep(0.01, 0.078 + aa, abs(rut - 0.167))) * groundFade(3.0);
    float berm = (1.0 - smoothstep(0.0, 0.389, abs(pathEdge - 1.26)));
    float field = inside * smoothstep(0.19, 0.90, cover.g) * (1.0 - packed) * (1.0 - bank);
    float ridge = 0.0;
    float furrow = 0.0;
    float tram = 0.0;
    if (field > 0.001) {
        float angle = cover.a * 3.14159265;
        float u = dot(p, vec2(cos(angle), sin(angle))) + 0.081 * wind + 0.043 * fleck;
        float strips = cos(3.08 * u);
        float wave = cos(16.86 * u + 0.39 * strips);
        float visible = field * (1.0 - smoothstep(0.043, 0.215, footprint));
        ridge = visible * wave;
        furrow = visible * smoothstep(0.29, 0.985, -wave) * (0.81 + 0.19 * strips);
        tram = visible * (1.0 - smoothstep(0.012, 0.04, abs(abs(fract(u * 0.152) - 0.5) - 0.083)));
        wear += furrow * (0.47 - 0.31 * cover.b) + tram * 0.26;
        tint *= 1.0 + 0.064 * ridge + 0.024 * strips * field - 0.25 * furrow - 0.13 * tram;
    }
    float debris = 0.39 * litter.g + 0.29 * litter.a + 0.32 * clods.b;
    float earth = ground + 0.45 * wear + 0.48 * (debris - 0.39) + 0.22 * (packed + tire);
    float broken = smoothstep(0.845, 1.01, earth);
    float stained = smoothstep(0.61, 0.98, earth);
    vec3 pebbles = mix(vec3(0.033, 0.021, 0.016), vec3(0.215, 0.166, 0.128), smoothstep(0.31, 0.74, ground));
    pebbles *= (0.272 + 1.39 * litter.b) * (0.77 + 0.52 * crust.g);
    vec3 snow = mix(tint, vec3(0.355, 0.381, 0.419), clamp(packed * 0.39 + 0.71 * tire + 0.24 * works, 0.0, 1.0));
    snow *= 1.0 + 0.16 * rim + 0.05 * berm - 0.12 * tire - 0.49 * grove - 0.21 * bank;
    snow = mix(snow, vec3(0.33, 0.273, 0.218), stained * 0.59);
    snow = mix(snow, pebbles, broken);
    h = 1.32 * drifts.g + 0.45 * clods.r + 0.29 * crust.r + 0.112 * fleck * near;
    h += 0.244 * ridge - 0.21 * tram + 0.13 * rim + 0.32 * berm - 0.47 * tire - 0.32 * packed;
    h += (0.32 * debris - 0.55) * broken + 0.11 * wear * litter.a * near;
    film = 0.085 + 0.17 * tire + (0.28 * bank + 0.097 * packed) * stained;
    return snow;
}
vec3 driftOnStone(vec3 w, vec3 n, vec3 stone, inout float h) {
    vec4 wind = texture2D(grainMap, (w.xz + w.y * vec2(0.55, -0.69)) * 0.094);
    float mask = n.y + 0.45 * (wind.r - 0.5) + 0.34 * (wind.g - 0.5) + 0.23 * (h - 0.57);
    float cover = smoothstep(0.69, 0.89, mask) * smoothstep(-0.38, -0.09, w.y);
    h = mix(h, 0.91 + 0.16 * wind.g + 0.083 * wind.b, cover);
    vec3 ice = vec3(0.70, 0.754, 0.84) * (0.75 + 0.36 * wind.r);
    return mix(stone * vec3(0.81, 0.84, 0.93), ice, cover);
}
`;
