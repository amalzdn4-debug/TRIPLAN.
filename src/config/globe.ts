/**
 * The globe's Earth image. To use a satellite image instead (e.g. NASA's "Black Marble" night
 * lights, which is public domain), upload it to /public/globe/ and change `src`, `credit` and `creditUrl`.
 * Use a 2:1 equirectangular image (e.g. 4096 × 2048 px, JPEG, under ~1 MB).
 */
export const GLOBE_TEXTURE = {
  src: "/globe/earth-lights.jpg",
  credit: "City lights drawn by TriPlan from GeoNames data (CC BY 4.0)",
  creditUrl: "https://www.geonames.org/",
};
