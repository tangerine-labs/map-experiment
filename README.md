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

## Data

| Part | Source | Licence |
| --- | --- | --- |
| Building heights | Computed here from Danmarks Højdemodel (surface model minus terrain model, 1 m grid), via Datafordeler | CC BY 4.0 |
| Ground elevation | Danmarks Højdemodel terrain model, via Datafordeler | CC BY 4.0 |
| Construction year, use, floors | BBR, the Danish building register, via Datafordeler | CC BY 4.0 |
| Preservation value, green roofs | Copenhagen Municipality's open map layers, via its WFS ([catalogue](https://www.opendata.dk/city-of-copenhagen)) | CC BY 4.0 |
| Road noise | Same | CC0 1.0 |
| Overlays: boundaries, local plans, city inventory | Same | CC BY 4.0 (public toilets and street lights: CC0 1.0) |
| Building footprints | OpenStreetMap | ODbL |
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
- **Roof shapes** start from the 0.4 m lidar surface. Each building's surface is sliced into up
  to six height bands above its eaves level (the 15th percentile), each at least 1.5 m tall. The
  lidar says well how much roof lies above each height but poorly where the edges are, so the
  edges are then taken from the footprint. A roof that rises less than 2 m is drawn flat. For
  the rest, each level is first tried as the footprint shrunk inward to the measured area of
  that level, which gives steps parallel to the walls; this is kept when it differs from the
  measured roof by at most 0.5 m of height on average over the footprint. Otherwise (a tower on
  a podium, several buildings drawn as one outline) the measured shape is kept, moved onto the
  wall where it runs within 1.5 m of it, and smoothed. "Roof treatment" in the colour menu
  shows which was used: about 10% flat, 28% shrunk footprint, 63% measured.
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
npm run data:fetch   # OSM footprints, BBR records and the municipal layers (0.4 GB) -> data/raw
npm run data:build   # lidar heights, roof shapes, tiles, terrain and overlays; the first run downloads
                     # about 9 GB of elevation data and keeps 0.8 GB of it in data/raw/dhm
```

| Script | Does |
| --- | --- |
| `scripts/fetch_osm.py` | Downloads building footprints from the Overpass API |
| `scripts/fetch_bbr.py` | Downloads existing buildings in the area from BBR |
| `scripts/fetch_kk.py` | Downloads the licensed municipal layers from Copenhagen Municipality's WFS (no key needed) |
| `scripts/build_buildings.py` | Measures heights from the elevation model, joins BBR and the municipal building layers, writes `data/derived/buildings.parquet` |
| `scripts/build_roofs.py` | Cuts roof parts out of the 0.4 m surface, writes `data/derived/roofs.parquet` |
| `scripts/build_roof_shapes.py` | Tidies the roof parts using the footprints, writes `data/derived/roof_shapes.parquet` and `roof_methods.parquet` |
| `scripts/build_tiles.py` | Writes vector tiles to `public/tiles/`: buildings for zooms 11 to 14, roof parts for zoom 15; the viewer overzooms from there |
| `scripts/build_terrain.py` | Downloads the terrain model at 2 m, levels the ground under the buildings and writes elevation tiles for zooms 10 to 14 to `public/tiles/terrain/` |
| `scripts/build_overlays.py` | Writes the overlays: tiles for municipal trees to `public/tiles/`, GeoJSON for boundaries, plans and inventory to `public/overlays/` |
