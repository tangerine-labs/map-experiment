// Routes to drive: where each starts and ends, and the way between the two
// along the roads' centre lines. Pure: no three, no page.

/** The routes there are. `from` and `to` are longitude and latitude; a route should fit in two kilometres. */
export const ROUTES = [
  { id: 'harbour', name: 'Nyhavn to Kastellet along the harbour', from: [12.5936, 55.6788], to: [12.5958, 55.6898] },
  { id: 'bredgade', name: 'Kongens Nytorv to Østerport by Bredgade', from: [12.5868, 55.6806], to: [12.5893, 55.6917] },
  { id: 'bridges', name: 'Christianshavn to Kongens Nytorv over Knippelsbro', from: [12.5925, 55.6722], to: [12.5853, 55.6795] },
];

/** The kinds of road a car is routed along. */
export const DRIVABLE = new Set(['trunk', 'trunk_link', 'primary', 'primary_link', 'secondary', 'secondary_link', 'tertiary', 'tertiary_link', 'residential', 'unclassified', 'living_street']);

const CELL = 0.1; // metres: points this close are looked at as one
const SAME = 0.04; // metres apart at the most for two points to be one junction

/**
 * The roads as a graph: every point of a drivable road is a node, joined to the
 * points before and after it on its road, and points of different roads that
 * are in the same place are one node. `roads` is [{ kind, points: [[x, y, z]] }].
 * Returns { x, y, z, next }: arrays by node, `next[i]` the nodes joined to i.
 */
export function createGraph(roads) {
  const x = [];
  const y = [];
  const z = [];
  const next = [];
  const cells = new Map();
  const nodeAt = (px, py, pz) => {
    const cx = Math.round(px / CELL);
    const cz = Math.round(pz / CELL);
    for (let ix = cx - 1; ix <= cx + 1; ix++) {
      for (let iz = cz - 1; iz <= cz + 1; iz++) {
        for (const i of cells.get(`${ix},${iz}`) ?? []) {
          // A bridge and the road under it are not joined, should their points ever coincide.
          if (Math.hypot(x[i] - px, z[i] - pz) <= SAME && Math.abs(y[i] - py) < 1) return i;
        }
      }
    }
    const i = x.length;
    x.push(px);
    y.push(py);
    z.push(pz);
    next.push([]);
    const key = `${cx},${cz}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(i);
    return i;
  };
  for (const road of roads) {
    if (!DRIVABLE.has(road.kind)) continue;
    let before = -1;
    for (const [px, py, pz] of road.points) {
      const i = nodeAt(px, py, pz);
      if (before >= 0 && before !== i) {
        next[before].push(i);
        next[i].push(before);
      }
      before = i;
    }
  }
  return { x, y, z, next };
}

/** The node nearest a point on the ground, or -1 if the graph is empty. */
export function nearestNode(graph, px, pz) {
  let best = -1;
  let least = Infinity;
  for (let i = 0; i < graph.x.length; i++) {
    const d = (graph.x[i] - px) ** 2 + (graph.z[i] - pz) ** 2;
    if (d < least) {
      least = d;
      best = i;
    }
  }
  return best;
}

/** The shortest way from node `a` to node `b` as [[x, y, z], ...], or null if there is none. */
export function shortestPath(graph, a, b) {
  const { x, z, next } = graph;
  const far = new Float64Array(x.length).fill(Infinity);
  const came = new Int32Array(x.length).fill(-1);
  const heap = [[0, a]];
  far[a] = 0;
  const push = (item) => {
    let i = heap.push(item) - 1;
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (heap[up][0] <= heap[i][0]) break;
      [heap[up], heap[i]] = [heap[i], heap[up]];
      i = up;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let least = i;
        if (l < heap.length && heap[l][0] < heap[least][0]) least = l;
        if (r < heap.length && heap[r][0] < heap[least][0]) least = r;
        if (least === i) break;
        [heap[least], heap[i]] = [heap[i], heap[least]];
        i = least;
      }
    }
    return top;
  };
  while (heap.length) {
    const [d, i] = pop();
    if (i === b) break;
    if (d > far[i]) continue;
    for (const j of next[i]) {
      const through = d + Math.hypot(x[j] - x[i], z[j] - z[i]);
      if (through < far[j]) {
        far[j] = through;
        came[j] = i;
        push([through, j]);
      }
    }
  }
  if (far[b] === Infinity) return null;
  const path = [];
  for (let i = b; i >= 0; i = came[i]) path.push([x[i], graph.y[i], z[i]]);
  return path.reverse();
}

/** The length of a path in metres, along the ground. */
export const pathLength = (path) => path.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - path[i][0], p[2] - path[i][2]), 0);

/** Seconds as minutes, seconds and hundredths: 83.456 -> "1:23.46". */
export function clock(seconds) {
  const hundredths = Math.round(seconds * 100);
  const minutes = Math.floor(hundredths / 6000);
  return `${minutes}:${String(Math.floor((hundredths % 6000) / 100)).padStart(2, '0')}.${String(hundredths % 100).padStart(2, '0')}`;
}
