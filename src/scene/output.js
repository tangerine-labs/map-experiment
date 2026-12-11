// What a material hands to the screen, and the haze.
//
// The renderer itself would tone map the whole finished picture in one go, in
// a pass of its own, and then nothing could be left out of it. Here some things
// must be: an overlay's dot is to match its swatch in the panel, and a street
// lamp's pool adds a set share of the screen's brightness. So the renderer is
// told to do nothing to the colours (see renderer.js), and each material does
// it for itself, in the order the viewer's light was tuned for:
//
//   1. tone mapping, with the exposure of the time of day, unless the material
//      is drawn in its own colours;
//   2. from linear light to the screen's colours;
//   3. the haze, mixed in as the screen's colours, so that the ground fades into
//      exactly the colour the sky has at the horizon;
//   4. for the sky, a grain of under half a step of brightness, which keeps a
//      dark, even sky from showing bands.
//
// This and the depth written for picking (picking.js) are the only places where
// the viewer says what a shader computes; the materials are three.js's own.
import { Color, SRGBColorSpace } from 'three/webgpu';
import { Discard, Fn, If, mix, neutralToneMapping, output, rand, rangeFogFactor, screenCoordinate, toneMappingExposure, uniform, vec3, vec4, workingToColorSpace } from 'three/tsl';

/**
 * The haze of the whole scene: its colour, in linear light, and the metres in
 * front of the camera between which it sets in. sky.js keeps them.
 */
export const haze = { colour: uniform(new Color()), near: uniform(1), far: uniform(2) };

const hazeOnScreen = workingToColorSpace(vec4(haze.colour, 1), SRGBColorSpace).rgb;

// three's own dithering, as its WebGL renderer does it: a quarter or half a step
// of 255, the green against the red and the blue.
const GRAIN = vec3(0.25 / 255, -0.25 / 255, 0.25 / 255);

// A flat-shaded material takes a triangle's slope from how its points lie on
// neighbouring pixels. An Apple graphics card under WebGPU shades the visible
// pixels of a draw call together, whichever triangle each belongs to, and along
// the edge between two triangles the neighbouring pixel is then the other
// triangle's: a roof's ridge came out as a row of teeth, lighter or darker than
// either side. (Measured, with three.js and without it; under WebGL the same
// card gets it right.) It shades each triangle by itself when the shader might
// leave a pixel out, since it then cannot know beforehand which pixels show. So
// a faceted material might: it leaves a pixel out if a number is below a half,
// and the number is 1, which the card is told only when it draws.
const ONE = uniform(1);
const ownTriangle = Fn(([colour]) => {
  If(ONE.lessThan(0.5), () => {
    Discard();
  });
  return colour;
});

/**
 * The `outputNode` for a material drawn to the screen. Such a material is made
 * with `fog: false`: the haze is put in here when `hazed`. `toneMapped` is
 * whether the tone mapping applies to it, `faceted` says that it is flat shaded
 * (see above), and `grain` is an optional node, 0 or 1, that turns the grain on.
 */
export function screenOutput({ toneMapped = true, hazed = true, faceted = false, grain = null } = {}) {
  let colour = output.rgb;
  if (faceted) colour = ownTriangle(colour);
  if (toneMapped) colour = neutralToneMapping(colour, toneMappingExposure);
  colour = workingToColorSpace(vec4(colour, 1), SRGBColorSpace).rgb;
  if (hazed) colour = mix(colour, hazeOnScreen, rangeFogFactor(haze.near, haze.far));
  if (grain) colour = colour.add(mix(GRAIN.mul(2), GRAIN.mul(-2), rand(screenCoordinate.xy)).mul(grain));
  return vec4(colour, output.a);
}
