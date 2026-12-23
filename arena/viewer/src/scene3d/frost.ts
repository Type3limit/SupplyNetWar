export const SNOW_GLSL = `
// Why: 雪垄用格点噪声算，不取纹理：近看时一个纹素占几十个像素，线性采样的坡度逐纹素跳变，雪面会显出方块和条纹。返回高度和两个方向的坡度。
vec3 swell(vec2 p) {
    vec2 i = floor(p);
    vec2 f = p - i;
    vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    vec2 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
    float a = groundHash(i);
    float b = groundHash(i + vec2(1.0, 0.0)) - a;
    float c = groundHash(i + vec2(0.0, 1.0)) - a;
    float d = groundHash(i + 1.0) - a - b - c;
    return vec3(a + b * u.x + c * u.y + d * u.x * u.y, du * (vec2(b, c) + d * u.yx));
}
Soil snowfield(vec2 p, vec2 biome, float macro, float ramp, inout float relief) {
    vec4 broad = texture2D(grainMap, p * 0.0125);
    vec4 fine = texture2D(grainMap, snwRotate(p) * 0.061);
    vec4 cover = texture2D(coverMap, p / side);
    float inside = smoothstep(0.0, 2.0, min(min(p.x, p.y), side - max(p.x, p.y)));
    float path = texture2D(roadMap, p / side).r * 3.0 + (1.0 - inside) * 3.0;
    float works = smoothstep(0.18, 0.9, texture2D(worksMap, p / side).r + 0.4 * (fine.r - 0.5));
    float grove = inside * cover.r;
    float field = inside * smoothstep(0.19, 0.90, cover.g);
    vec2 along = vec2(0.86 * p.x + 0.51 * p.y, 0.86 * p.y - 0.51 * p.x);
    vec3 dune = swell(along * vec2(0.062, 0.115) + 3.0);
    vec3 drift = swell(along * vec2(0.17, 0.33) + 17.0 + 0.8 * dune.x);
    vec2 bend = dune.yz * vec2(0.062, 0.115) * 2.7 + drift.yz * vec2(0.17, 0.33) * (0.24 + 0.58 * dune.x);
    bend = vec2(0.86 * bend.x - 0.51 * bend.y, 0.51 * bend.x + 0.86 * bend.y) * (1.0 - 0.7 * works);

    Soil s = scan(SNOW, p, 0.19, broad.g);
    s.tilt = s.tilt * 1.5 - vec3(bend.x, 0.0, bend.y);
    s.color *= 0.90 + 0.18 * dune.x;
    float thin = smoothstep(0.43, 0.76, 0.56 * macro + 0.44 * broad.r + 0.24 * (0.5 - dune.x) + 0.10 * (0.5 - drift.x) + 0.10 * (fine.g - 0.5));
    thin *= (1.0 - 0.8 * field) * smoothstep(0.8, 2.2, path);
    if (thin > 0.01) {
        Soil heath = scan(TUNDRA, p, 0.31, fine.r);
        heath.tilt *= 1.4;
        lay(s, heath, thin * 0.66);
    }
    if (field > 0.01) {
        float angle = texelFetch(coverMap, ivec2(p * 2.0), 0).a * 3.14159265;
        float u = dot(p, vec2(cos(angle), sin(angle))) + 0.05 * (fine.r - 0.5);
        float fade = field * (1.0 - smoothstep(0.05, 0.22, groundFootprint()));
        float wave = cos(16.86 * u);
        float blown = smoothstep(0.36, 0.66, broad.r + 0.25 * (macro - 0.5));
        relief += fade * wave * 0.011 * (0.35 + blown);
        lay(s, scan(THAW, p, 0.27, fine.r), fade * blown * (0.26 + 0.34 * smoothstep(0.1, 0.9, -wave)));
    }
    float bank = 1.0 - smoothstep(0.35, 2.1, biome.x + 1.5 * (fine.r - 0.5));
    float scree = 1.0 - smoothstep(0.4, 3.4, biome.y + 2.2 * (broad.g - 0.5));
    float tufts = clamp(0.78 * grove + 0.74 * bank + 0.55 * scree + 0.4 * ramp, 0.0, 1.0);
    if (tufts > 0.01) lay(s, scan(THAW, p, 0.31, fine.r), tufts);
    float packed = 1.0 - smoothstep(0.58, 1.5, path + 0.6 * (fine.r - 0.5));
    float trodden = max(packed * 0.7, works * 0.8);
    if (trodden > 0.01) lay(s, scan(SLUSH, p, 0.34, fine.g), trodden);
    float footprint = groundFootprint();
    float rut = 1.0 - smoothstep(0.03, 0.29 + footprint, abs(path + 0.1 * (fine.g - 0.5) - 0.56));
    s.color *= mix(vec3(1.0), vec3(0.50, 0.46, 0.43), rut * (0.62 + 0.38 * broad.r));
    s.wet = max(s.wet, 0.42 * rut * smoothstep(0.42, 0.6, broad.g));
    float churned = max(works - 0.46, 0.0) * 1.35 + 0.5 * bank * smoothstep(-0.05, -0.3, vWorld.y);
    if (churned > 0.01) {
        Soil mud = scan(MUD, p, 0.37, fine.r);
        // Why: 工地周围是冻硬的浅褐土，混着踩碎的雪，不是一圈黑泥。
        mud.color = mix(mud.color * 0.9, mud.color * 2.1 + vec3(0.035, 0.030, 0.026), works);
        mud.color = mix(mud.color, s.color, works * 0.75 * smoothstep(0.47, 0.6, 0.6 * fine.b + 0.4 * broad.b));
        mud.wet = 0.34 + 0.3 * smoothstep(0.55, 0.3, mud.height);
        lay(s, mud, min(churned, 1.0));
    }
    relief += 0.02 * (1.0 - smoothstep(0.0, 0.4, abs(path - 1.0))) * inside - 0.03 * rut * groundFade(2.0);
    return s;
}
float capped(inout Soil stone, vec3 w, vec3 n) {
    vec4 wind = texture2D(grainMap, (w.xz + w.y * vec2(0.55, -0.69)) * 0.094);
    // Why: 台顶和大石头上的雪被风吹得厚薄不一，薄处露出岩石和枯草；盖得一片纯白时，起伏的台顶看着像一堆棉花糖。
    vec4 scour = texture2D(grainMap, snwRotate(w.xz) * 0.027);
    float bare = smoothstep(0.44, 0.68, scour.g + 0.35 * (wind.g - 0.5));
    float level = n.y + 0.42 * (wind.r - 0.5) + 0.3 * (wind.g - 0.5) + 0.36 * (stone.height - 0.5) - 0.36 * bare;
    float soft = min(0.4, fwidth(level));
    float amount = smoothstep(0.56 - soft, 0.82 + soft, level) * smoothstep(-0.38, -0.09, w.y);
    if (amount <= 0.01) return 0.0;
    Soil snow = scan(SNOW, w.xz, 0.22, wind.g);
    lay(snow, scan(TUNDRA, w.xz, 0.31, wind.r), 0.7 * smoothstep(0.46, 0.66, scour.r + 0.3 * (wind.r - 0.5)));
    stone.color = mix(stone.color, snow.color, amount);
    stone.tilt = mix(stone.tilt, snow.tilt, amount);
    stone.height = mix(stone.height, 0.8, amount);
    return amount;
}
`;
