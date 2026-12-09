// What buildings are made of, as the building register (BBR) records it: the
// material of the outer walls (field byg032) and of the roof covering (byg033).
// Each code has a name, one fixed shade for the "material" colour mode, and how
// the surface takes light: `roughness` from 0 (mirror) to 1 (matte) and
// `metalness`. Nothing here varies from building to building. Pure data.

export const WALL = 0;
export const ROOF = 1;

const FIBRE_CEMENT = { colour: '#b5b3ab', roughness: 0.8, metalness: 0 };
const METAL = { colour: '#8f979c', roughness: 0.4, metalness: 0.6 };
const PLASTIC = { colour: '#dcdcd6', roughness: 0.5, metalness: 0 };
const GLASS = { colour: '#6f8f9c', roughness: 0.08, metalness: 0 };

export const WALL_MATERIALS = {
  1: { name: 'Brick', colour: '#a65e44', roughness: 0.9, metalness: 0 },
  2: { name: 'Lightweight concrete blocks', colour: '#d8d4c8', roughness: 0.9, metalness: 0 },
  3: { name: 'Fibre cement, may contain asbestos', group: 'Fibre cement', ...FIBRE_CEMENT },
  4: { name: 'Half-timbering', colour: '#d9b25a', roughness: 0.9, metalness: 0 },
  5: { name: 'Wood', colour: '#7a5a40', roughness: 0.85, metalness: 0 },
  6: { name: 'Concrete elements', colour: '#bdb9b0', roughness: 0.8, metalness: 0 },
  8: { name: 'Metal', ...METAL },
  10: { name: 'Fibre cement, asbestos-free', group: 'Fibre cement', ...FIBRE_CEMENT },
  11: { name: 'Plastic', ...PLASTIC },
  12: { name: 'Glass', ...GLASS },
};

export const ROOF_MATERIALS = {
  1: { name: 'Roofing felt, low pitch', colour: '#5a5a5c', roughness: 0.95, metalness: 0 },
  2: { name: 'Roofing felt, steep pitch', colour: '#77716b', roughness: 0.95, metalness: 0 },
  3: { name: 'Fibre cement, may contain asbestos', group: 'Fibre cement', ...FIBRE_CEMENT },
  4: { name: 'Concrete tiles', colour: '#7d6a5c', roughness: 0.85, metalness: 0 },
  5: { name: 'Clay tiles', colour: '#b5533c', roughness: 0.7, metalness: 0 },
  6: { name: 'Metal', ...METAL, roughness: 0.35 },
  7: { name: 'Thatch', colour: '#b59a5a', roughness: 1, metalness: 0 },
  10: { name: 'Fibre cement, asbestos-free', group: 'Fibre cement', ...FIBRE_CEMENT },
  11: { name: 'Plastic', ...PLASTIC },
  12: { name: 'Glass', ...GLASS },
  20: { name: 'Green roof', colour: '#3a9d5d', roughness: 1, metalness: 0 },
};

// The register also has "none" (80) and "other" (90). Those, and buildings it has
// no record of, are drawn as a plain matte surface.
const OTHER_NAMES = { 80: 'None', 90: 'Other' };
const UNKNOWN = { roughness: 0.85, metalness: 0 };

const TABLES = [WALL_MATERIALS, ROOF_MATERIALS];

/** The material of a wall (`kind` 0) or a roof (1) with this code, or undefined. */
export const materialOf = (kind, code) => TABLES[kind][code];

/** The name to show for a code, or undefined where the register says nothing. */
export const materialName = (kind, code) => materialOf(kind, code)?.name ?? OTHER_NAMES[code];

/**
 * Every kind of surface there is: SURFACES[0] and [1] are a wall and a roof of
 * unknown material, then one per code. The scene draws them all with one
 * material and looks roughness and metalness up by a surface's place here.
 */
export const SURFACES = [UNKNOWN, UNKNOWN];
const places = [new Map(), new Map()];
TABLES.forEach((table, kind) => {
  for (const [code, { roughness, metalness }] of Object.entries(table)) {
    places[kind].set(Number(code), SURFACES.length);
    SURFACES.push({ roughness, metalness });
  }
});

/** A surface's place in SURFACES. */
export const surfaceIndex = (kind, code) => places[kind].get(code) ?? kind;
