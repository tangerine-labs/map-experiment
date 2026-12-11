# Copenhagen 3D

A web viewer of Copenhagen drawn with [three.js](https://threejs.org) alone, on WebGPU: no map
library and nothing fetched from another server. Every building stands at a height measured from the national
lidar survey (Danmarks Højdemodel), on ground that follows the same survey's terrain model, so the
city's hills, ramparts and cuttings are there. The map on the ground is our own drawing of
OpenStreetMap, and the municipality's trees are drawn as trees, each with its measured crown. A sun
lights it all and casts shadows.

Buildings can be coloured by height, construction year, preservation value, road noise, green
roofs, roof treatment, or the wall and roof material of the building register. A click on a
building, a tree or anything else that is drawn shows its details.

On top of that, some of Copenhagen Municipality's open map layers can be switched on: districts,
neighbourhoods and local plans as outlines that follow the ground, with their names, and city
inventory such as street lights, bike racks and public toilets as dots.

```sh
npm install
npm run dev      # http://localhost:5173
```

The built data is in the repository (`public/`), so the viewer runs without any of the data steps
below.

Moving about: drag to move the view, turn the wheel or pinch to zoom, and drag with the right
button (or with ctrl, or with two fingers together) to turn and tilt it; two fingers turning about
each other turn the map with them. A double click comes a zoom level closer to the place clicked,
and with shift goes a level back. When the map has the focus (tab to it, or click it), the arrow
keys move the view by 100 pixels, plus and minus zoom by a level, and shift with the arrow keys
turns it by 15 degrees or tilts it by 10.

```sh
npm run build    # the site, to dist/
npm run preview  # serves dist/
npm test         # unit tests
npm run dev      # then, in another terminal, the viewer in a real browser:
npm run test:smoke
```

`test:smoke` needs Chrome on the machine and nothing installed in the project; it takes the
address of another server as an argument (`npm run test:smoke -- http://localhost:4173`). It
checks that the viewer draws with WebGPU; that the ground, the buildings and the trees are drawn within the budget of 300 draw calls
and 4 million triangles a frame; that a link written before the viewer was rewritten opens the
view it always did; that buildings, trees, dots and areas are hovered and clicked, and that a
building inside an area is shown before the area; that the keys, the double click, a drag and
fingers on a touch screen move the view, and that a drag selects nothing; that every overlay switches on and off and the
areas' names show; that buildings are recoloured; that night falls and lifts again with the street
lamps lit, drawn near the camera and lighting the walls; that nothing is drawn while nothing changes, by day or by night, with everything
switched on; that the browser's console stays free of errors; and that no request
leaves the server.

## Street-level spike (WebGPU)

`street.html` (`npm run dev`, then http://localhost:5173/street.html) is a throwaway trial of
where the viewer is going: a driving game drawn with three's `WebGPURenderer`. It shows nine
square kilometres around Nyhavn by night, from a car. It needs a browser with WebGPU.

- The ground is not a picture but triangles, one mesh per kind of surface, made by
  `scripts/build_ground_vectors.py` from the same OpenStreetMap ways as the ground images
  (`public/data/groundmesh/`). Each square also gets its roads as centre lines with their
  class, width and name, which the autopilot follows.
- The municipality's street lamps light the ground, the walls and the car, all 28,400 of them,
  and a building stops their light. There are no shadow maps for it: `scripts/build_lamp_light.py`
  measures, for every lamp, how far it is to the first building in each of 128 directions
  (`public/data/lamps/lamps.bin`, 4 MB), and the materials work the light out from that
  (`src/scene/lamplight.js`, which the map's night uses too). It is a
  shadow in plan: only buildings cast one, whatever the heights, and light gets 3 m into a
  footprint, since a wall as drawn can stand that far behind it. Key L swaps this for three's
  own lights on the 160 nearest lamps, which shine through buildings, to compare.
- The frame goes through screen-space reflections, ambient occlusion and bloom. Keys 1 to 5
  switch reflections, occlusion, bloom, the wet ground and the smoothing of edges on and off.
- Smooth surfaces mirror the street around the car where the screen has nothing to show them:
  six small pictures of the surroundings, drawn anew every 20 frames (key 6). A rougher surface
  reads a blurrier copy of them.
- The municipality's trees stand along the streets, each a trunk and a crown of its measured
  height and width, in plain shapes. A building stops the car when it is driven by hand.
- There are three routes to drive against the clock (`?route=harbour`, `bredgade`, `bridges`; N
  goes to the next): the shortest way along OSM's roads between two places, marked with a light
  every ten metres and a gate of light at the end. The clock starts when the car moves, R starts
  again, and the best time by hand is kept in the browser. P hands the wheel to the autopilot.
  One-way streets are not known to it. `?at=lon,lat` and `?road=Name` drive about without a route.
- The car slides when turned hard at speed or with the handbrake (space), leans in bends, and casts
  a shadow in every lamp's light: the lamp light asks whether the car's box is in the way.
  `src/street/drive.js` and `route.js` are plain arithmetic, with tests.
- It is drawn at 60 frames a second, with fewer pixels than the screen has where that is what it
  takes: `src/street/pace.js` starts at about a full-HD picture's worth, draws smaller as soon as
  the graphics card falls behind, and now and then tries a larger picture, which it keeps only if
  one a good deal larger held. The top line shows the size drawn; `?share=1` draws every pixel of
  the screen regardless. The mirror images are searched for on metal only, which is all that three
  shows them on; the six pictures of the surroundings are drawn one a frame; and a lamp that is
  out of reach of a surface costs it nothing.
- The puddles, the car and the moonlight are rendering choices; nothing is drawn on a building.

Arrows or WASD drive, space brakes, P hands the car to the autopilot, C changes the camera.
`?at=longitude,latitude` starts elsewhere, `?road=Name` on a road of that name near there, `?lamps=lights` starts with three's lights.

The ground is built for every square of the terrain (`uv run scripts/build_ground_vectors.py
--all`, after `npm run data:fetch` for the OpenStreetMap ways); the page loads the nine around
where it starts. Bridges are their own meshes, at the height the lidar has their decks. The
files hold only what the page reads.

## How it is put together

The viewer works in metres, in ETRS89 / UTM zone 32N (EPSG:25832) moved to an origin in the middle
of the area: x is east, y is up and z is south. Grid north is about 3 degrees clockwise of true
north here; the compass and the bearing in the URL are true, and the geometry is left on the grid.
The URL hash is `#zoom/latitude/longitude/bearing/pitch`, with the zoom levels of web maps.

| Module | Holds |
| --- | --- |
| `src/app.js` | Wiring only |
| `src/overlays.js` | Wiring for the overlays: loading, drawing, their names, and what is under a point |
| `src/select.js` | The one answer to what is under the pointer, and what a click selects |
| `src/state.js` | The one store that the scene and the interface share |
| `src/geo/` | Projection, tile grid, zoom, framing and URL hash, what the keys and a twist of two fingers do to the view, points on the screen, the shape of a tree, the light of day and of night, the box the shadows cover and a street lamp's pool of light: pure functions, with tests |
| `src/modes.js`, `src/materials.js` | Colour modes and building materials: data and pure functions, with tests |
| `src/data/` | Loading the manifest, the terrain's height tiles with their pictures, the building tiles, the table of trees, the overlays, the street lamps and what stops their light; height lookup; the tile store they share. Pure, with tests |
| `src/scene/` | Renderer, camera, sky and light, terrain, buildings, trees, overlays, night, its street lamps and their light on the walls, picking |
| `src/ui/` | The panel's colour menu, legend, night switch and overlay switches, the details of what was clicked, the areas' names, compass, zoom buttons, scale, URL hash and credits |

The layering rule: `ui/` never imports three, and `scene/` touches no page element but its canvas.
The two talk only through `state.js`: the interface writes what the user asked for, the scene
draws it. `geo/`, `data/` and `modes.js` know neither and are plain functions under unit test.
A frame is drawn only when something has changed; an idle page draws nothing. It is drawn by
three's `WebGPURenderer`, which uses WebGPU where the browser has it and WebGL 2 where it has
not. All materials are three.js's own. The viewer says what a shader computes in two places only,
both as three's nodes: how a colour gets from the light to the screen (`src/scene/output.js`: tone
mapping, the screen's colours, the haze, and for the sky a grain against bands), and the depth
written for picking. That is done by each material as it draws, so there is no post-processing;
there are no workers, and no images or fonts but the data generated here.

**Buildings.** Every building is real triangles with one material, whether its shape comes from
the city model or from its footprint and the lidar's roof levels. Nothing is drawn on a building
that is not in the data: no windows and no facade patterns. From far away a building is a plain
block (2 km tiles); within 1 to 2.2 km of the point looked at it has its real shape (500 m tiles),
and each detail tile takes over its part of the coarse tile. The wall and roof material from the
building register is a colour mode, and also sets how each surface takes the light: glass and
metal mirror the sky; brick, wood and thatch are matte.

**Ground.** The map on the ground is our own drawing of OpenStreetMap's land use, water, roads,
railways and paths (`public/data/ground/`): flat colours, no labels and no buildings. The whole
area is one image at 8 m per pixel, which is there in the first frame; within 1.2 to 2.2 km of
the point looked at, each square kilometre of terrain comes with its own image at 1 m per pixel,
fetched and dropped together with its heights. A tile more than 1.2 km from the eye is drawn
from every second of its height samples, which is a quarter of its triangles: the ground between
the samples kept is then off by under 0.65 m at 99 in 100 places, where a pixel is 0.9 m of
ground or more. Beyond the map area the ground is a blurred copy
of the image's edge.

**Light.** The sky is a dome coloured by a few numbers (`src/geo/light.js`): haze at the
horizon, blue overhead, a glow towards the sun, which stands 42 degrees up in the south-west.
The sun's colour and strength are worked out from the sky's, so that a level matte surface in
the sun shows its own colour: a flat roof is a little darker and stronger than its swatch in the
legend, which is the tone mapping's doing. A light colour loses up to 11 of 255 in a channel; a
dark one up to 31, most in its weakest channel. Out of the sun a surface gets under half the
light, and bluer.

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
night preset of `src/geo/light.js`, and "?night=1" in the URL, before the hash, keeps it. The
sky is a dark dome that lightens a little towards the horizon, with no moon and no stars in it. A
level surface gets about a fifth of the day's light, slightly cooler, from the sky, from a weak
light opposite and from moonlight that has a direction and casts no shadows, so roof shapes and
walls still read. The tone mapping takes most from dark colours, and in that light the darkest of
a legend came out near black: roofing felt at 13 of 255, the oldest buildings at 9. So while a
colour mode is on, the buildings alone get 2.2 times the light. A colour then keeps its hue
(within 11 degrees, 4 for most) and is drawn at about 0.6 of its swatch's brightness, roofing felt
at 34 and the oldest buildings at 14. The legend keeps the day's colours, and says so. Mirrors
show the night sky, which is kept dimmer in them than a white wall in the open, so metal and glass
neither glow nor turn black. The ground's picture is the day's, multiplied by a dark tint, with its
darker colours darkened further, which brings every colour of it within 12 of 255 of the night
palette in `scripts/build_ground.py`: water is the darkest thing, roads the lightest. Trees are
their own colours at a third.

The only lights are the municipality's 28,400 street lamps: the overlay of street lights
(`public/overlays/lights.geojson`, 5.1 MB, 0.4 MB compressed), read once, the first time night
falls or the overlay is switched on, whichever comes first. Each is a pool of warm light on the
ground under its mast, one instanced square that adds to what is under it, lying on the plane that
fits the terrain there. The register describes the mast and not the lamp. So the mast's height,
which is written into the description of three masts in four (5 m is used for the rest), sets how
wide the pool is, three mast heights in radius, and how the light falls off is that of a bare
lamp at that height; the colour and the brightness are one choice for all lamps. Nothing is lit
that is not a lamp in the register: no windows, no traffic.

The lamps light the buildings too, as in the street-level spike and with its code
(`src/scene/lamplight.js`): every lamp of the city at once, worked out in the buildings' material,
and a building stops the light. It needs a second file, `public/data/lamps/lamps.bin` (4 MB), which
has for every lamp how far it is to the first building in each of 128 directions
(`scripts/build_lamp_light.py`); it is fetched the first time night falls, and the buildings are
drawn without the light until it is there. It is a shadow in plan: only buildings cast one, whatever
the heights, and the pools on the ground are not stopped by anything. A wall is lit by the 16
nearest lamps within 45 m. A smooth wall, glass or metal, also shows a glint of each lamp up to
400 m from the camera, fading to none at 900 m; further off a wall is only made brighter, and from
1.4 to 2.2 km that fades out too: there a lamp's light on a wall is smaller than a pixel, and
nothing is worked out for it. On an Apple graphics card at 2880 by 1800 pixels the light
on the walls takes 0.7 ms of a frame at street level, 2 to 4 ms over the inner city, and nothing
measurable from further out (`night.stats().walls` has what it holds: 14 MB of textures).

Near the camera the lamps themselves are drawn: a mast of the register's height and a ball of
light at its top, plain shapes, since the register says nothing of what a lamp looks like. A head
smaller than a pixel is drawn a pixel large and dimmer, and from further away not at all; a mast
is left out when it is thinner than half a pixel. No lamp lights a tree, and no mast is drawn by
day: the lamps are not fetched until night falls.
There are no lamps outside Copenhagen Municipality, so Frederiksberg is dark. 92% of the lamps
stand within 5 m of a road, path or square of the ground's picture, and 99% within 10 m.

The overlays are not lit by anything, so the night is given to them by hand: a dot is drawn at
0.7 of its brightness, its white rim a light grey; an outline in a dark colour is mixed with
white until it can be seen on the dark map; and a name is in light letters with a dark halo.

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

**Overlays.** Each overlay is one GeoJSON file (`public/overlays/`), fetched when it is first
switched on. An area is drawn as its outline, a line of constant width on the screen lifted a
little off the ground. The line bends where the ground does: the ground is sampled every 4 m along
each edge and a point is kept where leaving it out would put the line more than 0.25 m off, so
with all the areas on there are about 65,000 pieces, 130,000 triangles. The areas are not tinted.
A dot is one point, drawn as a square of two triangles that faces the screen, larger from close up. An area's name stands at the middle of its roomiest
part, and is hidden when a hill or a building is in front of that place; that is found from the
depths of a small picture drawn off screen a moment after the view comes to rest, not from a frame
on the screen.

**What is under the pointer** is asked once (`src/select.js`). The scene draws the one pixel
under it with each building and tree in a colour of its own, and reads back which it is and how
far away. The answer does not come at once: the graphics card is asked for the pixel and hands
it over when it has drawn it, a few milliseconds later, and the page waits for nothing meanwhile.
An answer that a later question has overtaken is dropped. As the pointer moves, the question is
put before the frame is drawn, so that the pixel is not kept waiting behind a whole frame. Dots
and areas are then looked for at that
place on the ground, and none that lies behind what was hit counts. A dot comes first, then the building or tree, then the areas, the
one switched on last first; all of them are shown in the one details panel.

## Data

Everything the viewer shows is open data with a stated licence, and all of it is served from
this repository: the page makes no request to any other server.

| Part | Source | Licence |
| --- | --- | --- |
| Building heights and roof levels | Computed here from Danmarks Højdemodel (surface model minus terrain model, on 1 m and 0.4 m grids), via Datafordeler. Credited as "© Danmarks Meteorologiske Institut, Kort og Grunddata", here and wherever else the height model is used | CC BY 4.0 |
| Ground elevation | Danmarks Højdemodel terrain model, via Datafordeler | CC BY 4.0 |
| Construction year, use, floors, wall and roof material | BBR, the Danish building register, via Datafordeler | CC BY 4.0 |
| Preservation value, green roofs | Copenhagen Municipality's open map layers, via its WFS ([catalogue](https://www.opendata.dk/city-of-copenhagen)) | CC BY 4.0 |
| Road noise | Same | CC0 1.0 |
| Trees: place, species, planting year | The municipality's tree register, same WFS | CC BY 4.0 |
| Tree heights and crowns | Computed here from Danmarks Højdemodel (0.4 m surface) | CC BY 4.0 |
| Overlays: boundaries, local plans, city inventory | The municipality's open map layers, same WFS | CC BY 4.0 (public toilets and street lights: CC0 1.0) |
| Whole buildings inside Copenhagen Municipality, close up | The municipality's 3D city model from 2011 ([catalogue](https://www.opendata.dk/city-of-copenhagen/kobenhavn-3d-bymodel)) | CC BY 4.0 |
| Building footprints; the map drawn on the ground | OpenStreetMap | ODbL |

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
- **Whole buildings from the city model.** Close up, 43,337 buildings (37% of all, most of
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
    faces, and the building is stood on the drawn ground, which is level under it (see Ground).
  - From far away these buildings are blocks on their footprints like the rest.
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
- **Ground** is the terrain model on a 4 m grid, in metres above sea level, drawn at true scale.
  It runs from sea level to about 50 m, at the northern edge of the map area in Gladsaxe. The
  height grids in `public/data/terrain/` are the one statement of where the ground is: the viewer
  draws them, and the buildings and trees are stood on heights read back from them. Three things
  are changed from the survey:
  - The ground under each building, and in a courtyard it encloses, is levelled to the median
    height there. A building's walls and roof are drawn from one ground level, so on a slope its
    foot would otherwise hang in the air on one side and sink into the hill on the other.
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
npm run data:fetch   # OSM footprints and ground features, BBR records, the municipal layers and
                     # the city model (1 GB) -> data/raw
npm run data:build   # everything in public/; the first run downloads about 9 GB of elevation data
                     # and keeps 0.8 GB of it in data/raw/dhm, later runs read that
npm run data:check   # the building tiles against the data they were built from
```

`data/` is not in the repository. `MAP_DATA_DIR` points the scripts at a data folder kept
elsewhere. `data:build` runs the build scripts in the order of the table, each reading what the
ones before it wrote.

| Script | Does |
| --- | --- |
| `scripts/fetch_osm.py` | Downloads building footprints, and what the map on the ground is drawn from, from the Overpass API |
| `scripts/fetch_bbr.py` | Downloads existing buildings in the area from BBR |
| `scripts/fetch_kk.py` | Downloads the licensed municipal layers from Copenhagen Municipality's WFS (no key needed) |
| `scripts/fetch_citymodel.py` | Downloads the municipality's 3D city model and extracts its faces |
| `scripts/build_buildings.py` | Measures heights from the elevation model, joins BBR and the municipal building layers, writes `data/derived/buildings.parquet` |
| `scripts/build_roofs.py` | Cuts roof parts out of the 0.4 m surface, writes `data/derived/roofs.parquet` |
| `scripts/build_roof_shapes.py` | Tidies the roof parts using the footprints, writes `data/derived/roof_shapes.parquet` and `roof_methods.parquet` |
| `scripts/build_mesh.py` | Decides which buildings are drawn from the city model, writes `data/derived/mesh_buildings.parquet` |
| `scripts/build_heights.py` | Downloads the terrain model at 2 m, levels the ground under the buildings and writes it as height grids in UTM: 1 km tiles at 4 m and the whole area at 40 m in `public/data/terrain/`, and the terrain's entry in `public/data/manifest.json` |
| `scripts/build_building_tiles.py` | Writes every building as triangles, standing on the ground of those height grids: binary glTF tiles with a list of their buildings in `public/data/buildings/`, and the buildings' entry in the manifest |
| `scripts/build_trees.py` | Measures every tree of the municipal register in the 0.4 m lidar surface, stands it on the ground of those height grids and writes `data/derived/trees.parquet`, the table `public/data/trees/trees.bin` with its description `index.json`, and the trees' entry in the manifest |
| `scripts/build_overlays.py` | Writes the overlays as GeoJSON for boundaries, plans and inventory to `public/overlays/` |
| `scripts/build_ground.py` | Draws OpenStreetMap's land use, water, roads and paths as flat-coloured images to lay on the terrain: one per square kilometre at 1 m per pixel and the whole area at 8 m in `public/data/ground/`, and the ground's entry in the manifest. With `--night`, the same in the night palette into `data/derived/ground-night`, to compare the viewer's night against |
| `scripts/check_building_tiles.py` | Checks the building tiles against the data they were built from (`--validator` also runs the Khronos glTF validator) |
| `scripts/common.py`, `terrain.py`, `ground.py`, `manifest.py`, `glb.py` | Shared: the map area and paths; the terrain as one raster and its levelling; the height of the drawn ground at a point; reading and writing the manifest; reading and writing binary glTF |
