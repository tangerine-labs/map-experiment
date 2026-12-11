// Two fingers turning about each other on a touch screen, as numbers. Pure maths.

const DEG = 180 / Math.PI;

/**
 * The direction from one finger to the other, in degrees clockwise on the
 * screen from pointing right. Each finger is [x, y] in pixels, y downwards.
 */
export function fingerAngle([ax, ay], [bx, by]) {
  return Math.atan2(by - ay, bx - ax) * DEG;
}

// The difference between two directions, the short way round: -180 to 180.
const turned = (from, to) => ((((to - from + 180) % 360) + 360) % 360) - 180;

/**
 * Follows a twist of two fingers. Fingers that pinch or move together always
 * turn a little too, so nothing counts until they have turned `threshold`
 * degrees from where they started; from then on every bit does. Returns
 *
 *   start(angle)  the fingers are down, in this direction (fingerAngle)
 *   move(angle)   they are now in this one: returns how many degrees to turn
 *                 by, clockwise as the fingers turn, since the last call
 *   end()         a finger was lifted
 */
export function createTwist(threshold = 10) {
  let last = null; // the direction at the last call, or null with no twist going on
  let slack = 0; // how far the fingers have turned without it counting
  let counting = false;
  return {
    start(angle) {
      last = angle;
      slack = 0;
      counting = false;
    },
    move(angle) {
      if (last === null) return 0;
      const by = turned(last, angle);
      last = angle;
      if (counting) return by;
      slack += by;
      if (Math.abs(slack) < threshold) return 0;
      counting = true;
      return slack - Math.sign(slack) * threshold;
    },
    end() {
      last = null;
    },
  };
}
