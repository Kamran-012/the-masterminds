#!/usr/bin/env node
/*
 * Builds public/map-style.json, the rider map's single MapLibre style.
 *
 *   node scripts/build-map-style.js
 *
 * It starts from OpenFreeMap's "Liberty" road style (the same OpenStreetMap
 * vector tiles the app already uses) and adds the satellite and terrain looks.
 * Place and road names come from ONE set of label layers that is shown on all
 * three map types, so a place reads the same on Map, Satellite and Terrain:
 *
 *   metadata["goride:group"]
 *     labels     always visible; satellite swaps to white text (goride:paint)
 *     streets    road-map base: land, water, roads, buildings (Map + Terrain)
 *     satellite  Esri imagery plus faint OSM road lines (Satellite)
 *     terrain    Esri hillshade under the road map, no baked-in labels (Terrain)
 *
 * Labels are English-first instead of Liberty's two-script labels.
 */
const fs = require("fs");
const path = require("path");
const { fixStyle } = require("../public/map-style-fix.js");

const LIBERTY_URL = "https://tiles.openfreemap.org/styles/liberty";
const OUT = path.join(__dirname, "..", "public", "map-style.json");

// Prefer the Latin name; otherwise strip the trailing non-Latin part from "name".
const labelText = ["coalesce", ["get", "name:latin"],
  ["case", ["has", "name:nonlatin"],
    ["let", "latin", ["slice", ["get", "name"], 0, ["-", ["length", ["get", "name"]], ["+", ["length", ["get", "name:nonlatin"]], 1]]],
      ["case", [">", ["length", ["var", "latin"]], 0], ["var", "latin"], ["get", "name"]]],
    ["get", "name"]]];

const SATELLITE_LABEL_PAINT = { "text-color": "#ffffff", "text-halo-color": "rgba(0,0,0,0.85)", "text-halo-width": 1.6, "text-halo-blur": 0.2 };

const withGroup = (layer, group, visible, extraMeta = {}) => ({
  ...layer,
  metadata: { ...(layer.metadata || {}), "goride:group": group, ...extraMeta },
  layout: { ...(layer.layout || {}), visibility: visible ? "visible" : "none" }
});

const esriRaster = (service, attribution, maxzoom = 19) => ({
  type: "raster",
  tiles: [`https://server.arcgisonline.com/ArcGIS/rest/services/${service}/MapServer/tile/{z}/{y}/{x}`],
  tileSize: 256,
  maxzoom,
  attribution
});

async function main() {
  const response = await fetch(LIBERTY_URL);
  if (!response.ok) throw new Error(`Could not fetch ${LIBERTY_URL}: ${response.status}`);
  const liberty = await response.json();

  // Labels start at the first name layer; earlier symbol layers (one-way arrows) belong to the roads.
  const firstLabel = liberty.layers.findIndex(layer => layer.type === "symbol" && layer["source-layer"] !== "transportation");
  const firstWater = liberty.layers.findIndex(layer => layer["source-layer"] === "waterway" || layer["source-layer"] === "water");
  if (firstLabel < 0 || firstWater < 0) throw new Error("Unexpected Liberty layer order");

  const base = liberty.layers.slice(0, firstLabel).map(layer => withGroup(layer, "streets", true));
  const labels = liberty.layers.slice(firstLabel).map(layer => {
    const textField = layer.layout && layer.layout["text-field"];
    const isName = textField && JSON.stringify(textField).includes("name:latin");
    if (!isName) return withGroup(layer, "labels", true);
    const streetsPaint = Object.fromEntries(Object.keys(SATELLITE_LABEL_PAINT).map(key => [key, layer.paint?.[key] ?? null]));
    return withGroup({ ...layer, layout: { ...layer.layout, "text-field": labelText } }, "labels", true,
      { "goride:paint": { streets: streetsPaint, satellite: SATELLITE_LABEL_PAINT } });
  });

  const hillshade = withGroup({
    id: "terrain-hillshade", type: "raster", source: "hillshade",
    paint: { "raster-opacity": 0.42, "raster-fade-duration": 0, "raster-contrast": 0.15 }
  }, "terrain", false);

  const satellite = [
    { id: "satellite-imagery", type: "raster", source: "imagery", paint: { "raster-fade-duration": 0, "raster-saturation": -0.05, "raster-contrast": 0.04 } },
    {
      id: "satellite-roads-minor", type: "line", source: "openmaptiles", "source-layer": "transportation", minzoom: 13,
      filter: ["match", ["get", "class"], ["tertiary", "minor", "service", "street"], true, false],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": "rgba(255,255,255,0.42)", "line-width": ["interpolate", ["linear"], ["zoom"], 13, 0.6, 18, 3] }
    },
    {
      id: "satellite-roads-major", type: "line", source: "openmaptiles", "source-layer": "transportation", minzoom: 10,
      filter: ["match", ["get", "class"], ["motorway", "trunk", "primary", "secondary"], true, false],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": "rgba(255,214,102,0.78)", "line-width": ["interpolate", ["linear"], ["zoom"], 10, 1, 18, 5] }
    }
  ].map(layer => withGroup(layer, "satellite", false));

  // Hillshade sits over land but under water and roads; imagery sits over the whole base, under the labels.
  const baseWithTerrain = [...base.slice(0, firstWater), hillshade, ...base.slice(firstWater)];

  const style = {
    version: 8,
    name: "GoRide",
    metadata: {
      "goride:generated-by": "scripts/build-map-style.js",
      "goride:base": `${LIBERTY_URL} (OpenFreeMap Liberty, OpenMapTiles schema)`,
      "goride:default-type": "streets"
    },
    glyphs: liberty.glyphs,
    sprite: liberty.sprite,
    sources: {
      ...liberty.sources,
      imagery: esriRaster("World_Imagery", "Imagery © Esri, Maxar, Earthstar Geographics"),
      hillshade: esriRaster("Elevation/World_Hillshade", "Hillshade © Esri", 16)
    },
    layers: [...baseWithTerrain, ...satellite, ...labels]
  };

  // Numeric filters on a missing property (rank, admin_level, ref_length) warn in the map worker; see public/map-style-fix.js.
  fs.writeFileSync(OUT, JSON.stringify(fixStyle(style)) + "\n");
  const count = group => style.layers.filter(layer => layer.metadata["goride:group"] === group).length;
  console.log(`Wrote ${path.relative(process.cwd(), OUT)}: ${style.layers.length} layers (${count("streets")} road base, ${count("labels")} shared labels, ${count("satellite")} satellite, ${count("terrain")} terrain).`);
}

main().catch(error => {
  console.error(error.message);
  process.exit(1);
});
