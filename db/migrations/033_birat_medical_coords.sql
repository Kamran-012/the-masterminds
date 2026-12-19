-- Correct the pickup point for Birat Medical College.
--
-- Migration 020 seeded the aliases 'birat medical' and 'college gate' at
-- 26.4378, 87.2881, which is in south Biratnagar about 9.6 km from the
-- hospital. OpenStreetMap maps it as "Birat Medical and Teaching Hospital"
-- (amenity=hospital, multipolygon relation 10950235, outer way 519453401) on
-- Koshi Rajmarg in Tankisinuwari, north of Biratnagar. The outline spans
-- 26.52289-26.52386 N, 87.27825-87.27959 E; 26.52338, 87.27892 lies inside it
-- and matches geo/biratnagar-places.json on the place-AI branch.
--
-- Idempotent: rows already at the mapped coordinate are left alone, and the
-- update touches only these two seeded aliases.
update place_aliases
   set lat = 26.52338,
       lng = 87.27892
 where alias in ('birat medical', 'college gate')
   and place_name = 'Birat Medical College'
   and (lat, lng) is distinct from (26.52338::double precision, 87.27892::double precision);
