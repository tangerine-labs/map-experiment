// Sky, sunlight and haze. All of it is computed: three's analytic sky model, a
// reflection map rendered from that sky, and two lights. There are no images.
import { Color, DirectionalLight, Fog, HemisphereLight, MathUtils, PMREMGenerator, Scene, Vector3 } from 'three';
import { Sky } from 'three/addons/objects/Sky.js';

// Where the sun stands: a mid-afternoon in spring. Degrees above the horizon,
// and degrees clockwise from true north.
const SUN_ELEVATION = 35;
const SUN_AZIMUTH = 215;

const TURBIDITY = 8; // haze in the air: more of it whitens the sky and evens out the light from it
const EXPOSURE = 0.42; // the sky model is far brighter than a screen
const SUN_COLOUR = '#fff4e0';
const SUN_STRENGTH = 2.6;
const SKY_COLOUR = '#dfe9f2'; // light from the sky, and
const BOUNCE_COLOUR = '#a39f96'; // from the ground, on what the sun does not reach
const AMBIENT_STRENGTH = 1.5;
const REFLECTION_STRENGTH = 0.25; // of the sky in every surface: it lights them, and the smooth ones mirror it
const HAZE_COLOUR = '#e9eff2'; // the sky's own colour at the horizon, so the ground fades into it
const SKY_SIZE = 1e6; // metres; only has to hold the camera

/**
 * Adds the sky and the lights to `scene`. `convergence` is how many degrees grid
 * north lies clockwise of true north. Returns `setRange(range)`, which places
 * the haze for the distances in `range` (see viewRange in geo/view.js).
 */
export function createSky({ scene, renderer, convergence }) {
  renderer.toneMappingExposure = EXPOSURE;

  // Unit vector towards the sun: x east, y up, z south.
  const sun = new Vector3().setFromSphericalCoords(
    1,
    MathUtils.degToRad(90 - SUN_ELEVATION),
    MathUtils.degToRad(180 - (SUN_AZIMUTH - convergence)),
  );

  const sky = new Sky();
  sky.scale.setScalar(SKY_SIZE);
  sky.material.uniforms.sunPosition.value.copy(sun);
  sky.material.uniforms.cloudCoverage.value = 0;
  sky.material.uniforms.turbidity.value = TURBIDITY;

  // What shiny surfaces reflect: the same sky without the sun's disc, which
  // would come out as a blotch once blurred.
  const pmrem = new PMREMGenerator(renderer);
  const surroundings = new Scene();
  surroundings.add(sky);
  sky.material.uniforms.showSunDisc.value = 0;
  scene.environment = pmrem.fromScene(surroundings).texture;
  scene.environmentIntensity = REFLECTION_STRENGTH;
  sky.material.uniforms.showSunDisc.value = 1;
  pmrem.dispose();
  scene.add(sky);

  const sunlight = new DirectionalLight(SUN_COLOUR, SUN_STRENGTH);
  sunlight.position.copy(sun);
  scene.add(sunlight, new HemisphereLight(SKY_COLOUR, BOUNCE_COLOUR, AMBIENT_STRENGTH));

  scene.fog = new Fog(new Color(HAZE_COLOUR), 1, 2);

  return {
    setRange({ fogNear, fogFar }) {
      scene.fog.near = fogNear;
      scene.fog.far = fogFar;
    },
  };
}
