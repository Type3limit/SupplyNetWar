use crate::grid::Point;
use crate::line::segment_walkable;
use crate::passability::Passability;

pub const LOOKAHEAD: usize = 16;

pub fn next_waypoint(pass: &Passability, class: usize, position: Point, cells: &[u32], from: usize) -> usize {
    let grid = pass.grid();
    let last = (from + LOOKAHEAD).min(cells.len() - 1);
    for index in (from + 1..=last).rev() {
        if segment_walkable(pass, class, position, grid.center(cells[index] as usize)) {
            return index;
        }
    }
    (from + 1).min(cells.len() - 1)
}
