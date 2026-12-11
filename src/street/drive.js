// How the car moves: pure numbers, no three. The car is a point with a heading
// and a velocity over the ground. Its wheels grip sideways only so much, so
// turned hard at speed, or with the handbrake on, it slides.

export const WHEELBASE = 2.7; // metres between the axles
const POWER = 6.5; // m/s² at full throttle from standstill
const TOP_SPEED = 55; // m/s where the engine has no more to give
const REVERSE = 4; // m/s² backwards
const BRAKES = 13; // m/s²
const ROLLING = 0.35; // m/s² that is always lost
const DRAG = 0.0022; // per metre: air, with the square of the speed
const GRIP = 13; // m/s² the tyres can hold sideways
const HANDBRAKE_GRIP = 3.5;
const LOCK = 0.6; // radians the front wheels turn at standstill

/** A car at rest at a place, facing `heading` (radians from +x towards +z). */
export const parked = (x, z, heading) => ({ x, z, heading, vx: 0, vz: 0, steer: 0 });

/** Metres a second along the car's own length; backwards is negative. */
export const forwardSpeed = (car) => car.vx * Math.cos(car.heading) + car.vz * Math.sin(car.heading);

/**
 * Move the car on by `dt` seconds. `controls` is { throttle: -1..1, steer:
 * -1..1 (right is positive), handbrake }. Returns the place it would be at,
 * { x, z }, and changes everything but the place: the caller moves it there, or
 * calls `bump` if something is in the way.
 */
export function step(car, { throttle = 0, steer = 0, handbrake = false }, dt) {
  const cos = Math.cos(car.heading);
  const sin = Math.sin(car.heading);
  let along = car.vx * cos + car.vz * sin;
  let across = -car.vx * sin + car.vz * cos;

  // The engine pulls, the brakes hold: pressing against the way it rolls is braking.
  if (throttle > 0 && along >= -0.5) along += throttle * POWER * Math.max(0, 1 - along / TOP_SPEED) * dt;
  else if (throttle < 0 && along <= 0.5) along += throttle * REVERSE * dt;
  else if (throttle !== 0) along -= Math.sign(along) * Math.min(Math.abs(along), BRAKES * Math.abs(throttle) * dt);
  const held = ROLLING + DRAG * along * along + (handbrake ? BRAKES * 0.6 : 0);
  along -= Math.sign(along) * Math.min(Math.abs(along), held * dt);

  // The tyres take away what they can of the sideways slide.
  const grip = handbrake ? HANDBRAKE_GRIP : GRIP;
  across -= Math.sign(across) * Math.min(Math.abs(across), grip * dt);

  // The faster, the less the wheels are turned.
  const lock = LOCK / (1 + Math.abs(along) * 0.07);
  car.steer += (steer * lock - car.steer) * Math.min(1, dt * 7);
  car.heading += (along / WHEELBASE) * Math.tan(car.steer) * dt;

  car.vx = along * cos - across * sin;
  car.vz = along * sin + across * cos;
  return { x: car.x + car.vx * dt, z: car.z + car.vz * dt };
}

/** The car ran into something: it stays where it is and comes back off it a little. */
export function bump(car) {
  car.vx *= -0.25;
  car.vz *= -0.25;
}

/**
 * How far along `path` a car driven by hand has come: the number of the point
 * after the one it is nearest to, looking no further on than `window` points
 * from the one numbered `along`, and never back.
 */
export function ahead(car, path, along, window = 40) {
  let nearest = along - 1;
  let least = Infinity;
  for (let i = Math.max(0, along - 1); i < Math.min(path.length, along + window); i++) {
    const d = (path[i][0] - car.x) ** 2 + (path[i][2] - car.z) ** 2;
    if (d < least) {
      least = d;
      nearest = i;
    }
  }
  return Math.min(path.length - 1, Math.max(along, nearest + 1));
}

/**
 * What to do to follow `path` ([[x, y, z], ...]) from the point numbered
 * `along`: { throttle, steer, along } with the number of the point now headed
 * for. At the end of the path it stops.
 */
export function follow(car, path, along, cruise = 13) {
  const speed = forwardSpeed(car);
  const reach = 6 + speed * 0.5;
  while (along < path.length - 1 && Math.hypot(path[along][0] - car.x, path[along][2] - car.z) < reach) along++;
  const target = path[along];
  const left = Math.hypot(target[0] - car.x, target[2] - car.z);
  if (along === path.length - 1 && left < 8) return { throttle: speed > 0.5 ? -1 : 0, steer: 0, along };
  const wanted = Math.atan2(target[2] - car.z, target[0] - car.x);
  const off = Math.atan2(Math.sin(wanted - car.heading), Math.cos(wanted - car.heading));
  const pace = Math.abs(off) > 0.35 ? 6 : cruise;
  return { throttle: speed < pace ? 0.7 : speed > pace + 2 ? -0.4 : 0, steer: Math.max(-1, Math.min(1, off * 2.2)), along };
}
