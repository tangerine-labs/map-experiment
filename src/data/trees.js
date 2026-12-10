// The table of trees written by scripts/build_trees.py: one fixed-width record
// per tree of the municipal register, and an index that says how to read them.
// The records are packed without padding, so they are read with a DataView and
// taken apart into one typed array per field.

const CRS = 'EPSG:25832';

// Each type's array, its size in bytes, and a loop that reads `each` values per
// record into `to`. The loops are written out per type because a DataView method
// called by name is several times slower, and there are nine megabytes to read.
const TYPES = {
  uint8: {
    array: Uint8Array,
    bytes: 1,
    read(view, to, count, size, offset, each) {
      for (let i = 0, at = 0; i < count; i++) for (let k = 0, from = i * size + offset; k < each; k++) to[at++] = view.getUint8(from + k);
    },
  },
  int8: {
    array: Int8Array,
    bytes: 1,
    read(view, to, count, size, offset, each) {
      for (let i = 0, at = 0; i < count; i++) for (let k = 0, from = i * size + offset; k < each; k++) to[at++] = view.getInt8(from + k);
    },
  },
  uint16: {
    array: Uint16Array,
    bytes: 2,
    read(view, to, count, size, offset, each) {
      for (let i = 0, at = 0; i < count; i++) for (let k = 0, from = i * size + offset; k < each; k++) to[at++] = view.getUint16(from + k * 2, true);
    },
  },
  int16: {
    array: Int16Array,
    bytes: 2,
    read(view, to, count, size, offset, each) {
      for (let i = 0, at = 0; i < count; i++) for (let k = 0, from = i * size + offset; k < each; k++) to[at++] = view.getInt16(from + k * 2, true);
    },
  },
  uint32: {
    array: Uint32Array,
    bytes: 4,
    read(view, to, count, size, offset, each) {
      for (let i = 0, at = 0; i < count; i++) for (let k = 0, from = i * size + offset; k < each; k++) to[at++] = view.getUint32(from + k * 4, true);
    },
  },
};

// What the viewer draws from. The other fields are read too, for what is shown
// about a tree.
const NEEDED = ['x', 'y', 'ground', 'h', 'crown_r', 'trunk_r', 'z', 'lean', 'top_lean', 'flags', 'leaf', 'bark', 'profile_base', 'profile'];

/**
 * Take the records in `buffer` apart as `index` (the contents of index.json)
 * describes them. Returns
 *
 *   count    how many trees; a tree's number is its position in the file
 *   origin   [east, north] in UTM that x and y are measured from
 *   columns  one typed array per field, by the field's name, in the field's own
 *            type and unit; a field of several values per tree holds them side
 *            by side, `width[name]` to a tree
 *   scale    metres (or another unit) per stored unit, by field name; 1 if the
 *            field is a plain number
 *   width    values per tree, by field name
 *   flags, levels, profile, tables  as in the index
 *
 * Throws if the buffer and the index do not go together.
 */
export function parseTrees(buffer, index) {
  if (index?.crs !== CRS) throw new Error(`The trees are in ${index?.crs}, and the viewer needs ${CRS}`);
  if (index.byte_order !== 'little-endian') throw new Error('The tree records are not little-endian');
  const { count, record_bytes: size } = index;
  if (!Number.isInteger(count) || !Number.isInteger(size) || buffer.byteLength !== count * size) {
    throw new Error(`Expected ${count} tree records of ${size} bytes and got ${buffer.byteLength} bytes`);
  }

  const view = new DataView(buffer);
  const columns = {};
  const scale = {};
  const width = {};
  for (const field of index.fields) {
    const type = TYPES[field.type];
    if (!type) throw new Error(`The tree field ${field.name} has the unknown type ${field.type}`);
    const each = field.count ?? 1;
    if (!(field.offset >= 0) || field.offset + each * type.bytes > size) {
      throw new Error(`The tree field ${field.name} does not fit in a record of ${size} bytes`);
    }
    const values = new type.array(count * each);
    type.read(view, values, count, size, field.offset, each);
    columns[field.name] = values;
    scale[field.name] = field.scale ?? 1;
    width[field.name] = each;
  }
  const missing = NEEDED.filter((name) => !columns[name]);
  if (missing.length) throw new Error(`The tree records lack ${missing.join(', ')}`);
  const { rings, sectors } = index.profile ?? {};
  if (rings * sectors !== width.profile) throw new Error('The crown profile is not rings x sectors values');
  if (index.levels?.radii?.length !== width.z - 1) throw new Error('The crown levels do not match their heights');

  return {
    count,
    origin: index.origin,
    columns,
    scale,
    width,
    flags: index.flags,
    levels: index.levels.radii,
    profile: { rings, sectors, scale: scale.profile },
    tables: index.tables,
  };
}

/**
 * Sort the trees of a parsed table into square cells `size` metres wide, on a
 * grid from the table's origin. Returns the cells that hold trees, each
 * { cx, cy, east, north, trees }: its column and row, the UTM coordinates of its
 * middle, and the numbers of its trees in rising order.
 */
export function cellsOf(table, size) {
  const { x, y } = table.columns;
  const step = size / table.scale.x;
  const lists = new Map();
  for (let i = 0; i < table.count; i++) {
    const cx = Math.floor(x[i] / step);
    const cy = Math.floor(y[i] / step);
    const key = cx + cy * 65536;
    let list = lists.get(key);
    if (!list) lists.set(key, (list = { cx, cy, trees: [] }));
    list.trees.push(i);
  }
  return [...lists.values()].map(({ cx, cy, trees }) => ({
    cx,
    cy,
    east: table.origin[0] + (cx + 0.5) * size,
    north: table.origin[1] + (cy + 0.5) * size,
    trees: Uint32Array.from(trees),
  }));
}

/**
 * What is known of tree `i` of a parsed table, in plain values: its names and
 * place as the municipality wrote them, the year it was planted, its kind
 * ('street', 'park', 'private' or 'other'), and its height and crown width in
 * metres. A value the register or the table does not have is null, and so are the height
 * and the crown width of a tree the lidar does not show: those of its record
 * are a placeholder, not a measurement.
 */
export function describeTree(table, i) {
  const { columns: c, scale: s, tables } = table;
  const text = (name) => (c[name] && tables[name]?.[c[name][i]]) ?? null;
  const measured = (c.flags[i] & table.flags.lidar) !== 0;
  return {
    name: text('name'),
    species: text('species'),
    genus: text('genus'),
    kind: text('kind'),
    place: text('place'),
    planted: c.planted?.[i] || null,
    height: measured ? c.h[i] * s.h : null,
    crown: measured ? 2 * c.crown_r[i] * s.crown_r : null,
  };
}

async function fetchFile(url, as) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load ${url} (${response.status})`);
  return response[as]();
}

/**
 * Fetch and parse the trees. `trees` is the manifest's entry and `base` the URL
 * of the data folder. `load(url, 'json' | 'arrayBuffer')` fetches a file.
 */
export async function loadTrees({ trees, base, load = fetchFile }) {
  const [index, buffer] = await Promise.all([load(base + trees.index, 'json'), load(base + trees.file, 'arrayBuffer')]);
  if (index.count !== trees.count || index.record_bytes !== trees.record_bytes) {
    throw new Error('The tree index and the manifest do not describe the same table');
  }
  return parseTrees(buffer, index);
}
