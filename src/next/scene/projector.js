// The camera as plain numbers, for the parts of the viewer that place things on
// the screen without three: labels, the popup, and finding what was clicked.
import { Matrix4, Vector3 } from 'three';

/** `camera` is the one the scene is drawn from; the viewport is read from `state`. */
export function createProjector({ camera, state }) {
  const matrix = new Matrix4();
  const point = new Vector3();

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

  return { view, ray };
}
