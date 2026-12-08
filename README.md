# Copenhagen 3D

A web viewer of Copenhagen where every building is extruded to a height measured from the national
lidar survey (Danmarks Højdemodel), on a vector basemap. Buildings can be coloured by height or by
construction year, and clicking one shows its details.

```sh
npm install
npm run dev      # http://localhost:5173
```

The built tiles are in the repository, so the viewer runs without any of the data steps below.

## Data

| Part | Source | Licence |
| --- | --- | --- |
| Building heights | Computed here from Danmarks Højdemodel (surface model minus terrain model, 1 m grid), via Datafordeler | CC BY 4.0 |
| Construction year, use, floors | BBR, the Danish building register, via Datafordeler | CC BY 4.0 |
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
- A building that reads as ground level in the lidar but has a floor count is drawn at 3.2 m per
  floor and marked as estimated. This applies to a handful of buildings newer than the survey.

Checked against the independent [Copenhagen Building LiDAR Metrics](https://github.com/greyscalar/copenhagen-building-lidar-metrics)
dataset on 20,000 buildings: median absolute difference 0.18 m, and 94% of buildings over 50 m2
agree within 1 m.

## Rebuilding the data

Needs [uv](https://docs.astral.sh/uv/) and a free Datafordeler API key in `.env`:

```
DATAFORDELER_API_KEY=...
```

```sh
npm run data:fetch   # OSM footprints and BBR records -> data/raw
npm run data:build   # lidar heights (downloads 166 elevation tiles on first run) and vector tiles
```

| Script | Does |
| --- | --- |
| `scripts/fetch_osm.py` | Downloads building footprints from the Overpass API |
| `scripts/fetch_bbr.py` | Downloads existing buildings in the area from BBR |
| `scripts/build_buildings.py` | Measures heights from the elevation model, joins BBR, writes `data/derived/buildings.parquet` |
| `scripts/build_tiles.py` | Writes vector tiles for zooms 11 to 14 to `public/tiles/buildings/`; the viewer overzooms from 14 |
