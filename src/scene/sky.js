// Sky, light, shadows and haze. All of it is computed: a dome coloured by a
// few numbers (geo/light.js), a reflection map rendered from that dome, and the
// sun as one light with one shadow map. There are no images.
//
// The numbers are a preset, the day's or the night's, and setPreset() changes
// from one to the other: the dome is coloured again, the reflection map is
// rendered again from it, once, and the lights and the haze take their new
// colours. Nothing here moves by itself, by day or by night.
//
// By day the light is set up so that a colour comes out on screen as it went
// in. A level, matte surface in the sun gets as much light, from sky and sun
// together, as makes it its own colour, and the tone mapping is the one made to
// leave such colours alone (see renderer.js). So a roof matches its swatch in
// the legend, and the ground keeps the palette of its picture. Out of the sun a
// surface gets the sky's light alone, under half as much and bluer, which is
// what makes shadows read. A weak second light from the side of the sky away
// from the sun stands for the brighter sky there: it is what tells one shaded
// wall from the next.
//
// By night the same surface gets about a third of that, a little cooler, and
// from the same three places: the sky, the light opposite, and the one light
// with a direction, which is now moonlight and casts no shadows. A colour keeps
// its hue and is darker. The sky lights a surface more strongly than it is drawn
// (skyStrength), as it does to an eye used to the dark; it is kept low enough
// that the horizon in a mirror is never brighter than a white wall in the open.
import {
  BufferAttribute,
  BufferGeometry,
  CircleGeometry,
  Color,
  DirectionalLight,
  DoubleSide,
  Mesh,
  MeshBasicMaterial,
  MeshBasicNodeMaterial,
  PMREMGenerator,
  Scene,
} from 'three/webgpu';
import { uniform } from 'three/tsl';
import { PRESETS, lighting, shadowBox, shadowReach, skyColour } from '../geo/light.js';
import { haze, screenOutput } from './output.js';

const LOWEST = -30; // metres above sea level: nothing lies below this,
const HIGHEST = 300; // and nothing stands above this
// Shadows are drawn while the camera is nearer than FULL metres to the point it
// looks at, fade out from there, and are gone at NONE: from that far away a
// building's shadow is thinner than a texel of the shadow map.
const SHADOWS_FULL = 5000;
const SHADOWS_NONE = 8000;
const BIAS = 0.5; // texels a surface is moved towards the sun before it is compared with the shadow map

// Degrees above the horizon of the dome's rings of points: close together low
// down, where the sky changes quickly and where the camera can see it.
const RINGS = [-90, -30, -5, 0, 1, 2, 3.5, 5.5, 8, 11, 15, 20, 26, 33, 41, 50, 60, 70, 80, 90];
const AROUND = 96;

// The dome's points, on a sphere of radius 1 around the origin.
const DOME = RINGS.flatMap((degrees) => {
  const elevation = (degrees * Math.PI) / 180;
  return Array.from({ length: AROUND + 1 }, (_, j) => {
    const around = (j / AROUND) * 2 * Math.PI;
    return [Math.cos(elevation) * Math.cos(around), Math.sin(elevation), Math.cos(elevation) * Math.sin(around)];
  });
});

// The dome, with room for a colour at each point.
function domeGeometry() {
  const index = [];
  for (let ring = 1; ring < RINGS.length; ring++) {
    for (let j = 1; j <= AROUND; j++) {
      const a = ring * (AROUND + 1) + j;
      const b = a - (AROUND + 1);
      index.push(b - 1, b, a - 1, b, a, a - 1);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(DOME.flat()), 3));
  geometry.setAttribute('color', new BufferAttribute(new Float32Array(DOME.length * 3), 3));
  geometry.setIndex(index);
  return geometry;
}

// Colour each point of the dome as the sky is there.
function colourDome(geometry, sun, preset) {
  const colour = geometry.attributes.color;
  DOME.forEach((point, i) => colour.array.set(skyColour(point, sun, preset), i * 3));
  colour.needsUpdate = true;
}

// The dome as something to draw: always around the camera, behind everything.
function domeMesh(geometry, material) {
  const dome = new Mesh(geometry, material);
  dome.frustumCulled = false;
  dome.matrixAutoUpdate = false;
  dome.renderOrder = -1;
  dome.onBeforeRender = (renderer, scene, camera) => {
    dome.matrixWorld.makeScale(camera.far * 0.9, camera.far * 0.9, camera.far * 0.9).copyPosition(camera.matrixWorld);
  };
  return dome;
}

/**
 * Adds the sky and the sun to `scene`. `convergence` is how many degrees grid
 * north lies clockwise of true north, `shadowSize` the texels along a side of
 * the shadow map, and `preset` the name of the light to start in. Returns
 *
 *   setPreset(name)  change to the light of PRESETS[name]: 'day' or 'night'
 *   preset()         the name of the light now
 *   setRange(range)  place the haze for the distances in `range` (viewRange in geo/view.js)
 *   look(view)       fit the shadows to a view: { target: [x, y, z], distance, pitch }
 *   touch()          say that what casts shadows has changed
 *   stats()          what the shadow map covers and how often it was drawn
 */
export function createSky({ scene, renderer, convergence, shadowSize, preset: first = 'day' }) {
  const geometry = domeGeometry();
  const dome = { vertexColors: true, side: DoubleSide, fog: false, depthTest: false, depthWrite: false };
  const grain = uniform(0); // 1 while the sky is drawn with a grain (see output.js)
  const material = new MeshBasicNodeMaterial(dome);
  material.outputNode = screenOutput({ hazed: false, grain });
  scene.add(domeMesh(geometry, material));

  // What surfaces reflect, and what lights them where the sun does not: the
  // same dome, over ground of one colour. It is exactly as bright as the sky on
  // screen; how much of it a surface gets is the preset's skyStrength.
  const surroundings = new Scene();
  // It is kept as linear light, so its dome is drawn with a material that
  // leaves the colours as they are.
  const street = new Mesh(new CircleGeometry(90, 48), new MeshBasicMaterial());
  street.rotation.x = -Math.PI / 2;
  street.position.y = -0.5;
  surroundings.add(domeMesh(geometry, new MeshBasicMaterial(dome)), street);
  let reflected = null; // the render target that holds the reflection map

  const fill = new DirectionalLight();
  scene.add(fill);
  const sunlight = new DirectionalLight();
  sunlight.castShadow = true;
  sunlight.shadow.mapSize.set(shadowSize, shadowSize);
  scene.add(sunlight, sunlight.target);
  renderer.shadowMap.enabled = true;
  // The map is drawn again only when the box it covers or what stands in it changes.
  sunlight.shadow.autoUpdate = false;

  let name = null;
  let preset = null;
  let lights = null;
  let sun = null;
  let view = null; // what look() was last called with
  let changes = 0;
  let lastChange = 0; // milliseconds the last change of preset took here

  let box = null;
  let updates = 0;

  function touch() {
    if (sunlight.shadow.intensity === 0 || sunlight.shadow.needsUpdate) return;
    sunlight.shadow.needsUpdate = true;
    updates++;
  }

  function look(next) {
    view = next;
    const near = Math.min(Math.max((SHADOWS_NONE - view.distance) / (SHADOWS_NONE - SHADOWS_FULL), 0), 1);
    const strength = near * preset.shadows;
    if (strength !== sunlight.shadow.intensity) {
      // Coming back from no shadows at all, the map is stale.
      if (sunlight.shadow.intensity === 0) box = null;
      sunlight.shadow.intensity = strength;
    }
    if (strength === 0) return;
    const fitted = shadowBox({ sun, target: view.target, reach: shadowReach(view.distance, view.pitch), mapSize: shadowSize, low: LOWEST, high: HIGHEST });
    if (fitted.key === box?.key) return;
    box = fitted;
    sunlight.position.set(...box.position);
    sunlight.target.position.set(...box.target);
    const camera = sunlight.shadow.camera;
    camera.left = camera.bottom = -box.halfSize;
    camera.right = camera.top = box.halfSize;
    camera.near = box.near;
    camera.far = box.far;
    camera.updateProjectionMatrix();
    sunlight.shadow.bias = (-BIAS * box.texel) / (box.far - box.near);
    sunlight.shadow.normalBias = box.texel;
    touch();
  }

  function setPreset(next) {
    if (next === name) return;
    if (!PRESETS[next]) throw new Error(`There is no light called ${next}`);
    const started = performance.now();
    name = next;
    preset = PRESETS[name];
    lights = lighting(preset, convergence);
    sun = lights.sun;

    colourDome(geometry, sun, preset);
    grain.value = preset.dither ? 1 : 0;
    street.material.color.setRGB(...preset.street);
    const pmrem = new PMREMGenerator(renderer);
    const before = reflected;
    reflected = pmrem.fromScene(surroundings, 0, 0.1, 100, { size: 512 });
    pmrem.dispose();
    scene.environment = reflected.texture;
    before?.dispose();
    scene.environmentIntensity = preset.skyStrength;
    renderer.toneMappingExposure = preset.exposure;

    fill.color.setRGB(...lights.fillColour);
    fill.position.set(...lights.fill);
    sunlight.color.setRGB(...lights.sunColour);
    // The ground fades into the sky's own colour at the horizon.
    haze.colour.value.setRGB(...preset.horizon);

    // The sun stands elsewhere: fit the shadows again, or with none, only turn the light.
    sunlight.shadow.intensity = 0;
    box = null;
    sunlight.target.position.set(0, 0, 0);
    sunlight.position.set(...sun);
    if (view) look(view);
    changes++;
    lastChange = performance.now() - started;
  }
  setPreset(first);

  return {
    setRange({ fogNear, fogFar }) {
      haze.near.value = fogNear;
      haze.far.value = fogFar;
    },
    setPreset,
    preset: () => name,
    look,
    touch,
    stats: () => ({ updates, strength: sunlight.shadow.intensity, halfSize: box?.halfSize ?? 0, texel: box?.texel ?? 0, size: shadowSize, fromSky: lights.fromSky, changes, lastChange }),
    // For measuring and tuning from the console.
    sunlight,
  };
}
