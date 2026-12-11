// What is under the pointer, and what a click on it chooses: the one place
// where the buildings, the trees and the overlays are asked together.
//
// A dot of an overlay comes first, unless something solid hides it; failing a
// dot, the building or the tree under the pointer. Below it come the areas of
// the overlays that hold the place clicked: a building in a district shows the
// building, then the district. The chosen things go to `state.selection`:
//
//   sections   what the details panel shows (ui/details.js); empty while a
//              building's details are on their way
//   highlight  the building or the tree to light up, { kind, id }, or null
//   marker     the spot to ring on the map, [x, y, z], or null: a dot's, or the
//              place clicked when only areas were found
//   overlays   ids of the overlays whose features it shows
import { featureSection, overlayById } from './data/overlays.js';
import { describeTree } from './data/trees.js';
import { buildingSection } from './ui/building.js';
import { onClick } from './ui/click.js';
import { treeSection } from './ui/tree.js';

/**
 * `picking` and `projector` are the scene's, `overlays` is from overlays.js,
 * `buildings` from data/buildings.js and `trees()` gives the table of trees
 * once it is loaded. Returns `whatIsAt(x, y)` for a point of the canvas in CSS
 * pixels, and `select(x, y)`, which is what a click does: both give a promise,
 * since the scene's answer takes a moment (see scene/picking.js).
 */
export function connectSelection({ canvas, state, picking, projector, overlays, buildings, trees }) {
  /**
   * { hit, depth, place, point, areas }: the building or tree there (see
   * scene/picking.js), how far away the solid thing there is and where, and the
   * overlays' dot and areas (see overlays.js).
   */
  async function whatIsAt(x, y) {
    // Both are drawn now, for the view as it is; the answers come together.
    const [hit, depth] = await Promise.all([picking.at(x, y), picking.depthAt(x, y)]);
    const place = Number.isFinite(depth) ? projector.place(x, y, depth) : null;
    return { hit, depth, place, ...overlays.pick(x, y, { depth, place }) };
  }

  async function select(x, y) {
    const { hit, place, point, areas } = await whatIsAt(x, y);
    const from = [...(point ? [point.id] : []), ...areas.map((area) => area.id)];
    const chosen = (main, highlight, marker) => {
      const sections = main ? [main] : [];
      for (const area of areas) sections.push(featureSection(overlayById(area.id), area.properties, sections.length > 0));
      return sections.length ? { sections, highlight, marker, overlays: from } : null;
    };

    if (point) {
      state.set({ selection: chosen(featureSection(overlayById(point.id), point.properties), null, point.position) });
    } else if (hit?.kind === 'tree') {
      const table = trees();
      state.set({ selection: chosen(table && treeSection(describeTree(table, hit.id)), { kind: 'tree', id: hit.id }, null) });
    } else if (hit?.kind === 'building') {
      // Lit up at once; its details follow when they are read.
      const highlight = { kind: 'building', id: hit.id };
      const waiting = { sections: [], highlight, marker: null, overlays: from };
      state.set({ selection: waiting });
      const properties = await buildings.describe(hit.level, hit.key, hit.k).catch((error) => console.error(error));
      if (state.get().selection === waiting) state.set({ selection: properties ? chosen(buildingSection(properties), highlight, null) : null });
    } else {
      state.set({ selection: chosen(null, null, place) });
    }
  }

  onClick(canvas, select);
  return { whatIsAt, select };
}
