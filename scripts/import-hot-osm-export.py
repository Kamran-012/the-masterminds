#!/usr/bin/env python3
"""Convert the Humanitarian OpenStreetMap Team's Nepal OSM export into
Overpass-style JSON for scripts/build-biratnagar-places.js.

Use this when overpass-api.de cannot be reached. The HOT export holds the same
OpenStreetMap data (ODbL), refreshed about monthly, split into theme layers
(points of interest, roads, buildings, places...). It only carries the tags of
each theme, so it holds fewer features than a full Overpass download.

    pip install pyarrow fsspec aiohttp
    python3 scripts/import-hot-osm-export.py /tmp/hot-biratnagar.json
    node scripts/build-biratnagar-places.js --input /tmp/hot-biratnagar.json --source hot

Only row groups whose bounding box touches Biratnagar are downloaded.
Data (c) OpenStreetMap contributors, ODbL 1.0."""

import json
import struct
import sys

import fsspec
import pyarrow.parquet as pq

BASE = "https://production-raw-data-api.s3.amazonaws.com/ISO3/NPL/_layers/osm/"
SOUTH, WEST, NORTH, EAST = 26.38, 87.20, 26.56, 87.36
LAYERS = [
    "points_of_interest", "populated_places", "roads", "buildings", "education_facilities",
    "health_facilities", "cultural_places", "financial_services", "airports", "bridges",
    "open_spaces", "residential_areas", "waterways", "police_stations", "railways",
]
# Columns that are not OSM tags.
NOT_TAGS = {"id", "geom", "bbox", "source", "name_latin", "status"}
RENAME = {"name_en": "name:en", "name_ne": "name:ne", "addr_full": "addr:full", "addr_street": "addr:street",
          "addr_city": "addr:city", "addr_housenumber": "addr:housenumber", "building_levels": "building:levels"}


def group_touches_box(meta, names):
    """Use row-group statistics of bbox.xmin/xmax/ymin/ymax to skip far-away groups."""
    stats = {}
    for c in range(meta.num_columns):
        col = meta.column(c)
        path = col.path_in_schema
        if path.startswith("bbox.") and col.statistics is not None and col.statistics.has_min_max:
            stats[path.split(".", 1)[1]] = (col.statistics.min, col.statistics.max)
    if not {"xmin", "xmax", "ymin", "ymax"} <= stats.keys():
        return True
    return not (stats["xmin"][0] > EAST or stats["xmax"][1] < WEST or stats["ymin"][0] > NORTH or stats["ymax"][1] < SOUTH)


def wkb_box(blob):
    """Bounding box of a WKB Point/LineString/Polygon/Multi* (enough for a centre point)."""
    xs, ys = [], []

    def geom(off):
        order = "<" if blob[off] == 1 else ">"
        kind = struct.unpack_from(order + "I", blob, off + 1)[0] % 1000
        off += 5
        if kind == 1:
            x, y = struct.unpack_from(order + "dd", blob, off)
            xs.append(x); ys.append(y)
            return off + 16
        if kind == 2:
            n = struct.unpack_from(order + "I", blob, off)[0]; off += 4
            for _ in range(n):
                x, y = struct.unpack_from(order + "dd", blob, off); xs.append(x); ys.append(y); off += 16
            return off
        if kind == 3:
            rings = struct.unpack_from(order + "I", blob, off)[0]; off += 4
            for _ in range(rings):
                n = struct.unpack_from(order + "I", blob, off)[0]; off += 4
                for _ in range(n):
                    x, y = struct.unpack_from(order + "dd", blob, off); xs.append(x); ys.append(y); off += 16
            return off
        if kind in (4, 5, 6, 7):
            n = struct.unpack_from(order + "I", blob, off)[0]; off += 4
            for _ in range(n):
                off = geom(off)
            return off
        raise ValueError(f"unsupported WKB type {kind}")

    geom(0)
    return {"xmin": min(xs), "xmax": max(xs), "ymin": min(ys), "ymax": max(ys)} if xs else None


def centre(bbox):
    return (bbox["ymin"] + bbox["ymax"]) / 2, (bbox["xmin"] + bbox["xmax"]) / 2


def main(out_path):
    fs = fsspec.filesystem("https")
    elements = {}
    for layer in LAYERS:
        try:
            pf = pq.ParquetFile(fs.open(BASE + layer + ".parquet", "rb", block_size=4 * 2**20))
        except FileNotFoundError:
            print(f"{layer}: missing, skipped", file=sys.stderr)
            continue
        names = pf.schema_arrow.names
        has_bbox = "bbox" in names
        cols = [n for n in names if (n != "geom" or not has_bbox) and not n.startswith("adm")]
        kept = 0
        groups = [g for g in range(pf.metadata.num_row_groups) if not has_bbox or group_touches_box(pf.metadata.row_group(g), names)]
        for g in groups:
            for row in pf.read_row_group(g, columns=cols).to_pylist():
                box = row.get("bbox") if has_bbox else (wkb_box(row["geom"]) if row.get("geom") else None)
                if not box or not (row.get("name") or row.get("name_ne") or row.get("name_en")):
                    continue
                lat, lng = centre(box)
                if not (SOUTH <= lat <= NORTH and WEST <= lng <= EAST):
                    continue
                osm_type, _, osm_id = str(row["id"]).partition("/")
                if osm_type not in ("node", "way", "relation") or not osm_id.isdigit():
                    continue
                key = f"{osm_type}/{osm_id}"
                tags = {}
                for name, value in row.items():
                    if name in NOT_TAGS or name.startswith("adm") or value in (None, ""):
                        continue
                    tags[RENAME.get(name, name)] = str(value)
                el = elements.get(key)
                if el is None:
                    el = {"type": osm_type, "id": int(osm_id), "tags": {}}
                    if osm_type == "node":
                        el["lat"], el["lon"] = round(lat, 6), round(lng, 6)
                    else:
                        el["center"] = {"lat": round(lat, 6), "lon": round(lng, 6)}
                    elements[key] = el
                el["tags"].update(tags)
                kept += 1
        print(f"{layer}: {kept} named features from {len(groups)}/{pf.metadata.num_row_groups} row groups", file=sys.stderr)
    data = {
        "generator": "HOT OSM export (production-raw-data-api, ISO3/NPL) via scripts/import-hot-osm-export.py",
        "osm3s": {"copyright": "The data included in this document is from www.openstreetmap.org. The data is made available under ODbL."},
        "elements": list(elements.values()),
    }
    with open(out_path, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False)
    print(f"wrote {len(elements)} features to {out_path}", file=sys.stderr)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "hot-biratnagar.json")
