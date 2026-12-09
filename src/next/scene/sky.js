// Sky, sunlight, shadows and haze. All of it is computed: a dome coloured by a
// few numbers (geo/light.js), a reflection map rendered from that dome, and the
// sun as one light with one shadow map. There are no images.
//
// The light is set up so that a colour comes out on screen as it went in. A
// level, matte surface in the sun gets as much light, from sky and sun
// together, as makes it its own colour, and the tone mapping is the one made to
// leave such colours alone (see renderer.js). So a roof matches its swatch in
// the legend, and the ground keeps the palette of its picture. Out of the sun a
// surface gets the sky's light alone, under half as much and bluer, which is
// what makes shadows read. A weak second light from the side of the sky away
// from the sun stands for the brighter sky there: it is what tells one shaded
// wall from the next.
import {
  BufferAttribute,
  BufferGeometry,
  CircleGeometry,
  Color,
  DirectionalLight,
  DoubleSide,
  Fog,
  Mesh,
  MeshBasicMaterial,
  PMREMGenerator,
  Scene,
} from 'three';
import { HORIZON, shadowBox, shadowReach, skyColour, skyLight, sunDirection } from '../geo/light.js';

// Where the sun stands: an afternoon in early summer. Degrees above the
// horizon, and degrees clockwise from true north.
const SUN_ELEVATION = 42;
const SUN_AZIMUTH = 215;

const LIT = 1; // light on a level surface in the sun, from everything together: 1 leaves its colour as it is
// How much of the sky's light reaches a surface, and how bright the sky shows
// in a mirror, as a share of the sky that is drawn. Less of it deepens the shadows.
const SKY_STRENGTH = 0.65;
// The light from the sky opposite the sun: degrees above the horizon, and the
// share of its own colour that a surface squarely facing it shows.
const FILL_ELEVATION = 30;
const FILL_STRENGTH = 0.18;
// What the reflection map shows below the horizon: ground in sun and shade,
// mixed. It lights walls and eaves from below.
const STREET = [0.62, 0.6, 0.56];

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

// A sphere of radius 1 around the origin, each point in the sky's colour there.
function domeGeometry(sun) {
  const position = [];
  const colour = [];
  const index = [];
  RINGS.forEach((degrees, ring) => {
    const elevation = (degrees * Math.PI) / 180;
    for (let j = 0; j <= AROUND; j++) {
      const around = (j / AROUND) * 2 * Math.PI;
      const point = [Math.cos(elevation) * Math.cos(around), Math.sin(elevation), Math.cos(elevation) * Math.sin(around)];
      position.push(...point);
      colour.push(...skyColour(point, sun));
      if (ring > 0 && j > 0) {
        const a = ring * (AROUND + 1) + j;
        const b = a - (AROUND + 1);
        index.push(b - 1, b, a - 1, b, a, a - 1);
      }
    }
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(position), 3));
  geometry.setAttribute('color', new BufferAttribute(new Float32Array(colour), 3));
  geometry.setIndex(index);
  return geometry;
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
 * north lies clockwise of true north, and `shadowSize` the texels along a side
 * of the shadow map. Returns
 *
 *   setRange(range)  place the haze for the distances in `range` (viewRange in geo/view.js)
 *   look(view)       fit the shadows to a view: { target: [x, y, z], distance, pitch }
 *   touch()          say that what casts shadows has changed
 *   stats()          what the shadow map covers and how often it was drawn
 */
export function createSky({ scene, renderer, convergence, shadowSize }) {
  const sun = sunDirection(SUN_ELEVATION, SUN_AZIMUTH - convergence);

  const geometry = domeGeometry(sun);
  const material = new MeshBasicMaterial({ vertexColors: true, side: DoubleSide, fog: false, depthTest: false, depthWrite: false });
  scene.add(domeMesh(geometry, material));

  // What surfaces reflect, and what lights them where the sun does not: the
  // same dome, over ground of one colour. It is exactly as bright as the sky on
  // screen, so a mirror shows the sky as it is.
  const pmrem = new PMREMGenerator(renderer);
  const surroundings = new Scene();
  const street = new Mesh(new CircleGeometry(90, 48), new MeshBasicMaterial({ color: new Color(...STREET) }));
  street.rotation.x = -Math.PI / 2;
  street.position.y = -0.5;
  surroundings.add(domeMesh(geometry, material), street);
  scene.environment = pmrem.fromScene(surroundings, 0, 0.1, 100, { size: 512 }).texture;
  street.geometry.dispose();
  street.material.dispose();
  pmrem.dispose();

  scene.environmentIntensity = SKY_STRENGTH;

  // A light of strength 1 shining squarely on a matte surface shows 1 / pi of
  // the surface's colour.
  const fill = new DirectionalLight('#ffffff', FILL_STRENGTH * Math.PI);
  const from = sunDirection(FILL_ELEVATION, SUN_AZIMUTH - convergence + 180);
  fill.position.set(...from);
  scene.add(fill);

  // The sun gives a level surface what the others leave short of LIT, so its
  // colour is the warm complement of the sky's blue.
  const fromSky = skyLight(sun).map((sky) => sky * SKY_STRENGTH + FILL_STRENGTH * from[1]);
  const sunlight = new DirectionalLight(new Color(...fromSky.map((others) => ((LIT - others) * Math.PI) / sun[1])), 1);
  sunlight.position.set(...sun);
  sunlight.castShadow = true;
  sunlight.shadow.mapSize.set(shadowSize, shadowSize);
  scene.add(sunlight, sunlight.target);
  renderer.shadowMap.enabled = true;
  // The map is drawn again only when the box it covers or what stands in it changes.
  renderer.shadowMap.autoUpdate = false;

  // The ground fades into the sky's own colour at the horizon.
  scene.fog = new Fog(new Color(...HORIZON), 1, 2);

  let box = null;
  let updates = 0;

  function touch() {
    if (sunlight.shadow.intensity === 0 || renderer.shadowMap.needsUpdate) return;
    renderer.shadowMap.needsUpdate = true;
    updates++;
  }

  function look(view) {
    const strength = Math.min(Math.max((SHADOWS_NONE - view.distance) / (SHADOWS_NONE - SHADOWS_FULL), 0), 1);
    if (strength !== sunlight.shadow.intensity) {
      // Coming back from no shadows at all, the map is stale.
      if (sunlight.shadow.intensity === 0) box = null;
      sunlight.shadow.intensity = strength;
    }
    if (strength === 0) return;
    const next = shadowBox({ sun, target: view.target, reach: shadowReach(view.distance, view.pitch), mapSize: shadowSize, low: LOWEST, high: HIGHEST });
    if (next.key === box?.key) return;
    box = next;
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

  return {
    setRange({ fogNear, fogFar }) {
      scene.fog.near = fogNear;
      scene.fog.far = fogFar;
    },
    look,
    touch,
    stats: () => ({ updates, strength: sunlight.shadow.intensity, halfSize: box?.halfSize ?? 0, texel: box?.texel ?? 0, size: shadowSize, fromSky }),
    // For measuring and tuning from the console.
    sunlight,
  };
}
