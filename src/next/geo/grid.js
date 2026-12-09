// Height grids and the kilometre tiles they are cut into. Pure maths.
//
// A grid is { west, north, spacing, columns, rows, heights, unit }: `heights`
// holds rows from north to south, `west` and `north` are the UTM coordinates of
// its first sample, and a stored value times `unit` is metres.

/** Height in metres at a UTM point by bilinear interpolation, or null outside the grid. */
export function heightIn(grid, east, north) {
  const column = (east - grid.west) / grid.spacing;
  const row = (grid.north - north) / grid.spacing;
  if (!(column >= 0 && row >= 0 && column <= grid.columns - 1 && row <= grid.rows - 1)) return null;
  const c = Math.min(Math.floor(column), grid.columns - 2);
  const r = Math.min(Math.floor(row), grid.rows - 2);
  const fc = column - c;
  const fr = row - r;
  const at = r * grid.columns + c;
  const h = grid.heights;
  const top = h[at] * (1 - fc) + h[at + 1] * fc;
  const bottom = h[at + grid.columns] * (1 - fc) + h[at + grid.columns + 1] * fc;
  return (top * (1 - fr) + bottom * fr) * grid.unit;
}

/**
 * The tiling described by the manifest's `terrain` entry. A square is named by
 * the kilometre coordinates of its south-west corner, [kx, ky]. Its samples start
 * `offset` metres east and north of that corner and run `size` metres from there.
 * Every square of the extent is in the coarse grid; those in the manifest's list
 * also have a tile file.
 */
export function createTiling(terrain) {
  const { offset, encoding } = terrain;
  const { size, spacing, samples } = terrain.tiles;
  const [west, south, east, north] = terrain.extent;
  const key = (kx, ky) => `${kx}_${ky}`;
  const listed = new Set(terrain.tiles.list.map(([kx, ky]) => key(kx, ky)));

  const squares = [];
  for (let kx = west / size; kx < east / size; kx++) {
    for (let ky = south / size; ky < north / size; ky++) squares.push([kx, ky]);
  }

  const squareAt = (e, n) => [Math.floor((e - offset) / size), Math.floor((n - offset) / size)];
  const bounds = (kx, ky) => [kx * size + offset, ky * size + offset, (kx + 1) * size + offset, (ky + 1) * size + offset];

  return {
    key,
    squares,
    /** Whether a square has a tile file. */
    has: (kx, ky) => listed.has(key(kx, ky)),
    /** The square that holds a UTM point. */
    squareAt,
    /** West, south, east, north of the ground a square's samples cover. */
    bounds,

    /** The grid for a tile's heights. */
    tileGrid: (kx, ky, heights) => ({
      west: kx * size + offset,
      north: (ky + 1) * size + offset,
      spacing,
      columns: samples,
      rows: samples,
      heights,
      unit: encoding.unit,
    }),

    /** The grid for the coarse heights of the whole extent. */
    coarseGrid: (heights) => ({
      west: west + offset,
      north: north + offset,
      spacing: terrain.coarse.spacing,
      columns: terrain.coarse.columns,
      rows: terrain.coarse.rows,
      heights,
      unit: encoding.unit,
    }),

    /** Squares with a tile file that come within `radius` metres of a UTM point, nearest first. */
    near(e, n, radius) {
      const found = [];
      const reach = Math.ceil(radius / size);
      const [cx, cy] = squareAt(e, n);
      for (let kx = cx - reach; kx <= cx + reach; kx++) {
        for (let ky = cy - reach; ky <= cy + reach; ky++) {
          if (!listed.has(key(kx, ky))) continue;
          const [w, s, ea, no] = bounds(kx, ky);
          const edge = Math.hypot(e - Math.min(Math.max(e, w), ea), n - Math.min(Math.max(n, s), no));
          if (edge <= radius) found.push({ kx, ky, edge, centre: Math.hypot(e - (w + ea) / 2, n - (s + no) / 2) });
        }
      }
      found.sort((a, b) => a.edge - b.edge || a.centre - b.centre);
      return found.map(({ kx, ky }) => [kx, ky]);
    },
  };
}
