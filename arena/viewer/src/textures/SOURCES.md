# 贴图和模型的来源

`src/textures` 和 `src/models` 里的文件都由下面的素材烘焙或模拟得到，素材全部是 CC0 许可（可以自由使用、修改和再分发，不要求署名）。

| 文件 | 内容 | 来源 |
| --- | --- | --- |
| `meadow`、`heath`、`turf`、`litter`、`mud`、`gravel`、`cliff`、`tundra` | 地面的草地、枯草、草皮、落叶、泥土、碎石、岩面、冬草 | Poly Haven：rocky_terrain_02、aerial_grass_rock、leafy_grass、forest_leaves_02、brown_mud_03、rocky_trail、marble_cliff_05、withered_grass |
| `snow`、`thaw`、`slush` | 新雪、化雪的地面、压实的脏雪 | ambientCG：Snow014、Snow015、Snow012 |
| `needles`、`leaves`、`twigs`，`models/flora.json` | 针叶树、阔叶树、落叶后的枝条和灌木 | Poly Haven：fir_tree_01、fir_sapling_medium、tree_small_02、jacaranda_tree、searsia_lucida、shrub_02、wild_rooibos_bush |
| `crags`，`models/rocks.json` | 断崖、岩壁和散落的石块 | Poly Haven：rock_face_01、rock_face_02、namaqualand_cliff_02、rock_moss_set_02 |
| `coat`、`steel`、`concrete`、`tiles`、`plaster`、`planks`、`masonry`、`thatch` | 建筑的漆面钢板、裸钢板、混凝土、瓦、灰泥、木板、石墙、茅草 | Poly Haven：blue_metal_plate、metal_plate_02、concrete_wall_008、roof_09、cracked_concrete_wall、weathered_brown_planks、rustic_stone_wall、thatch_roof_angled |
| `blast`、`puff`、`flame` | 爆炸、烟团、火焰的 64 帧序列 | 用 Blender 的流体模拟做的，没有用第三方素材 |

名字带 `-relief` 的是同一层的另一半数据：地面和建筑面材存法线和高度，植物存法线和透明度，岩壁存法线和遮蔽，序列帧存正面受光和火焰的热度。
