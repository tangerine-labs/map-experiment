// The shape of one tree as triangles, from its record in the tree table (see
// data/trees.js). Pure maths: it fills plain arrays and knows nothing of three.
//
// Coordinates are the viewer's: x east, y up, z south, in metres. A direction
// `a` radians anticlockwise from east, seen from above, is (cos a, 0, -sin a).
//
// A tree the lidar measured has a profile: how far its crown reaches from the
// trunk in 12 directions at 6 heights. Its crown is drawn through exactly those
// reaches, and closed at the tree's measured height. What the lidar cannot see
// is the crown's underside, so that is a shallow bowl from the lowest ring of
// the profile in to the trunk, at the height the table assumes for it (z[0]).
// A tree without a profile is drawn from the five crown levels of its record,
// turned around the trunk; nothing is made up about its outline.

const TAU = Math.PI * 2;

/**
 * How finely a tree is drawn.
 *
 *   around      points around a crown with a profile: the 12 measured directions,
 *               or 24 with one fitted between each two
 *   rows        heights at which such a crown has a ring of points, as shares of
 *               the way from the lowest ring of the profile to the top
 *   bowl        whether the underside has a ring between rim and trunk
 *   turned      points around a crown without a profile
 *   levels      which of the five crown levels such a crown has a ring in
 *   trunk       sides of the trunk
 */
export const DETAIL = {
  high: { around: 24, rows: [0, 1 / 12, 2 / 12, 3 / 12, 4 / 12, 6 / 12, 8 / 12, 10 / 12, 11 / 12], bowl: true, turned: 8, levels: [0, 1, 2, 3, 4], trunk: 6 },
  low: { around: 12, rows: [0, 1 / 6, 2 / 6, 3 / 6, 4 / 6, 5 / 6], bowl: false, turned: 6, levels: [1, 3], trunk: 4 },
};

const SUNK = 0.5; // metres the trunk goes into the ground, so that it meets a slope
const TRUNK_TAPER = 0.6; // the trunk's radius under the crown, as a share of that at the ground
// How bright the leaves are drawn: darker underneath and low in the crown,
// where less light reaches. Styling, as the leaf colours are.
const SHADE_UNDER = 0.58;
const SHADE_LOW = 0.76;
const BOWL_AT = 0.7; // the underside's ring, as a share of the rim's reach, and
const BOWL_DEPTH = Math.sqrt(1 - BOWL_AT ** 2); // how far down it is there, as a share: a quarter of an ellipse

const circles = new Map();
function circle(n) {
  if (!circles.has(n)) {
    const cos = new Float64Array(n);
    const sin = new Float64Array(n);
    for (let j = 0; j < n; j++) {
      cos[j] = Math.cos((j * TAU) / n);
      sin[j] = Math.sin((j * TAU) / n);
    }
    circles.set(n, { cos, sin });
  }
  return circles.get(n);
}

/** sRGB bytes to the linear values that vertex colours are given in. */
export const LINEAR = Float32Array.from({ length: 256 }, (_, byte) => {
  const c = byte / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

/**
 * The reach of a crown in metres at share `t` of the way up from its lowest
 * ring, in each of `around` directions, written to `out`. `profile` holds the
 * rings from the lowest up, `sectors` values each, starting at `from`; a stored
 * value times `scale` is metres.
 *
 * At a measured height and direction this is the measured reach. Between rings
 * and between directions it is a smooth curve through the measurements that
 * never leaves the range of the two it lies between; above the last ring the
 * crown is rounded off to end at the top.
 */
export function reachAt(profile, from, rings, sectors, scale, t, around, out) {
  const f = Math.min(Math.max(t, 0), 1) * rings;
  const k = Math.min(Math.floor(f), rings - 1);
  const u = f - k;
  const step = around / sectors;
  for (let j = 0; j < sectors; j++) {
    const b = profile[from + k * sectors + j];
    let r;
    if (k === rings - 1) {
      r = b * Math.sqrt(Math.max(0, 1 - u * u));
    } else {
      const c = profile[from + (k + 1) * sectors + j];
      const a = k > 0 ? profile[from + (k - 1) * sectors + j] : b;
      const d = k + 2 < rings ? profile[from + (k + 2) * sectors + j] : 0;
      r = between(a, b, c, d, u);
    }
    out[j * step] = r * scale;
  }
  // Directions between the measured ones.
  for (let m = 1; m < step; m++) {
    for (let j = 0; j < sectors; j++) {
      const a = out[((j + sectors - 1) % sectors) * step];
      const b = out[j * step];
      const c = out[((j + 1) % sectors) * step];
      const d = out[((j + 2) % sectors) * step];
      out[j * step + m] = between(a, b, c, d, m / step);
    }
  }
  return out;
}

// A Catmull-Rom curve from b to c, with a before and d after, kept between b and c.
function between(a, b, c, d, u) {
  if (u === 0) return b;
  const value = 0.5 * (2 * b + (c - a) * u + (2 * a - 5 * b + 4 * c - d) * u * u + (3 * b - a - 3 * c + d) * u * u * u);
  return Math.min(Math.max(value, Math.min(b, c)), Math.max(b, c));
}

const hasProfile = (table, i) => (table.columns.flags[i] & table.flags.profile) !== 0;
const isConifer = (table, i) => (table.columns.flags[i] & table.flags.conifer) !== 0;

/** [vertices, triangles] that tree `i` takes at a level of `DETAIL`. */
export function treeSize(table, i, detail) {
  const trunk = [detail.trunk * 2, detail.trunk * 2];
  let crown;
  if (hasProfile(table, i)) {
    const n = detail.around;
    const rows = detail.rows.length;
    crown = detail.bowl ? [(rows + 1) * n + 2, (rows - 1) * n * 2 + n * 4] : [rows * n + 2, (rows - 1) * n * 2 + n * 2];
  } else if (isConifer(table, i)) {
    crown = [detail.turned + 2, detail.turned * 2];
  } else {
    const n = detail.turned;
    const rows = detail.levels.length + 1;
    crown = [rows * n + 2, (rows - 1) * n * 2 + n * 2];
  }
  return [crown[0] + trunk[0], crown[1] + trunk[1]];
}

const reach = new Float64Array(64);

/**
 * Write tree `i` into `out`: { position, colour, index }, arrays with three
 * numbers per vertex and three vertex numbers per triangle. The tree's first
 * vertex is `vertex` and its first triangle `triangle`; it takes as many as
 * treeSize() says. The tree stands at (`x`, `z`) with `y` 0 at sea level, so
 * `x` and `z` say where in the mesh it goes. Colours are linear RGB.
 */
export function writeTree(table, i, detail, x, z, out, vertex, triangle) {
  const { columns: c, scale: s } = table;
  const ground = c.ground[i] * s.ground;
  const h = c.h[i] * s.h;
  const z0 = c.z[i * 6] * s.z;
  const leanE = c.lean[i * 2] * s.lean;
  const leanN = c.lean[i * 2 + 1] * s.lean;
  const leaf = [LINEAR[c.leaf[i * 3]], LINEAR[c.leaf[i * 3 + 1]], LINEAR[c.leaf[i * 3 + 2]]];
  const bark = [LINEAR[c.bark[i * 3]], LINEAR[c.bark[i * 3 + 1]], LINEAR[c.bark[i * 3 + 2]]];
  const { position, colour, index } = out;
  let v = vertex;
  let t = triangle * 3;

  const point = (px, py, pz, rgb, shade) => {
    position[v * 3] = px;
    position[v * 3 + 1] = py;
    position[v * 3 + 2] = pz;
    colour[v * 3] = rgb[0] * shade;
    colour[v * 3 + 1] = rgb[1] * shade;
    colour[v * 3 + 2] = rgb[2] * shade;
    return v++;
  };
  // A ring of n points around (east, north) from the trunk, at `up` above the
  // ground: `radius` all round, or the first n values of `reaches` times it.
  const ring = (n, east, north, up, radius, reaches, rgb, shade) => {
    const { cos, sin } = circle(n);
    const first = v;
    for (let j = 0; j < n; j++) {
      const r = reaches ? reaches[j] * radius : radius;
      point(x + east + r * cos[j], ground + up, z - north - r * sin[j], rgb, shade);
    }
    return first;
  };
  const face = (p, q, r) => {
    index[t++] = p;
    index[t++] = q;
    index[t++] = r;
  };
  // The band between a ring and the one above it, facing outward.
  const band = (n, lower, upper) => {
    for (let j = 0; j < n; j++) {
      const k = (j + 1) % n;
      face(lower + j, lower + k, upper + j);
      face(lower + k, upper + k, upper + j);
    }
  };
  const fanUp = (n, first, apex) => {
    for (let j = 0; j < n; j++) face(first + j, first + ((j + 1) % n), apex);
  };
  const fanDown = (n, first, apex) => {
    for (let j = 0; j < n; j++) face(first + ((j + 1) % n), first + j, apex);
  };

  let under; // where the crown's underside meets the trunk, above the ground
  if (hasProfile(table, i)) {
    const { rings, sectors, scale } = table.profile;
    const n = detail.around;
    const base = c.profile_base[i] * s.profile_base;
    under = Math.min(z0, base);
    const from = i * rings * sectors;
    const centre = point(x + 0.5 * leanE, ground + under, z - 0.5 * leanN, leaf, SHADE_UNDER);
    reachAt(c.profile, from, rings, sectors, scale, 0, n, reach);
    let lower;
    if (detail.bowl) {
      const inner = ring(n, 0.5 * leanE * (1 - BOWL_AT), 0.5 * leanN * (1 - BOWL_AT), base - (base - under) * BOWL_DEPTH, BOWL_AT, reach, leaf, (SHADE_UNDER + SHADE_LOW) / 2);
      fanDown(n, inner, centre);
      lower = ring(n, 0, 0, base, 1, reach, leaf, SHADE_LOW);
      band(n, inner, lower);
    } else {
      lower = ring(n, 0, 0, base, 1, reach, leaf, SHADE_LOW);
      fanDown(n, lower, centre);
    }
    for (let row = 1; row < detail.rows.length; row++) {
      const share = detail.rows[row];
      reachAt(c.profile, from, rings, sectors, scale, share, n, reach);
      const upper = ring(n, 0, 0, base + share * (h - base), 1, reach, leaf, SHADE_LOW + (1 - SHADE_LOW) * share);
      band(n, lower, upper);
      lower = upper;
    }
    const last = from + (rings - 1) * sectors;
    fanUp(n, lower, point(x + middleOf(c.profile, last, sectors, scale, 0), ground + h, z - middleOf(c.profile, last, sectors, scale, 1), leaf, 1));
  } else if (isConifer(table, i)) {
    const n = detail.turned;
    under = z0;
    const radius = c.crown_r[i] * s.crown_r;
    const centre = point(x + leanE, ground + under, z - leanN, leaf, SHADE_UNDER);
    const lower = ring(n, leanE, leanN, under, radius, null, leaf, SHADE_LOW);
    fanDown(n, lower, centre);
    const topE = c.top_lean[i * 2] * s.top_lean;
    const topN = c.top_lean[i * 2 + 1] * s.top_lean;
    fanUp(n, lower, point(x + topE, ground + h, z - topN, leaf, 1));
  } else {
    // The five levels, level k from z[k] to z[k + 1], each a ring at its middle.
    const n = detail.turned;
    under = z0;
    const radius = c.crown_r[i] * s.crown_r;
    const topE = c.top_lean[i * 2] * s.top_lean;
    const topN = c.top_lean[i * 2 + 1] * s.top_lean;
    const east = [0.5 * leanE, leanE, leanE, 0.5 * (leanE + topE), topE];
    const north = [0.5 * leanN, leanN, leanN, 0.5 * (leanN + topN), topN];
    const centre = point(x + east[0], ground + under, z - north[0], leaf, SHADE_UNDER);
    // The underside: the lowest level's width, at the height where it starts.
    let lower = ring(n, east[0], north[0], under, table.levels[0] * radius * 0.6, null, leaf, SHADE_LOW);
    fanDown(n, lower, centre);
    for (const k of detail.levels) {
      const up = (c.z[i * 6 + k] + c.z[i * 6 + k + 1]) * 0.5 * s.z;
      const upper = ring(n, east[k], north[k], up, table.levels[k] * radius, null, leaf, SHADE_LOW + ((1 - SHADE_LOW) * (up - under)) / Math.max(h - under, 0.01));
      band(n, lower, upper);
      lower = upper;
    }
    fanUp(n, lower, point(x + topE, ground + h, z - topN, leaf, 1));
  }

  // The trunk: from under the ground to where the crown's underside closes.
  const n = detail.trunk;
  const radius = c.trunk_r[i] * s.trunk_r;
  const foot = ring(n, 0, 0, -SUNK, radius, null, bark, 1);
  const offset = !hasProfile(table, i) && isConifer(table, i) ? 1 : 0.5; // where the underside's middle was put
  const head = ring(n, offset * leanE, offset * leanN, under + 0.3, radius * TRUNK_TAPER, null, bark, 0.8);
  band(n, foot, head);
}

// The middle of a ring of the profile, as a distance east (axis 0) or north
// (axis 1) of the trunk: twice the mean of the reaches as vectors, which is the
// centre of a circle that is off the trunk. The crown's top is put over the
// middle of its highest ring.
function middleOf(profile, from, sectors, scale, axis) {
  const { cos, sin } = circle(sectors);
  let sum = 0;
  for (let j = 0; j < sectors; j++) sum += profile[from + j] * (axis ? sin[j] : cos[j]);
  return (2 * sum * scale) / sectors;
}
