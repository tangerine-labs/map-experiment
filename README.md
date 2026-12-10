# Copenhagen 3D

A web viewer of Copenhagen where every building is extruded to a height measured from the national
lidar survey (Danmarks Højdemodel), on a vector basemap. Buildings can be coloured by height,
construction year, preservation value, road noise or green roofs, and clicking one shows its
details. From zoom 15, roofs take their shape from the lidar surface. The ground follows the same
survey's terrain model, so the city's hills, ramparts and cuttings are there.

On top of that, some of Copenhagen Municipality's open map layers can be switched on:
districts, neighbourhoods and local plans, and city inventory such as trees, street lights, bike
racks and public toilets.

```sh
npm install
npm run dev      # http://localhost:5173
```

The built tiles are in the repository, so the viewer runs without any of the data steps below.

## The three.js viewer

A second viewer is being built at `/next.html`, drawn with [three.js](https://threejs.org) alone:
no map library and no basemap from elsewhere. So far it shows the ground with its map drawn on it,
the buildings and the municipality's trees, lit by a sun that casts shadows. It reads and writes
the same URL hash as the viewer above, and frames it the same, so a link opens the same view in
either. A click on a building or a tree shows its details.

Every building is real triangles with one material, whether its shape comes from the city model or
from its footprint and the lidar's roof levels. Nothing is drawn on a building that is not in the
data: no windows and no facade patterns. From far away a building is a plain block (2 km tiles);
within 1 to 2.2 km of the point looked at it has its real shape (500 m tiles), and each detail tile
takes over its part of the coarse tile. The colour modes, the legend and the details of a clicked
building are those of the viewer above, plus the wall and roof material from the building register,
which also sets how each surface takes the light: glass and metal mirror the sky, brick, wood and
thatch are matte.

It works in metres, in ETRS89 / UTM zone 32N (EPSG:25832) moved to an origin in the middle of the
area: x is east, y is up and z is south. Grid north is about 3 degrees clockwise of true north
here; the compass and the bearing in the URL are true, and the geometry is left on the grid.

| Folder | Holds |
| --- | --- |
| `src/next/app.js` | Wiring only |
| `src/next/state.js` | The one store that the scene and the interface share |
| `src/next/geo/` | Projection, tile grid, zoom, framing and URL hash, the shape of a tree, the light of day and of night, the box the shadows cover and a street lamp's pool of light: pure functions, with tests |
| `src/next/modes.js`, `materials.js` | Colour modes and building materials: data and pure functions, with tests |
| `src/next/data/` | Loading the manifest, the terrain's height tiles with their pictures, the building tiles, the table of trees and the street lamps; height lookup; the tile store they share |
| `src/next/scene/` | Renderer, camera, sky and light, terrain, buildings, trees, night and its street lamps, picking. Touches no page element but its canvas |
| `src/next/ui/` | Attribution, layer switches, the night switch, compass, scale, URL hash, colour menu and legend, building and tree details. Never imports three |

```sh
npm test         # unit tests
npm run dev      # then, in another terminal, the viewer in a real browser:
npx --yes --package playwright node tests/smoke.mjs
```

The second command needs Chrome on the machine and nothing installed in the project. It checks
that the ground, the buildings and the trees are drawn within the budget of 300 draw calls and
4 million triangles a frame, that the view is framed as the viewer above frames it, that buildings
and trees are hovered and clicked, that the trees can be switched off, that buildings are
recoloured, that night falls and lifts again with the street lamps lit, that nothing is drawn
while nothing changes, by day or by night, and that no request leaves the server.

**Ground.** The map on the ground is our own drawing of OpenStreetMap's land use, water, roads,
railways and paths (`public/data/ground/`): flat colours, no labels and no buildings. The whole
area is one image at 8 m per pixel, which is there in the first frame; within 1.2 to 2.2 km of
the point looked at, each square kilometre of terrain comes with its own image at 1 m per pixel,
fetched and dropped together with its heights. Beyond the map area the ground is a blurred copy
of the image's edge.

**Light.** The sky is a dome coloured by a few numbers (`src/next/geo/light.js`): haze at the
horizon, blue overhead, a glow towards the sun, which stands 42 degrees up in the south-west.
The sun's colour and strength are worked out from the sky's, so that a level matte surface in
the sun shows its own colour: a flat roof is within 17 of 255 of its swatch in the legend in any
one channel, a little darker and stronger, which is the tone mapping's doing. Out of the sun a
surface gets under half the light, and bluer.

The sun casts shadows from one map of 4096 texels, fitted around the point looked at: wider the
further away and the lower the camera looks, in fixed sizes on a grid fixed to the ground, so
shadow edges stay where they are as the view moves. A texel is 0.2 m on the ground at street
level and 1 to 2 m over a neighbourhood, and the edges are softened over a few texels. The map is
drawn again only when the view has moved a sixteenth of what it covers or new tiles have arrived,
never while turning about a point. Buildings and the near trees cast; everything receives. With
the point looked at more than 5 km away the shadows fade, and from 8 km there are none: there is
one map and no cascade of them.

**Reflections.** Surfaces mirror the sky and nothing else: one image of the dome over
street-coloured ground. No building is mirrored in another or in the water. A metal roof shows it
plainly, as a sheen that follows the view. Glass walls are as smooth as the register says, but
glass turns back only a few percent of what falls on it squarely, so from above a glass building
looks like any other; brick, tile and felt show no mirror image at all.

**Night.** The switch in the panel changes the light, not the colours: the same scene under the
night preset of `src/next/geo/light.js`, and "?night=1" in the URL, before the hash, keeps it. The
sky is a dark dome that lightens a little towards the horizon, with no moon and no stars in it. A
level surface gets about a fifth of the day's light, slightly cooler, from the sky, from a weak
light opposite and from moonlight that has a direction and casts no shadows, so roof shapes and
walls still read. A colour of a colour mode keeps its hue (within 12 degrees, 4 for most) and is
drawn at about 0.4 of its legend swatch's brightness; the legend itself is left as it is. Mirrors
show the night sky, which is kept dimmer in them than a white wall in the open, so metal and glass
neither glow nor turn black. The ground's picture is the day's, multiplied by a dark tint, with its
darker colours darkened further, which brings every colour of it within 12 of 255 of the night
palette in `scripts/build_ground.py`: water is the darkest thing, roads the lightest. Trees are
their own colours at a third.

The only lights are the municipality's 28,400 street lamps, fetched the first time night falls
(`public/overlays/lights.geojson`, 5.1 MB, 0.4 MB compressed). Each is a pool of warm light on the
ground under its mast, one instanced square that adds to what is under it, lying on the plane that
fits the terrain there. The register describes the mast and not the lamp. So the mast's height,
which is written into the description of three masts in four (5 m is used for the rest), sets how
wide the pool is, three mast heights in radius, and how the light falls off is that of a bare
lamp at that height; the colour and the brightness are one choice for all lamps. No lamp lights a
wall or a tree, and nothing is lit that is not a lamp in the register: no windows, no traffic.
There are no lamps outside Copenhagen Municipality, so Frederiksberg is dark. 92% of the lamps
stand within 5 m of a road, path or square of the ground's picture, and 99% within 10 m.

**Trees.** All 74,604 trees of the municipal register are drawn, from one table
(`public/data/trees/`, 9.3 MB, about 5 MB compressed). The 62,084 that the lidar shows each have
a measured crown: how far it reaches in 12 directions at 6 heights. Near the point looked at, each
of those is drawn with exactly that outline, closed at its measured height, on a trunk that leans
the way its crown does. Further off, a tree is a simple crown of its measured height and width,
and from two kilometres a pyramid of four triangles. The switch is made by triangle count, at most
about 600,000 for all trees, so it comes sooner in a dense park. Three things are not measured:
the crown's underside, which the lidar cannot see and which is drawn as a shallow bowl in to the
trunk; the trunk's thickness; and the leaf and bark colours, which go by genus. The 12,520 trees
the lidar does not show are drawn as newly planted ones, from the register alone. A click on a
tree shows what the register says of it, and its measured height and crown width.

## Data

| Part | Source | Licence |
| --- | --- | --- |
| Building heights | Computed here from Danmarks Højdemodel (surface model minus terrain model, 1 m grid), via Datafordeler | CC BY 4.0 |
| Ground elevation | Danmarks Højdemodel terrain model, via Datafordeler | CC BY 4.0 |
| Construction year, use, floors | BBR, the Danish building register, via Datafordeler | CC BY 4.0 |
| Preservation value, green roofs | Copenhagen Municipality's open map layers, via its WFS ([catalogue](https://www.opendata.dk/city-of-copenhagen)) | CC BY 4.0 |
| Road noise | Same | CC0 1.0 |
| Overlays: boundaries, local plans, city inventory | Same | CC BY 4.0 (public toilets and street lights: CC0 1.0) |
| Whole buildings inside Copenhagen Municipality, close up | The municipality's 3D city model from 2011 ([catalogue](https://www.opendata.dk/city-of-copenhagen/kobenhavn-3d-bymodel)) | CC BY 4.0 |
| Building footprints; the map drawn on the ground in the three.js viewer | OpenStreetMap | ODbL |
| Basemap | [OpenFreeMap](https://openfreemap.org) vector tiles of OpenStreetMap data | ODbL |

The area is a 14 x 15 km box around Copenhagen Municipality, including Frederiksberg and the edges
of the neighbouring municipalities: about 118,000 buildings.

How the numbers are made:

- **Height** is the 90th percentile of height above ground among the 1 m lidar samples inside the
  footprint. "Highest roof point" is the 99th percentile and "median roof height" the 50th.
- **Register data** is attached where a BBR building coordinate falls inside the footprint. Where
  several do, the record with the largest built area is used. About 72% of footprints get a
  construction year (95% of those over 100 m2); most of the rest are sheds and garages.
- **Municipal building data** comes from layers that use the municipality's own footprints, which
  never line up exactly with the OpenStreetMap outlines. A municipal polygon is taken as the same
  building when the overlap covers at least half of the smaller outline; the largest overlap wins.
  Road noise is modelled per dwelling, and a building gets the level at its most exposed one. These
  layers stop at the municipal boundary, so Frederiksberg and the neighbouring municipalities have
  none of it.
- **Licences.** Only municipal layers with a licence stated in the catalogue are used;
  `scripts/fetch_kk.py` lists each with its catalogue entry. The catalogue states the licence
  either on the dataset or on each of its files, so both need checking. The municipality's WFS
  also serves layers that are not in the catalogue at all (its own footprints with addresses,
  solar potential, lidar-detected trees, surface temperature, the 2024 municipal plan, school
  districts, benches); those are left out.
- **Whole buildings from the city model.** From zoom 15, 43,337 buildings (37% of all, most of
  those inside Copenhagen Municipality) are drawn from the municipality's 3D model: its real
  walls and sloped roofs, as triangle meshes. "Roof treatment" in the colour menu shows which.
  - The model dates from 2011 and has no building ids. Each face is given to a footprint, and
    a building is drawn from the model only when its roof faces cover at least 80% of the
    footprint and its median and 90th-percentile heights are within 1.5 m of the lidar's.
    76% of the footprints with model faces pass; the rest are newer, altered or misaligned.
  - A wall goes to the building whose roof edge it hangs from, since a footprint can be
    drawn some metres inside the model's outline; a wall that hangs from no roof goes to
    the footprint within 1.5 m of it.
  - Heights are taken above each building's own ground level, from the model's bottom
    faces, and the building is stood on the terrain, which is level under it (see Ground).
  - Zoomed out, and for hover and click, these buildings still use the footprint as a block.
- **Roof shapes of all other buildings** come from the lidar surface, drawn as up to six
  stacked levels above the eaves (the lidar's 15th percentile), each at least 1.5 m tall.
  The lidar says well how much roof lies above each height but poorly where the edges are,
  so the edges are taken from the footprint. A roof that rises less than 2 m is drawn flat.
  Otherwise each level is first tried as the footprint shrunk inward to the measured area of
  that level, and kept when it differs from the measured roof by at most 0.5 m of height on
  average over the footprint. Failing that, the measured shape is kept, moved onto the wall
  where it runs within 1.5 m of it, and smoothed.
- A building that reads as ground level in the lidar but has a floor count is drawn at 3.2 m per
  floor and marked as estimated. This applies to a handful of buildings newer than the survey.
- **Ground** is the terrain model at about 5 m per pixel, in metres above sea level, drawn at true
  scale (`TERRAIN_EXAGGERATION` in `src/main.js` makes it taller). It runs from sea level to
  about 50 m, at the northern edge of the map area in Gladsaxe. Three things are changed from the survey:
  - The ground under each building, and in a courtyard it encloses, is levelled to the median
    height there. The viewer stands every shape on the ground under its own centre, so on a slope
    a roof part would otherwise sit higher or lower than the walls it belongs to: before
    levelling, 4,900 buildings had a roof part more than 0.5 m off. About 180 still do, mostly
    buildings whose centre lies outside their own outline.
  - Ground more than 8 m below sea level is raised to that. These are excavations that were open
    on the day of the survey and have since been built on.
  - The terrain continues 2 km beyond the map area and is eased down to sea level over the outer
    kilometre, so the ground does not end in a cliff. Beyond that the map is flat.

Checked against the independent [Copenhagen Building LiDAR Metrics](https://github.com/greyscalar/copenhagen-building-lidar-metrics)
dataset on 20,000 buildings: median absolute difference 0.18 m, and 94% of buildings over 50 m2
agree within 1 m.

## Rebuilding the data

Needs [uv](https://docs.astral.sh/uv/) and a free Datafordeler API key in `.env`:

```
DATAFORDELER_API_KEY=...
```

```sh
npm run data:fetch   # OSM footprints, BBR records and the municipal layers and city model (1 GB) -> data/raw
npm run data:build   # lidar heights, roof shapes, tiles, terrain and overlays; the first run downloads
                     # about 9 GB of elevation data and keeps 0.8 GB of it in data/raw/dhm
```

| Script | Does |
| --- | --- |
| `scripts/fetch_osm.py` | Downloads building footprints, and what the map on the ground is drawn from, from the Overpass API |
| `scripts/fetch_bbr.py` | Downloads existing buildings in the area from BBR |
| `scripts/fetch_kk.py` | Downloads the licensed municipal layers from Copenhagen Municipality's WFS (no key needed) |
| `scripts/fetch_citymodel.py` | Downloads the municipality's 3D city model and extracts its faces |
| `scripts/build_buildings.py` | Measures heights from the elevation model, joins BBR and the municipal building layers, writes `data/derived/buildings.parquet` |
| `scripts/build_roofs.py` | Cuts roof parts out of the 0.4 m surface, writes `data/derived/roofs.parquet` |
| `scripts/build_roof_shapes.py` | Tidies the roof parts using the footprints, writes `data/derived/roof_shapes.parquet` and `roof_methods.parquet` |
| `scripts/build_mesh.py` | Picks the buildings to draw from the city model and writes their meshes to `public/tiles/mesh/` |
| `scripts/build_tiles.py` | Writes vector tiles to `public/tiles/`: buildings for zooms 11 to 14, roof parts for zoom 15; the viewer overzooms from there |
| `scripts/build_terrain.py` | Downloads the terrain model at 2 m, levels the ground under the buildings and writes elevation tiles for zooms 10 to 14 to `public/tiles/terrain/` |
| `scripts/build_heights.py` | Writes the same terrain, levelled under the buildings on its own grid, as height grids in UTM for the three.js viewer: 1 km tiles at 4 m and the whole area at 40 m in `public/data/terrain/`, and the terrain's entry in `public/data/manifest.json` |
| `scripts/build_building_tiles.py` | Writes every building as triangles for the three.js viewer, standing on the ground of those height grids: binary glTF tiles with a list of their buildings in `public/data/buildings/`, and the buildings' entry in the manifest |
| `scripts/check_building_tiles.py` | Checks those tiles against the data they were built from (`--validator` also runs the Khronos glTF validator) |
| `scripts/build_trees.py` | Measures every tree of the municipal register in the 0.4 m lidar surface, stands it on the ground of those height grids and writes `data/derived/trees.parquet`, the table `public/data/trees/trees.bin` with its description `index.json`, and the trees' entry in `manifest.json` |
| `scripts/build_overlays.py` | Writes the overlays: tiles for municipal trees to `public/tiles/`, GeoJSON for boundaries, plans and inventory to `public/overlays/` |
| `scripts/build_ground.py` | Draws OpenStreetMap's land use, water, roads and paths as flat-coloured images for the three.js viewer to lay on the terrain: one per square kilometre at 1 m per pixel and the whole area at 8 m in `public/data/ground/`, and the ground's entry in the manifest. With `--night`, the same in the night palette into `data/derived/ground-night`, to compare the viewer's night against |
