// The street lamps' light, worked out in the materials themselves rather than
// by three's lights, so that a building can stop it without a shadow map per
// lamp. scripts/build_lamp_light.py has, for every lamp, how far it is to the
// first building in each direction around it; a point further from the lamp
// than that is in shadow. It is a shadow in plan: nothing but buildings casts
// one, and a building shades all that is behind it, whatever the heights.
//
// The lamps are in three textures made here from the table (data/lamplight.js),
// none of them an image: one texel per lamp with its place, the lamps' rings of
// distances side by side, and a grid over the ground that lists, cell by cell,
// the lamps that reach it. A surface is lit by the lamps of its cell. They hold
// a square of the street spike or the whole city alike.
//
// A car can cast a shadow in every lamp's light: a point is in it if the straight
// line from the point to the lamp passes through the car's box.
import { DataTexture, FloatType, LinearFilter, NearestFilter, RedFormat, RGBAFormat, UnsignedByteType, Vector2, Vector3 } from 'three/webgpu';
import { Fn, If, atan, bool, cameraPosition, float, int, ivec2, normalWorld, positionWorld, smoothstep, texture, textureLoad, uniform, vec2, vec3 } from 'three/tsl';
import { lampGrid, packRings } from '../data/lamplight.js';

const CELL = 32; // metres across a cell of the grid
const SLOTS = 16; // lamps a cell can list
const ACROSS = 1024; // lamps along a row of the texture of places
// A wall as drawn can stand this far behind the footprint the rings were measured to: light gets that far in.
const WALL = 3;
const HEAD = 0.3; // metres below the top of the mast that the light is

function data(array, width, height, { format = RGBAFormat, type = FloatType, filter = NearestFilter } = {}) {
  const made = new DataTexture(array, width, height, format, type);
  made.magFilter = made.minFilter = filter;
  made.generateMipmaps = false;
  made.needsUpdate = true;
  return made;
}

/**
 * `lamps` is { count, x, y, z, mast, rings, angles, ringReach } and `box` the
 * ground they are on, { x, z, width, depth } in the viewer's frame (or `size`
 * for both). `reach` is how far a lamp lights, in metres. `widest` is the most
 * texels a texture may have along a side. Returns
 *
 *   light({ albedo, roughness, metalness, shaded, near })
 *                      the lamps' light off a surface, as a node to add to what the material
 *                      shows; `shaded` false for the car itself. `near`, if given, is a node
 *                      from 0 to 1: how much of the lamps' mirror image the surface shows,
 *                      as well as being lit by them. `share`, if given, is a node from 0 to 1
 *                      that the light is multiplied by; where it is 0 nothing is worked out
 *   strength           a uniform: candela of every lamp
 *   colour             a uniform: the light's colour
 *   setGround(i, y)    say how high the ground is under lamp i; then call placed()
 *   placed()           hand the lamps' places to the graphics card again
 *   setCar(...)        where the car is, for its shadow
 */
export function createLampLight({ lamps, box, reach, colour, candela, widest = 4096 }) {
  const { count, angles } = lamps;
  const rows = Math.max(1, Math.ceil(count / ACROSS));
  const places = new Float32Array(ACROSS * rows * 4);
  for (let i = 0; i < count; i++) places.set([lamps.x[i], lamps.y[i] + lamps.mast[i] - HEAD, lamps.z[i], 0], i * 4);
  const placeTexture = data(places, ACROSS, rows);
  const packed = packRings(lamps.rings, count, angles, widest);
  const ringTexture = data(packed.data, packed.width, packed.height, { format: RedFormat, type: UnsignedByteType, filter: LinearFilter });

  // Which lamps reach each cell: those within `reach` of it, the nearest to its middle first.
  const ground = { x: box.x, z: box.z, width: box.width ?? box.size, depth: box.depth ?? box.size };
  const { columns, rows: deep, lists, fullest, dropped } = lampGrid({ x: lamps.x, z: lamps.z, count, box: ground, cell: CELL, slots: SLOTS, reach });
  const gridTexture = data(lists, (columns * SLOTS) / 4, deep);

  const strength = uniform(candela);
  const tint = uniform(colour);
  // The car's box: its middle, the way it faces (cosine and sine of its heading) and half its size.
  const carPlace = uniform(new Vector3(0, -1000, 0));
  const carTurn = uniform(new Vector2(1, 0));
  const carHalf = uniform(new Vector3(1, 1, 1));
  // A direction or a difference of places, seen from the car: along it, up, across it.
  const fromCar = (v) => vec3(v.x.mul(carTurn.x).add(v.z.mul(carTurn.y)), v.y, v.z.mul(carTurn.x).sub(v.x.mul(carTurn.y)));
  // Whether the line from P to P + reach passes through the car's box: 0 if it does, 1 if not.
  const clearOfCar = Fn(([P, reachTo]) => {
    const from = fromCar(P.sub(carPlace));
    const way = fromCar(reachTo);
    const safe = way.abs().max(1e-5).mul(way.sign().add(way.sign().abs().oneMinus()));
    const a = carHalf.negate().sub(from).div(safe);
    const b = carHalf.sub(from).div(safe);
    const near = a.min(b);
    const far = a.max(b);
    const enter = near.x.max(near.y).max(near.z).max(0);
    const leave = far.x.min(far.y).min(far.z).min(1);
    return smoothstep(-0.02, 0.02, enter.sub(leave));
  });

  // The light of the lamp numbered `index` off a surface. Nothing is worked out for a lamp
  // out of reach or behind the surface, which is most of those a cell lists.
  const one = Fn(([index, P, N, V, albedo, rough, metal, shaded, near]) => {
    const sum = vec3(0).toVar();
    const lamp = textureLoad(placeTexture, ivec2(index.mod(ACROSS), index.div(ACROSS))).xyz;
    const toLamp = lamp.sub(P);
    const distance = toLamp.length().max(0.05);
    const l = toLamp.div(distance);
    const NdotL = N.dot(l).max(0);
    If(distance.lessThan(reach).and(NdotL.greaterThan(0)), () => {
      // The building in the way, if any: how far from the lamp it stands in this direction.
      const level = toLamp.xz.length();
      const turn = atan(toLamp.z.negate(), toLamp.x.negate()).div(Math.PI * 2).add(0.5 / angles);
      const column = float(index.mod(packed.across)).mul(packed.stride).add(1).add(turn.fract().mul(angles));
      const ring = texture(ringTexture, vec2(column.div(packed.width), float(index.div(packed.across)).add(0.5).div(packed.height))).level(0).r;
      const stop = ring.mul(lamps.ringReach);
      const open = ring.greaterThan(0.995).select(float(1), smoothstep(stop.add(WALL), stop.add(WALL + 1.5), level).oneMinus());
      // Falls off with the square of the distance, and to nothing at `reach`.
      const window = distance.div(reach).pow(4).oneMinus().max(0).pow(2);
      const arriving = strength.div(distance.mul(distance)).mul(window).mul(open).mul(NdotL).mul(shaded.greaterThan(0.5).select(clearOfCar(P, toLamp), float(1)));

      const h = l.add(V).normalize();
      const NdotV = N.dot(V).max(0.001);
      const NdotH = N.dot(h).max(0);
      const a = rough.mul(rough).max(0.002);
      const a2 = a.mul(a);
      const lobe = NdotH.mul(NdotH).mul(a2.sub(1)).add(1);
      const D = a2.div(lobe.mul(lobe).mul(Math.PI)).min(400);
      const k = a.mul(0.5);
      const G = float(1).div(NdotL.mul(k.oneMinus()).add(k).mul(NdotV.mul(k.oneMinus()).add(k)));
      const F0 = vec3(0.04).mix(albedo, metal);
      const F = F0.add(F0.oneMinus().mul(V.dot(h).max(0).oneMinus().pow(5)));
      const mirrored = F.mul(D.mul(G).mul(0.25)).mul(near);
      const scattered = albedo.mul(metal.oneMinus()).div(Math.PI);
      sum.assign(scattered.add(mirrored).mul(arriving));
    });
    return sum;
  });

  function light({ albedo, roughness, metalness, shaded = true, near = float(1), share = null }) {
    return Fn(() => {
      const P = positionWorld;
      const N = normalWorld;
      const V = cameraPosition.sub(P).normalize();
      const cell = ivec2(P.xz.sub(vec2(ground.x, ground.z)).div(CELL).floor().clamp(vec2(0, 0), vec2(columns - 1, deep - 1)));
      const sum = vec3(0).toVar();
      const lit = () => {
        // A cell's list is full from its start: at the first empty slot, the rest are empty too.
        const more = bool(true).toVar();
        for (let texel = 0; texel < SLOTS / 4; texel++) {
          If(more, () => {
            const listed = textureLoad(gridTexture, ivec2(cell.x.mul(SLOTS / 4).add(texel), cell.y)).toVar();
            for (const index of [listed.x, listed.y, listed.z, listed.w]) {
              If(index.greaterThanEqual(0), () => {
                sum.addAssign(one(int(index), P, N, V, albedo, roughness, metalness, float(shaded ? 1 : 0), near));
              });
            }
            more.assign(listed.w.greaterThanEqual(0));
          });
        }
      };
      // Where the surface is to show none of the light, none is worked out.
      if (share) If(share.greaterThan(0), lit);
      else lit();
      return share ? sum.mul(tint).mul(share) : sum.mul(tint);
    })();
  }

  return {
    light,
    strength,
    colour: tint,
    /** Where the car is, for its shadow: its middle [x, y, z], its heading and half its length, height and width. */
    setCar([x, y, z], heading, [length, height, width]) {
      carPlace.value.set(x, y, z);
      carTurn.value.set(Math.cos(heading), Math.sin(heading));
      carHalf.value.set(length, height, width);
    },
    /** Say how high the ground is under lamp `i`. */
    setGround(i, y) {
      places[i * 4 + 1] = y + lamps.mast[i] - HEAD;
    },
    placed() {
      placeTexture.needsUpdate = true;
    },
    stats: { cells: columns * deep, fullest, dropped, bytes: places.byteLength + packed.data.byteLength + lists.byteLength },
  };
}
