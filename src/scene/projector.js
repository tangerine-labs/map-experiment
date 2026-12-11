// The camera as plain numbers, for the parts of the viewer that place things on
// the screen without three: the names on the map, and finding what was clicked.
import { Matrix4, Vector3 } from 'three/webgpu';

/** `camera` is the one the scene is drawn from; the viewport is read from `state`. */
export function createProjector({ camera, state }) {
  const matrix = new Matrix4();
  const point = new Vector3();
  const forward = new Vector3();

  /** The view as { matrix, width, height } (see geo/screen.js), as the next frame will draw it. */
  function view() {
    camera.updateMatrixWorld();
    matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const { width, height } = state.get().viewport;
    return { matrix: matrix.elements, width, height };
  }

  /** The line of sight through a pixel: { origin, direction, far }, in the scene's frame. */
  function ray(sx, sy) {
    const { width, height } = state.get().viewport;
    camera.updateMatrixWorld();
    point.set((sx / width) * 2 - 1, 1 - (sy / height) * 2, 0.5).unproject(camera).sub(camera.position).normalize();
    return { origin: camera.position.toArray(), direction: point.toArray(), far: camera.far };
  }

  /**
   * The place in the scene that a pixel shows, [x, y, z], given how many metres
   * in front of the camera it is (see picking.js).
   */
  function place(sx, sy, depth) {
    const { origin, direction } = ray(sx, sy);
    const along = depth / camera.getWorldDirection(forward).dot(point);
    return origin.map((value, i) => value + direction[i] * along);
  }

  return { view, ray, place, eye: () => camera.position.toArray() };
}
