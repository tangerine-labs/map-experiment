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
 * The squares of a grid that come within `radius` metres of a UTM point, nearest
 * first, as [ix, iy]: square ix, iy runs `size` metres east and north from
 * (ix * size + offset, iy * size + offset).
 */
export function squaresNear(e, n, radius, size, offset = 0) {
  const found = [];
  const x0 = Math.floor((e - radius - offset) / size);
  const x1 = Math.floor((e + radius - offset) / size);
  const y0 = Math.floor((n - radius - offset) / size);
  const y1 = Math.floor((n + radius - offset) / size);
  for (let ix = x0; ix <= x1; ix++) {
    for (let iy = y0; iy <= y1; iy++) {
      const w = ix * size + offset;
      const s = iy * size + offset;
      const edge = Math.hypot(e - Math.min(Math.max(e, w), w + size), n - Math.min(Math.max(n, s), s + size));
      if (edge <= radius) found.push({ ix, iy, edge, centre: Math.hypot(e - (w + size / 2), n - (s + size / 2)) });
    }
  }
  found.sort((a, b) => a.edge - b.edge || a.centre - b.centre);
  return found.map(({ ix, iy }) => [ix, iy]);
}

// A detailed tile that is far from the eye is drawn from every second sample of
// its grid, a quarter of the triangles. Over all the tiles, the ground between
// the samples kept is then off by 0.05 m on average, by under 0.65 m at 99 in
// 100 places and by over 1 m at 4 in 1000 (quays, cuttings and embankments).
// At 1200 m a pixel of a view 900 pixels high is 0.9 m of ground.
export const FAR_STEP = 2;
const FAR = 1200; // metres from the eye beyond which a tile is drawn coarser
const NEAR = 1000; // and within which it is drawn in full again

/**
 * How many samples apart a tile's vertices are, for a tile `distance` metres
 * from the eye that is now drawn at `current`. Between the two distances it
 * stays as it is, so a tile does not change back and forth at the line.
 */
export function sampleStep(distance, current = 1) {
  if (current === 1) return distance > FAR ? FAR_STEP : 1;
  return distance < NEAR ? 1 : FAR_STEP;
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
    near: (e, n, radius) => squaresNear(e, n, radius, size, offset).filter(([kx, ky]) => listed.has(key(kx, ky))),
  };
}

/**
 * Where a UTM point lies in an image that is north up and covers `bounds`
 * ([west, south, east, north]) exactly: [u, v], from 0 at the western and the
 * southern edge to 1 at the eastern and the northern. Outside the image it is
 * outside that range.
 */
export function imageUv([west, south, east, north], e, n) {
  return [(e - west) / (east - west), (n - south) / (north - south)];
}

/**
 * The images described by the manifest's `ground` entry: one of the whole area,
 * and one per square of `size` metres, named by its south-west corner in metres.
 * `file` is a path from the data folder and `bounds` the ground an image covers.
 */
export function createImageTiling(ground) {
  const { size, path } = ground.tiles;
  const listed = new Set(ground.tiles.list.map(([west, south]) => `${west}_${south}`));
  return {
    size,
    overview: { file: ground.overview.file, bounds: ground.overview.bounds },
    /** Whether the square with this south-west corner has an image. */
    has: (west, south) => listed.has(`${west}_${south}`),
    file: (west, south) => path.replace('{west}', west).replace('{south}', south),
    bounds: (west, south) => [west, south, west + size, south + size],
  };
}
