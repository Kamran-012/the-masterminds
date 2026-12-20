/* GoRide: make OpenMapTiles styles safe for features without a number property.
 *
 * Styles such as OpenFreeMap's Positron filter with expressions like [">=", ["get", "rank"], 3]. When a tile
 * feature has no "rank" (or "admin_level", "ref_length"), MapLibre's map worker logs
 * "Expected value to be of type number, but found null instead." once per layer. Wrapping the property in
 * coalesce with a value that makes the comparison false keeps the same result (the feature is left out, as the
 * old filter syntax did) without the warning. Used by public/map-style.json (already patched, see
 * scripts/fix-map-style.js) and, through transformStyle, by pages that load a hosted style. */
(function (root) {
  "use strict";
  var LOW = ["<", "<="], HIGH = [">", ">="];

  function fixExpr(x) {
    if (!Array.isArray(x)) return x;
    if (x.length === 3 && (LOW.indexOf(x[0]) >= 0 || HIGH.indexOf(x[0]) >= 0) &&
        Array.isArray(x[1]) && x[1][0] === "get" && x[1].length === 2 && typeof x[2] === "number") {
      var never = LOW.indexOf(x[0]) >= 0 ? 1e9 : -1e9;
      return [x[0], ["coalesce", x[1], never], x[2]];
    }
    return x.map(fixExpr);
  }

  function fixStyle(style) {
    if (!style || !Array.isArray(style.layers)) return style;
    style.layers.forEach(function (layer) {
      if (layer.filter) layer.filter = fixExpr(layer.filter);
    });
    return style;
  }

  /* The hosted styles name icons (office, gate, swimming_pool, ...) that their sprite doesn't have, and
   * MapLibre warns once for each. Give such an icon an empty 1x1 image: the label still shows, the warning
   * goes away. Call once on every map right after it is created. */
  function quietMissingImages(map) {
    if (!map || typeof map.on !== "function") return map;
    map.on("styleimagemissing", function (event) {
      try {
        if (!event || !event.id || map.hasImage(event.id)) return;
        map.addImage(event.id, { width: 1, height: 1, data: new Uint8Array(4) });
      } catch (error) { /* the style changed while loading; the next event retries */ }
    });
    return map;
  }

  root.goRideFixStyle = fixStyle;
  root.goRideQuietMissingImages = quietMissingImages;
  /** For map.setStyle(url, { transformStyle: goRideTransformStyle }). */
  root.goRideTransformStyle = function (previous, next) { return fixStyle(next); };
  if (typeof module === "object" && module.exports) module.exports = { fixStyle: fixStyle, fixExpr: fixExpr, quietMissingImages: quietMissingImages };
})(typeof window !== "undefined" ? window : globalThis);
