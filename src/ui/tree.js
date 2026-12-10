// What the details panel says of a tree: what the municipal register says of
// it, and its height and crown width where the lidar measured them. Words only:
// the panel itself is ui/details.js.

const KINDS = { street: 'Street tree', park: 'Park tree', private: 'Private tree', other: 'Not classified' };

/** The section (see ui/details.js) for a tree. `tree` is what describeTree (data/trees.js) gives. */
export function treeSection(tree) {
  const metres = (value) => `${value.toFixed(1)} m`;
  return {
    kicker: 'Municipal tree',
    title: tree.name ?? 'Tree, species not recorded',
    rows: [
      tree.species && ['Species', tree.species],
      tree.planted && ['Planted', tree.planted],
      tree.kind && ['Kind', KINDS[tree.kind] ?? tree.kind],
      tree.place && ['Place', tree.place],
      tree.height != null && ['Height', metres(tree.height)],
      tree.crown != null && ['Crown width', metres(tree.crown)],
    ].filter(Boolean),
    notes: [
      tree.height != null
        ? 'Height and crown measured in the lidar survey, flown in spring before the leaves were out.'
        : 'Not in the lidar survey: planted after it, or too thin to show. Drawn as a newly planted tree.',
    ],
    link: null,
    secondary: false,
  };
}
