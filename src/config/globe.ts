/**
 * Earth imagery for the Explore globe.
 *
 * • NASA GIBS (Global Imagery Browse Services), loaded by the visitor's browser as tiles, with more
 *   detail as you zoom in: Blue Marble shaded relief & bathymetry (day surface) and Black Marble 2016
 *   (city lights). NASA imagery is free to use; NASA is credited on the globe.
 * • `fallback` is shown instantly while the NASA tiles load, and stays if they can't be reached.
 *
 * Set `nasa.enabled` to false to use only the local image.
 */
export const GLOBE_TEXTURE = {
  src: "/globe/earth-lights.jpg",
  credit: "City lights drawn by TriPlan from GeoNames data (CC BY 4.0)",
  creditUrl: "https://www.geonames.org/",
};

export const NASA_GIBS = {
  enabled: true,
  endpoint: "https://gibs.earthdata.nasa.gov/wmts/epsg4326/best/wmts.cgi",
  tileMatrixSet: "500m",
  maxLevel: 7, // 500m set: levels 0–7 (about 490 m per pixel at level 7)
  baseLevel: 2, // the whole Earth: 5 × 3 tiles per layer
  day: { layer: "BlueMarble_ShadedRelief_Bathymetry", format: "image/jpeg", time: null as string | null },
  night: { layer: "VIIRS_Black_Marble", format: "image/png", time: "2016-01-01" as string | null },
  credit: "Imagery: NASA GIBS — Blue Marble & Black Marble",
  creditUrl: "https://www.earthdata.nasa.gov/gibs",
};
