use crate::passability::CellRect;

// Why: 规则 5.5：桥面是占地正中的一条，沿横向或纵向跨过河谷：两头各一排格子是岸，中间每一排都有水。两个方向都成立时取横向。
pub fn strip(
    footprint: CellRect,
    width: i32,
    land: impl Fn(i32, i32) -> bool,
    water: impl Fn(i32, i32) -> bool,
) -> Option<CellRect> {
    let CellRect { i0, j0, i1, j1 } = footprint;
    let inset = (i1 - i0 + 1 - width) / 2;
    let row = |j: i32| {
        land(i0, j) && land(i1, j) && (i0..=i1).all(|i| land(i, j) || water(i, j)) && (i0..=i1).any(|i| water(i, j))
    };
    if (j0 + inset..=j1 - inset).all(row) {
        return Some(CellRect { i0, j0: j0 + inset, i1, j1: j1 - inset });
    }
    let column = |i: i32| {
        land(i, j0) && land(i, j1) && (j0..=j1).all(|j| land(i, j) || water(i, j)) && (j0..=j1).any(|j| water(i, j))
    };
    (i0 + inset..=i1 - inset).all(column).then_some(CellRect { i0: i0 + inset, j0, i1: i1 - inset, j1 })
}
