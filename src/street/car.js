// The car as it is drawn: a body and a cabin cut from their side views, four
// wheels that turn and steer, and its lights. It faces along +x. A made-up car,
// no make and no model.
import { BoxGeometry, Color, CylinderGeometry, ExtrudeGeometry, Group, Mesh, MeshBasicNodeMaterial, MeshPhysicalNodeMaterial, MeshStandardNodeMaterial, PointLight, Shape, SpotLight } from 'three/webgpu';
import { float, vec3 } from 'three/tsl';
import { WHEELBASE } from './drive.js';

export const LENGTH = 4.4;
export const WIDTH = 1.8;
export const HEIGHT = 1.36;
const WHEEL = 0.33; // radius
const TRACK = 0.8; // from the middle to a wheel

// A side view, [x, y] from the rear bumper round over the top, as a slab `width` wide.
function slab(outline, width, bevel) {
  const shape = new Shape();
  outline.forEach(([x, y], i) => (i ? shape.lineTo(x, y) : shape.moveTo(x, y)));
  const geometry = new ExtrudeGeometry(shape, { depth: width - 2 * bevel, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2 });
  return geometry.translate(0, 0, -(width - 2 * bevel) / 2);
}

/**
 * `lamplight` is the street lamps' light (lamplight.js). Returns
 *
 *   group                              the car, to be placed and turned
 *   pose(steer, rolled, lean, squat)   turn the front wheels by `steer` radians, all
 *                                      wheels on by `rolled` metres, and lean the body
 */
export function createCar({ scene, lamplight }) {
  const group = new Group();
  const body = new Group();
  group.add(body);
  const lit = (material, colour, roughness, metalness) => {
    material.emissiveNode = lamplight.light({ albedo: vec3(...new Color(colour).toArray()), roughness: float(roughness), metalness: float(metalness), shaded: false });
    return material;
  };
  const paint = lit(new MeshPhysicalNodeMaterial({ color: '#a80f1c', metalness: 0.6, roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.04 }), '#a80f1c', 0.32, 0.6);
  const glass = lit(new MeshPhysicalNodeMaterial({ color: '#05070a', metalness: 0, roughness: 0.03 }), '#05070a', 0.03, 0);
  const rubber = lit(new MeshStandardNodeMaterial({ color: '#0c0c0d', roughness: 0.9 }), '#0c0c0d', 0.9, 0);
  const steel = lit(new MeshStandardNodeMaterial({ color: '#8d9299', roughness: 0.35, metalness: 0.9 }), '#8d9299', 0.35, 0.9);
  const add = (parent, geometry, material, x = 0, y = 0, z = 0) => {
    const mesh = new Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.castShadow = mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  };

  const h = LENGTH / 2;
  add(body, slab([[-h, 0.3], [-h, 0.78], [-h + 0.12, 0.9], [-1.25, 0.94], [0.75, 0.9], [h - 0.25, 0.8], [h, 0.62], [h, 0.3]], WIDTH, 0.06), paint);
  add(body, slab([[-1.72, 0.9], [-1.15, HEIGHT - 0.04], [0.05, HEIGHT - 0.04], [0.82, 0.88]], WIDTH - 0.24, 0.05), glass);
  add(body, new BoxGeometry(1.26, 0.035, WIDTH - 0.3), paint, -0.55, HEIGHT - 0.03, 0);

  const tyre = new CylinderGeometry(WHEEL, WHEEL, 0.22, 20).rotateX(Math.PI / 2);
  const rim = new CylinderGeometry(WHEEL * 0.62, WHEEL * 0.62, 0.23, 5).rotateX(Math.PI / 2);
  const wheels = [];
  for (const [x, z] of [[WHEELBASE / 2, TRACK], [WHEELBASE / 2, -TRACK], [-WHEELBASE / 2, TRACK], [-WHEELBASE / 2, -TRACK]]) {
    const hub = new Group(); // steers
    hub.position.set(x, WHEEL, z);
    const wheel = new Group(); // rolls
    add(wheel, tyre, rubber);
    add(wheel, rim, steel);
    hub.add(wheel);
    group.add(hub);
    wheels.push({ hub, wheel, front: x > 0 });
  }

  const glow = (colour, strength) => {
    const material = new MeshBasicNodeMaterial();
    material.colorNode = vec3(...new Color(colour).toArray()).mul(strength);
    return material;
  };
  const white = glow('#dfe8ff', 12);
  const red = glow('#ff1408', 3);
  for (const z of [0.6, -0.6]) {
    add(body, new BoxGeometry(0.06, 0.12, 0.4), white, h + 0.02, 0.66, z).castShadow = false;
    add(body, new BoxGeometry(0.06, 0.1, 0.46), red, -h - 0.02, 0.74, z).castShadow = false;
    const beam = new SpotLight('#dfe8ff', 1100, 90, 0.42, 0.8, 2);
    beam.position.set(h + 0.05, 0.68, z);
    beam.target.position.set(30, -1.6, z * 1.4);
    body.add(beam, beam.target);
    if (z > 0) {
      beam.castShadow = true;
      beam.shadow.mapSize.set(1024, 1024);
      beam.shadow.camera.near = 0.5;
      beam.shadow.camera.far = 90;
      beam.shadow.bias = -0.0005;
    }
  }
  const tail = new PointLight('#ff1408', 3, 8, 2);
  tail.position.set(-h - 0.35, 0.7, 0);
  body.add(tail);
  scene.add(group);

  return {
    group,
    pose(steer, rolled, lean, squat) {
      for (const { hub, wheel, front } of wheels) {
        if (front) hub.rotation.y = -steer;
        wheel.rotation.z = -rolled / WHEEL;
      }
      body.rotation.set(lean, 0, squat);
    },
  };
}
