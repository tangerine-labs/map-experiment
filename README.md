# Copenhagen 3D

A web viewer of Copenhagen where every building is extruded to a height measured by lidar
(Danmarks Højdemodel), on a vector basemap.

```sh
npm install
npm run dev      # http://localhost:5173
```

## Data

| Part | Source | Licence |
| --- | --- | --- |
| Building heights | [Copenhagen Building LiDAR Metrics](https://github.com/greyscalar/copenhagen-building-lidar-metrics) (Surla 2026), computed from the DHM/Punktsky point cloud | CC BY-NC 4.0 (non-commercial) |
| Building footprints | INSPIRE Buildings, Klimadatastyrelsen, as shipped in the same dataset | CC BY 4.0 |
| Basemap | [OpenFreeMap](https://openfreemap.org) vector tiles of OpenStreetMap data | ODbL |

The height used for each building is the dataset's `decision_height`, a roof-level percentile of the
lidar points inside the footprint. Coverage is Copenhagen Municipality; Frederiksberg and the
neighbouring municipalities are not in the dataset and show as flat footprints from the basemap.

## Rebuilding the building tiles

```sh
npm run tiles    # needs uv; downloads the dataset to data/raw on first run
```

`scripts/build_tiles.py` joins heights to footprints and writes vector tiles for zooms 11 to 14 to
`public/tiles/buildings/`. The viewer overzooms from 14.
