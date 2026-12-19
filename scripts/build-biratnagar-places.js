#!/usr/bin/env node
"use strict";
/* Builds geo/biratnagar-places.json: every named OpenStreetMap feature in and
 * around Biratnagar (temples, chowks, schools, hospitals, shops, roads, tols,
 * wards...) with coordinates, Devanagari and romanized names.
 *
 *   node scripts/build-biratnagar-places.js                 # download from overpass-api.de
 *   node scripts/build-biratnagar-places.js --input raw.json [--boundaries b.json]
 *   node scripts/build-biratnagar-places.js --input hot.json --source hot --osm-date 2026-12-03
 *     (hot.json from scripts/import-hot-osm-export.py, when overpass-api.de is unreachable)
 *
 * Run it at build time only. The resolver (lib/place-ai.js) reads the JSON
 * file and never calls Overpass while answering a request.
 *
 * Data © OpenStreetMap contributors, available under the Open Database License
 * (ODbL) 1.0. https://www.openstreetmap.org/copyright */

const fs = require("node:fs");
const path = require("node:path");
const { toLatin, toDevanagari, hasDevanagari, devanagariDigitsToAscii } = require("../lib/devanagari");

const OVERPASS_URL = process.env.OVERPASS_URL || "https://overpass-api.de/api/interpreter";
// south, west, north, east: Biratnagar Metropolitan City plus Rani/Jogbani border, Duhabi edge and Biratnagar airport.
const BBOX = [26.38, 87.2, 26.56, 87.36];
const OUTPUT = path.join(__dirname, "..", "geo", "biratnagar-places.json");
const ATTRIBUTION = "© OpenStreetMap contributors. Data available under the Open Database License (ODbL) 1.0: https://www.openstreetmap.org/copyright";

const bboxText = BBOX.join(",");
const PLACES_QUERY = `[out:json][timeout:300];
(
  nwr["name"](${bboxText});
  nwr["name:ne"](${bboxText});
  nwr["name:en"](${bboxText});
);
out tags center qt;`;
const BOUNDARY_QUERY = `[out:json][timeout:300];
rel["boundary"="administrative"]["admin_level"~"^(6|7|8|9|10)$"](${bboxText});
out tags geom qt;`;

const NAME_KEYS = ["name", "name:en", "name:ne", "name:hi", "name:mai", "alt_name", "alt_name:ne", "alt_name:en",
  "old_name", "old_name:ne", "short_name", "official_name", "official_name:ne", "loc_name", "loc_name:ne", "int_name"];

const ROAD_HIGHWAYS = new Set(["motorway", "trunk", "primary", "secondary", "tertiary", "unclassified", "residential",
  "service", "living_street", "pedestrian", "track", "road", "footway", "path", "cycleway", "steps",
  "trunk_link", "primary_link", "secondary_link", "tertiary_link"]);
const SKIP_TYPES = new Set(["route", "route_master", "network", "public_transport", "site", "boundary", "restriction", "associatedStreet", "street", "waterway"]);

const CHOWK_RE = /\b(chowk|chok|chauk|chouk|square)\b|चोक|चौक/i;
const CHOWK_END_RE = /(chowk|chok|chauk|chouk|चोक|चौक)$/i;

/* --------------------------------- tags --------------------------------- */

function categoryOf(tags, type) {
  const name = `${tags.name || ""} ${tags["name:en"] || ""} ${tags["name:ne"] || ""}`;
  const amenity = tags.amenity;
  if (tags.aeroway === "aerodrome" || amenity === "airport") return "airport";
  // "X Chowk" names the junction; "Gurans, Puspalal Chowk Branch" or "Devkota Chok Water Tank" do not.
  const business = ["bank", "atm", "fuel", "pharmacy", "restaurant", "cafe", "fast_food", "school", "college", "hospital", "clinic"].includes(amenity) ||
    tags.shop || tags.office || tags.craft || tags.man_made || tags.healthcare;
  const endsInChowk = [tags.name, tags["name:en"], tags["name:ne"]].some(n => n && CHOWK_END_RE.test(n.trim()));
  if (endsInChowk && !business && type !== "way" || CHOWK_RE.test(name) && (tags.junction || tags.highway === "traffic_signals")) return "chowk";
  if (amenity === "place_of_worship" || tags.building === "temple" || tags.building === "mosque" || tags.building === "church") {
    const religion = tags.religion || "";
    if (religion === "muslim" || tags.building === "mosque") return "mosque";
    if (religion === "christian" || tags.building === "church") return "church";
    if (religion === "buddhist") return "gumba";
    if (religion === "hindu" || religion === "jain" || tags.building === "temple") return "temple";
    return "worship";
  }
  if (amenity === "hospital" || tags.healthcare === "hospital" || tags.building === "hospital") return "hospital";
  if (["clinic", "doctors", "dentist", "nursing_home"].includes(amenity) || tags.healthcare) return "clinic";
  if (amenity === "pharmacy" || tags.shop === "chemist") return "pharmacy";
  if (["school", "kindergarten"].includes(amenity) || tags.building === "school") return "school";
  if (["college", "university"].includes(amenity) || tags.building === "college" || tags.building === "university") return "college";
  if (["bank", "atm", "bureau_de_change"].includes(amenity)) return "bank";
  if (amenity === "bus_station") return "bus_park";
  if (tags.highway === "bus_stop" || tags.public_transport === "platform" || tags.public_transport === "stop_position") return "bus_stop";
  if (amenity === "fuel") return "fuel";
  if (amenity === "police") return "police";
  if (["townhall", "courthouse", "post_office", "fire_station"].includes(amenity) || tags.office === "government" || tags.government) return "office";
  if (["restaurant", "cafe", "fast_food", "bar", "pub", "food_court"].includes(amenity)) return "food";
  if (amenity === "marketplace" || ["supermarket", "mall", "department_store"].includes(tags.shop)) return "market";
  if (amenity === "cinema" || amenity === "theatre") return "cinema";
  if (["hotel", "guest_house", "motel", "hostel"].includes(tags.tourism)) return "hotel";
  if (tags.leisure === "stadium" || tags.leisure === "sports_centre" || tags.building === "stadium") return "stadium";
  if (tags.leisure === "park" || tags.leisure === "garden" || tags.leisure === "playground") return "park";
  if (tags.place === "city" || tags.place === "town") return "city";
  if (["village", "suburb", "neighbourhood", "quarter", "hamlet", "locality", "isolated_dwelling", "borough", "city_block", "plot"].includes(tags.place)) return "tole";
  if (tags.railway === "station" || tags.railway === "halt") return "station";
  if (tags.bridge && tags.bridge !== "no" && type === "way") return "bridge";
  if (tags.highway && ROAD_HIGHWAYS.has(tags.highway)) return "road";
  if (tags.junction || tags.highway === "traffic_signals" || tags.highway === "crossing") return "chowk";
  if (tags.waterway || tags.natural === "water" && tags.water === "river") return "river";
  if (tags.natural === "water" || tags.water || tags.landuse === "reservoir" || tags.landuse === "basin") return "pond";
  if (tags.tourism || tags.historic || tags.man_made || tags.memorial) return "landmark";
  if (amenity) return "amenity";
  if (tags.shop || tags.craft) return "shop";
  if (tags.office) return "office";
  if (tags.leisure || tags.club || tags.sport) return "leisure";
  if (tags.landuse || tags.industrial) return "area";
  if (tags.building) return "building";
  return "other";
}

function primaryTag(tags) {
  for (const key of ["amenity", "shop", "place", "highway", "leisure", "tourism", "healthcare", "office", "aeroway", "railway",
    "historic", "man_made", "craft", "landuse", "natural", "waterway", "building"]) {
    if (tags[key]) return `${key}=${tags[key]}`;
  }
  return "";
}

const round5 = value => Math.round(Number(value) * 1e5) / 1e5;

function splitNames(value) {
  return String(value || "").split(";").map(part => part.trim()).filter(Boolean);
}

function titleCase(text) {
  return text.replace(/\b([a-z])/g, (_, ch) => ch.toUpperCase());
}

/* Display name in Latin script, a Devanagari name, and the other names. */
function namesOf(tags) {
  const all = [];
  for (const key of NAME_KEYS) for (const value of splitNames(tags[key])) if (!all.includes(value)) all.push(value);
  if (!all.length) return null;
  const latinFirst = [tags["name:en"], tags.name, tags.int_name, ...all].find(value => value && !hasDevanagari(value));
  const devaFirst = [tags["name:ne"], tags.name, tags["name:mai"], tags["name:hi"], ...all].find(value => value && hasDevanagari(value));
  const name = latinFirst || titleCase(toLatin(devaFirst));
  const record = { name };
  if (devaFirst) record.ne = devaFirst;
  else record.neAuto = toDevanagari(name);
  if (!latinFirst) record.roman = name;
  const alt = all.filter(value => value !== name && value !== devaFirst);
  if (alt.length) record.alt = alt;
  return record;
}

function pointOf(element) {
  if (Number.isFinite(element.lat) && Number.isFinite(element.lon)) return { lat: element.lat, lng: element.lon };
  if (element.center) return { lat: element.center.lat, lng: element.center.lon };
  if (element.bounds) return { lat: (element.bounds.minlat + element.bounds.maxlat) / 2, lng: (element.bounds.minlon + element.bounds.maxlon) / 2 };
  return null;
}

function metres(a, b) {
  const toRad = deg => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

const nameKey = name => toLatin(name).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/* ------------------------------- boundaries ------------------------------- */

/* Even-odd ray casting over all member way segments; works without assembling rings. */
function edgesOf(relation) {
  const edges = [];
  for (const member of relation.members || []) {
    if (member.type !== "way" || !Array.isArray(member.geometry)) continue;
    for (let i = 1; i < member.geometry.length; i++) {
      const a = member.geometry[i - 1];
      const b = member.geometry[i];
      if (a && b) edges.push([a.lat, a.lon, b.lat, b.lon]);
    }
  }
  return edges;
}

function insideEdges(point, shape) {
  if (point.lat < shape.box[0] || point.lat > shape.box[2] || point.lng < shape.box[1] || point.lng > shape.box[3]) return false;
  let inside = false;
  for (const [lat1, lng1, lat2, lng2] of shape.edges) {
    if ((lat1 > point.lat) !== (lat2 > point.lat)) {
      const lngAt = lng1 + ((point.lat - lat1) / (lat2 - lat1)) * (lng2 - lng1);
      if (point.lng < lngAt) inside = !inside;
    }
  }
  return inside;
}

function wardNumberOf(tags) {
  for (const value of [tags.ref, tags["ward"], tags["name:en"], tags.name, tags["name:ne"], tags.official_name]) {
    if (!value) continue;
    const text = devanagariDigitsToAscii(value);
    const match = text.match(/(?:ward|वडा|wada)\D{0,8}(\d{1,2})/i) || text.match(/-\s*0*(\d{1,2})\s*$/) || text.match(/^\s*0*(\d{1,2})\s*$/);
    if (match) return Number(match[1]);
  }
  return null;
}

function buildShapes(boundaryJson) {
  const shapes = [];
  for (const element of boundaryJson?.elements || []) {
    if (element.type !== "relation" || !element.tags) continue;
    const edges = edgesOf(element);
    if (edges.length < 3) continue;
    let box = [90, 180, -90, -180];
    let sumLat = 0;
    let sumLng = 0;
    for (const [lat1, lng1] of edges) {
      box = [Math.min(box[0], lat1), Math.min(box[1], lng1), Math.max(box[2], lat1), Math.max(box[3], lng1)];
      sumLat += lat1;
      sumLng += lng1;
    }
    for (const [, , lat2, lng2] of edges) {
      box = [Math.min(box[0], lat2), Math.min(box[1], lng2), Math.max(box[2], lat2), Math.max(box[3], lng2)];
    }
    const level = Number(element.tags.admin_level);
    shapes.push({
      id: `r${element.id}`, level, tags: element.tags, edges, box,
      name: element.tags["name:en"] || (hasDevanagari(element.tags.name) ? titleCase(toLatin(element.tags.name)) : element.tags.name) || "",
      ne: element.tags["name:ne"] || (hasDevanagari(element.tags.name) ? element.tags.name : undefined),
      centroid: { lat: sumLat / edges.length, lng: sumLng / edges.length }
    });
  }
  const isCity = shape => /biratnagar/i.test(`${shape.tags.name} ${shape.tags["name:en"] || ""}`) || /विराटनगर/.test(`${shape.tags.name} ${shape.tags["name:ne"] || ""}`);
  const city = shapes.filter(shape => isCity(shape) && shape.level >= 6 && shape.level <= 8)
    .sort((a, b) => b.level - a.level)[0] || null;
  const municipalities = shapes.filter(shape => shape.level >= 6 && shape.level <= 8).sort((a, b) => b.level - a.level);
  const wards = city
    ? shapes.filter(shape => shape.level > city.level && insideEdges(shape.centroid, city))
      .map(shape => ({ ...shape, ward: wardNumberOf(shape.tags) }))
      .filter(shape => shape.ward && shape.ward <= 40)
    : [];
  return { city, municipalities, wards };
}

/* ------------------------------- transform ------------------------------- */

/** Pure transform from raw Overpass JSON to the knowledge-base file content. */
function transform(placesJson, boundaryJson = null, options = {}) {
  const { city, municipalities, wards } = buildShapes(boundaryJson);
  const raw = [];
  for (const element of placesJson?.elements || []) {
    const tags = element.tags || {};
    if (SKIP_TYPES.has(tags.type) || tags.boundary === "administrative" || tags.power || tags.route) continue;
    const names = namesOf(tags);
    const point = pointOf(element);
    if (!names || !point) continue;
    if (point.lat < BBOX[0] || point.lat > BBOX[2] || point.lng < BBOX[1] || point.lng > BBOX[3]) continue;
    raw.push({
      id: `${element.type[0]}${element.id}`,
      ...names,
      cat: categoryOf(tags, element.type),
      tag: primaryTag(tags),
      lat: point.lat,
      lng: point.lng,
      tagCount: Object.keys(tags).length
    });
  }

  // Roads: one entry per named road, with a few points along it.
  const roads = new Map();
  const others = [];
  for (const place of raw) {
    if (place.cat !== "road" && place.cat !== "bridge" && place.cat !== "river") { others.push(place); continue; }
    const key = `${place.cat}:${nameKey(place.name)}`;
    if (!roads.has(key)) roads.set(key, []);
    roads.get(key).push(place);
  }
  const merged = [];
  for (const segments of roads.values()) {
    // Single-linkage clusters: two segments of the same name more than 1.5 km apart are different roads.
    const clusters = [];
    for (const segment of segments) {
      const near = clusters.filter(cluster => cluster.some(other => metres(other, segment) < 1500));
      const joined = near.flat().concat(segment);
      for (const cluster of near) clusters.splice(clusters.indexOf(cluster), 1);
      clusters.push(joined);
    }
    for (const cluster of clusters) {
      const centre = { lat: cluster.reduce((s, p) => s + p.lat, 0) / cluster.length, lng: cluster.reduce((s, p) => s + p.lng, 0) / cluster.length };
      const sorted = cluster.slice().sort((a, b) => metres(a, centre) - metres(b, centre));
      const head = { ...sorted[0] };
      const alt = new Set(cluster.flatMap(p => p.alt || []));
      if (alt.size) head.alt = Array.from(alt);
      head.ne = head.ne || cluster.find(p => p.ne)?.ne;
      if (head.ne) delete head.neAuto;
      if (cluster.length > 1) {
        const byLat = cluster.slice().sort((a, b) => a.lat - b.lat || a.lng - b.lng);
        const step = Math.max(1, Math.ceil(byLat.length / 8));
        head.pts = byLat.filter((_, i) => i % step === 0).map(p => [round5(p.lat), round5(p.lng)]);
      }
      merged.push(head);
    }
  }

  // Same name within 150 m (a node and a building outline of one place): keep the richer one.
  const kept = [];
  const byName = new Map();
  for (const place of others.sort((a, b) => b.tagCount - a.tagCount)) {
    const key = nameKey(place.name);
    const twins = byName.get(key) || [];
    const twin = twins.find(other => metres(other, place) < 150);
    if (twin) {
      const alt = new Set([...(twin.alt || []), ...(place.alt || [])]);
      if (alt.size) twin.alt = Array.from(alt);
      if (!twin.ne && place.ne) { twin.ne = place.ne; delete twin.neAuto; }
      if (twin.cat === "building" || twin.cat === "other") { twin.cat = place.cat; twin.tag = place.tag; }
      continue;
    }
    twins.push(place);
    byName.set(key, twins);
    kept.push(place);
  }

  const places = kept.concat(merged).map(place => {
    const out = { id: place.id, name: place.name };
    if (place.ne) out.ne = place.ne;
    if (place.neAuto) out.neAuto = place.neAuto;
    if (place.roman) out.roman = place.roman;
    if (place.alt) out.alt = place.alt.filter(value => value !== place.name && value !== place.ne);
    if (out.alt && !out.alt.length) delete out.alt;
    out.cat = place.cat;
    if (place.tag) out.tag = place.tag;
    out.lat = round5(place.lat);
    out.lng = round5(place.lng);
    if (place.pts) out.pts = place.pts;
    const ward = wards.find(shape => insideEdges(place, shape));
    if (ward) out.ward = ward.ward;
    const municipality = municipalities.find(shape => insideEdges(place, shape));
    if (municipality) out.area = municipality.name;
    else if (!city) out.area = "Biratnagar";
    return out;
  }).sort((a, b) => a.id.localeCompare(b.id, "en", { numeric: true }));

  const counts = {};
  for (const place of places) counts[place.cat] = (counts[place.cat] || 0) + 1;
  return {
    attribution: ATTRIBUTION,
    source: options.source || "OpenStreetMap via the Overpass API (overpass-api.de)",
    generatedAt: options.generatedAt || new Date().toISOString(),
    osmTimestamp: placesJson?.osm3s?.timestamp_osm_base || options.osmTimestamp || null,
    bbox: BBOX,
    city: city ? { id: city.id, name: city.name, ne: city.ne || null, adminLevel: city.level } : null,
    wards: wards.map(ward => ({ ward: ward.ward, id: ward.id, name: ward.name, lat: round5(ward.centroid.lat), lng: round5(ward.centroid.lng) }))
      .sort((a, b) => a.ward - b.ward),
    counts,
    places
  };
}

/** One place per line, so a rebuild shows up as a readable diff. */
function serialize(data) {
  const { places, wards, ...head } = data;
  const lines = Object.entries(head).map(([key, value]) => `  ${JSON.stringify(key)}: ${JSON.stringify(value)}`);
  lines.push(`  "wards": [\n${wards.map(ward => "    " + JSON.stringify(ward)).join(",\n")}\n  ]`);
  lines.push(`  "places": [\n${places.map(place => "    " + JSON.stringify(place)).join(",\n")}\n  ]`);
  return `{\n${lines.join(",\n")}\n}\n`;
}

/* --------------------------------- main --------------------------------- */

async function overpass(query) {
  const response = await fetch(OVERPASS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "goride-place-builder/1.0" },
    body: "data=" + encodeURIComponent(query)
  });
  if (!response.ok) throw new Error(`Overpass answered ${response.status}: ${(await response.text()).slice(0, 300)}`);
  return response.json();
}

async function main(argv) {
  const arg = name => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : null; };
  const input = arg("--input");
  const boundaries = arg("--boundaries");
  const output = arg("--output") || OUTPUT;
  if (argv.includes("--print-queries")) {
    console.log(PLACES_QUERY + "\n\n" + BOUNDARY_QUERY);
    return;
  }
  const placesJson = input ? JSON.parse(fs.readFileSync(input, "utf8")) : await overpass(PLACES_QUERY);
  const boundaryJson = boundaries ? JSON.parse(fs.readFileSync(boundaries, "utf8")) : input ? null : await overpass(BOUNDARY_QUERY);
  const source = arg("--source") === "hot"
    ? "OpenStreetMap via the Humanitarian OpenStreetMap Team Nepal export (production-raw-data-api, ISO3/NPL); rebuild from Overpass for every named feature"
    : undefined;
  const data = transform(placesJson, boundaryJson, { source, osmTimestamp: arg("--osm-date") });
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, serialize(data));
  console.log(`Wrote ${data.places.length} places and ${data.wards.length} wards to ${path.relative(process.cwd(), output)}`);
  console.log(Object.entries(data.counts).sort((a, b) => b[1] - a[1]).map(([cat, n]) => `${cat}: ${n}`).join(", "));
}

if (require.main === module) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exit(1);
  });
}

module.exports = { transform, serialize, categoryOf, namesOf, wardNumberOf, buildShapes, PLACES_QUERY, BOUNDARY_QUERY, BBOX, ATTRIBUTION };
