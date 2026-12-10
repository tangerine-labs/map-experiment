// The camera's view as numbers: the zoom and the URL hash, and how far the
// camera needs to see. Pure maths.
//
// A zoom is the one web maps use, because the links written before this viewer
// drew its own map carry it: at zoom 0 the equator is 512 pixels long, each
// level doubles that, and a place at latitude `lat` is drawn larger by
// 1 / cos(lat).

/** Vertical field of view in degrees: the eye is 1.5 screen heights from the screen, as it was when the old links were written. */
export const FOV = 36.87;

const EQUATOR = 40075016.686; // metres around the earth
const TILE = 512; // pixels around the equator at zoom 0
const RAD = Math.PI / 180;

// Distance from the eye to the screen, in pixels.
const focalLength = (viewportHeight) => viewportHeight / 2 / Math.tan((FOV / 2) * RAD);

/** Ground metres per screen pixel at the centre of a view from `distance` metres. */
export function metresPerPixel(distance, viewportHeight) {
  return distance / focalLength(viewportHeight);
}

/**
 * Distance in metres from the camera to the point it looks at, for a zoom.
 * A zoom fixes metres per pixel, so the distance depends on the viewport's height.
 */
export function zoomToDistance(zoom, lat, viewportHeight) {
  return (focalLength(viewportHeight) * EQUATOR * Math.cos(lat * RAD)) / (TILE * 2 ** zoom);
}

export function distanceToZoom(distance, lat, viewportHeight) {
  return Math.log2((focalLength(viewportHeight) * EQUATOR * Math.cos(lat * RAD)) / (TILE * distance));
}

/** The distance that shows the same metres per pixel when the viewport's height changes. */
export function distanceForHeight(distance, oldHeight, newHeight) {
  return (distance * newHeight) / oldHeight;
}

/**
 * Where on the screen a point shows, as [x, y] in pixels from the top left.
 * `view` is { distance, pitch, bearing } as in the state, `viewport` is
 * { width, height } and `offset` is [east, north, up] in metres from the point
 * looked at, which shows at the centre. This is the framing old links
 * were written for: the same hash puts the same ground on the same pixels.
 */
export function screenPoint({ distance, pitch, bearing }, { width, height }, [east, north, up = 0]) {
  const b = bearing * RAD;
  const p = pitch * RAD;
  const along = east * Math.sin(b) + north * Math.cos(b); // away from the camera, on the ground
  const across = east * Math.cos(b) - north * Math.sin(b); // to the right
  const depth = distance + along * Math.sin(p) - up * Math.cos(p);
  const scale = focalLength(height) / depth;
  return [width / 2 + across * scale, height / 2 - (along * Math.cos(p) + up * Math.sin(p)) * scale];
}

/** A bearing in degrees brought into the range above -180 up to 180. */
export function wrapBearing(degrees) {
  const wrapped = ((((degrees + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 ? 180 : wrapped;
}

/**
 * Read a hash, "#zoom/lat/lon/bearing/pitch" with the last
 * two left out when zero. Returns { zoom, lat, lon, bearing, pitch } or null.
 */
export function parseHash(hash) {
  const parts = hash.replace(/^#/, '').split('/');
  if (parts.length < 3 || parts.length > 5 || parts.some((part) => part.trim() === '')) return null;
  const [zoom, lat, lon, bearing = 0, pitch = 0] = parts.map(Number);
  if (![zoom, lat, lon, bearing, pitch].every(Number.isFinite)) return null;
  return { zoom, lat, lon, bearing, pitch };
}

/** Write a hash the way old links are written, rounding included. */
export function formatHash({ zoom, lat, lon, bearing, pitch }) {
  const z = Math.round(zoom * 100) / 100;
  // Enough decimals to place the centre within half a pixel.
  const scale = 10 ** Math.max(0, Math.ceil((z * Math.LN2 + Math.log(TILE / 360 / 0.5)) / Math.LN10));
  const b = Math.round(bearing * 10) / 10;
  const p = Math.round(pitch);
  let hash = `#${z}/${Math.round(lat * scale) / scale}/${Math.round(lon * scale) / scale}`;
  if (b || p) hash += `/${b || 0}`;
  if (p) hash += `/${p}`;
  return hash;
}

/**
 * How far the camera has to see when it looks from `distance` metres: its clip
 * planes, and where the fog starts and where it turns solid. The fog is solid
 * before the far plane, so the ground fades out rather than being cut off.
 */
export function viewRange(distance) {
  const fogFar = distance * 6 + 4000;
  return { near: Math.max(1, distance / 100), far: fogFar * 1.05, fogNear: distance * 2 + 1000, fogFar };
}
