// Draws whole buildings from the municipality's 3D city model: real walls and
// sloped roofs, as triangle meshes cut by map tile (scripts/build_mesh.py).
import * as maplibregl from 'maplibre-gl';
import { expression } from '@maplibre/maplibre-gl-style-spec';

const VERTEX = `#version 300 es
in vec3 a_position;
in float a_building;
uniform mat4 u_matrix;
uniform vec3 u_metres;
out vec3 v_metres;
flat out float v_building;
void main() {
  gl_Position = u_matrix * vec4(a_position, 1.0);
  // East, north, up in metres, for the face's slope in the fragment shader.
  v_metres = vec3(a_position.x, -a_position.y, a_position.z) * u_metres;
  v_building = a_building;
}`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec3 v_metres;
flat in float v_building;
uniform sampler2D u_colours;
uniform float u_hovered;
uniform vec3 u_hover;
out vec4 colour;
const vec3 SUN = normalize(vec3(-0.45, 0.55, 0.7));
void main() {
  // The face's normal, from how its position changes across the screen. It
  // points towards the viewer, whichever way the triangle was wound.
  vec3 normal = normalize(cross(dFdx(v_metres), dFdy(v_metres)));
  bool roof = abs(normal.z) > 0.25;
  vec3 base = texelFetch(u_colours, ivec2(int(v_building + 0.5), roof ? 1 : 0), 0).rgb;
  if (abs(v_building - u_hovered) < 0.5) base = u_hover;
  float light = roof ? 0.80 + 0.22 * dot(normal, SUN) : 0.86 + 0.12 * dot(normal, SUN);
  colour = vec4(base * light, 1.0);
}`;

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
  return shader;
}

// See scripts/build_mesh.py for the file format.
function parse(buffer) {
  const view = new DataView(buffer);
  const headerLength = view.getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, headerLength)));
  const vertexBytes = header.vertices * 8;
  return {
    header,
    vertices: new Uint8Array(buffer, 8 + headerLength, vertexBytes),
    indices: new Uint8Array(buffer, 8 + headerLength + vertexBytes),
  };
}

const COLOUR = { type: 'color', 'property-type': 'data-driven', expression: { interpolated: true, parameters: ['zoom', 'feature', 'feature-state'] } };
const compiled = (value) => {
  const result = expression.createExpression(value, 'mesh.colour', COLOUR);
  if (result.result !== 'success') throw new Error(result.value.map((error) => error.message).join(', '));
  return result.value;
};

const rgb = (colour) => [colour.r, colour.g, colour.b].map((v) => Math.round(v * 255));

/**
 * A MapLibre custom layer. `url` is the folder of mesh tiles and `metadata`
 * its metadata.json. `hoverColour` is a CSS colour.
 */
export function createMeshLayer({ id, url, metadata, hoverColour }) {
  const { zoom, extent } = metadata;
  const scale = 2 ** zoom;
  const available = new Set(metadata.tiles.map(([x, y]) => `${x}/${y}`));
  const tiles = new Map(); // "x/y" -> { state, x, y, ... }
  let map, gl, program, uniforms;
  let colourOf = { wall: null, roof: null };
  let hovered = null;
  const hover = rgb(compiled(hoverColour).evaluate({ zoom }));

  // Heights in a tile are above each building's own ground. Lift every building onto
  // the terrain, which is level under it at header.g metres.
  function standOnTerrain(header, vertices) {
    const exaggeration = map.getTerrain()?.exaggeration ?? 0;
    const signed = new Int16Array(vertices.buffer, vertices.byteOffset, header.vertices * 4);
    const unsigned = new Uint16Array(vertices.buffer, vertices.byteOffset, header.vertices * 4);
    for (let i = 0; i < header.vertices; i++) {
      signed[i * 4 + 2] += Math.round(header.g[unsigned[i * 4 + 3]] * exaggeration * 100);
    }
  }

  function upload(tile, { header, vertices, indices }) {
    standOnTerrain(header, vertices);
    tile.vao = gl.createVertexArray();
    gl.bindVertexArray(tile.vao);
    tile.vertexBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, tile.vertexBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.SHORT, false, 8, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.UNSIGNED_SHORT, false, 8, 6);
    tile.indexBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, tile.indexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    tile.count = header.triangles * 3;
    tile.indexType = header.wide ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
    tile.header = header;
    tile.indexOf = new Map(header.ids.map((buildingId, index) => [buildingId, index]));
    tile.texture = gl.createTexture();
    paint(tile);
    tile.state = 'ready';
  }

  // One texel per building and row: row 0 is its wall colour, row 1 its roof colour.
  function paint(tile) {
    const { header } = tile;
    const count = header.ids.length;
    const pixels = new Uint8Array(count * 2 * 4);
    for (let i = 0; i < count; i++) {
      const properties = { rm: 'model' };
      for (const key of ['h', 'year', 'save', 'db']) if (header[key][i] !== null) properties[key] = header[key][i];
      for (const key of ['listed', 'green']) if (header[key][i]) properties[key] = 1;
      const feature = { type: 'Polygon', properties };
      pixels.set([...rgb(colourOf.wall.evaluate({ zoom }, feature, {})), 255], i * 4);
      pixels.set([...rgb(colourOf.roof.evaluate({ zoom }, feature, {})), 255], (count + i) * 4);
    }
    gl.bindTexture(gl.TEXTURE_2D, tile.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, count, 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  }

  function release(key) {
    const tile = tiles.get(key);
    if (tile.state === 'ready') {
      gl.deleteVertexArray(tile.vao);
      gl.deleteBuffer(tile.vertexBuffer);
      gl.deleteBuffer(tile.indexBuffer);
      gl.deleteTexture(tile.texture);
    }
    tile.state = 'gone';
    tiles.delete(key);
  }

  // Load the tiles in view, a little before the zoom at which they are drawn.
  function update() {
    if (!gl || map.getZoom() < zoom - 0.7) return;
    const bounds = map.getBounds();
    const northWest = maplibregl.MercatorCoordinate.fromLngLat(bounds.getNorthWest());
    const southEast = maplibregl.MercatorCoordinate.fromLngLat(bounds.getSouthEast());
    const wanted = new Set();
    for (let x = Math.floor(northWest.x * scale); x <= Math.floor(southEast.x * scale); x++) {
      for (let y = Math.floor(northWest.y * scale); y <= Math.floor(southEast.y * scale); y++) {
        if (available.has(`${x}/${y}`)) wanted.add(`${x}/${y}`);
      }
    }
    for (const key of wanted) {
      if (tiles.has(key)) continue;
      const [x, y] = key.split('/').map(Number);
      const tile = { state: 'loading', x, y };
      tiles.set(key, tile);
      fetch(`${url}/${zoom}/${x}/${y}.bin`)
        .then((response) => response.arrayBuffer())
        .then((buffer) => {
          if (tile.state !== 'loading') return;
          upload(tile, parse(buffer));
          map.triggerRepaint();
        })
        .catch(() => tiles.delete(key));
    }
    if (tiles.size > 160) {
      for (const key of [...tiles.keys()]) if (!wanted.has(key) && tiles.size > 120) release(key);
    }
  }

  // Mercator-to-screen matrix times the tile's own placement, in 64-bit numbers:
  // 32-bit world coordinates would be metres off at this scale.
  function tileMatrix(main, tile, metresToMercator) {
    const xy = 1 / (scale * extent);
    const place = [xy, xy, 0.01 * metresToMercator]; // z is in centimetres
    const origin = [tile.x / scale, tile.y / scale];
    const out = new Float32Array(16);
    for (let row = 0; row < 4; row++) {
      for (let column = 0; column < 3; column++) out[column * 4 + row] = main[column * 4 + row] * place[column];
      out[12 + row] = main[row] * origin[0] + main[4 + row] * origin[1] + main[12 + row];
    }
    return out;
  }

  return {
    id,
    type: 'custom',
    renderingMode: '3d',

    onAdd(theMap, context) {
      map = theMap;
      gl = context;
      program = gl.createProgram();
      gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
      gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
      gl.bindAttribLocation(program, 0, 'a_position');
      gl.bindAttribLocation(program, 1, 'a_building');
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
      uniforms = Object.fromEntries(
        ['u_matrix', 'u_metres', 'u_colours', 'u_hovered', 'u_hover'].map((name) => [name, gl.getUniformLocation(program, name)]),
      );
      map.on('move', update);
      update();
    },

    render(_, args) {
      if (map.getZoom() < zoom) return;
      const main = args.defaultProjectionData.mainMatrix;
      gl.useProgram(program);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      gl.disable(gl.CULL_FACE);
      gl.disable(gl.STENCIL_TEST);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1i(uniforms.u_colours, 0);
      gl.uniform3f(uniforms.u_hover, hover[0] / 255, hover[1] / 255, hover[2] / 255);
      for (const tile of tiles.values()) {
        if (tile.state !== 'ready') continue;
        const centre = new maplibregl.MercatorCoordinate((tile.x + 0.5) / scale, (tile.y + 0.5) / scale, 0);
        const metresToMercator = centre.meterInMercatorCoordinateUnits();
        const unit = 1 / (scale * extent) / metresToMercator; // metres per tile unit
        gl.uniformMatrix4fv(uniforms.u_matrix, false, tileMatrix(main, tile, metresToMercator));
        gl.uniform3f(uniforms.u_metres, unit, unit, 0.01);
        gl.uniform1f(uniforms.u_hovered, tile.indexOf.get(hovered) ?? -1);
        gl.bindTexture(gl.TEXTURE_2D, tile.texture);
        gl.bindVertexArray(tile.vao);
        gl.drawElements(gl.TRIANGLES, tile.count, tile.indexType, 0);
      }
      gl.bindVertexArray(null);
    },

    /** Colour the walls and roofs by MapLibre expressions over a building's properties. */
    setColours(wall, roof) {
      colourOf = { wall: compiled(wall), roof: compiled(roof) };
      if (!gl) return;
      for (const tile of tiles.values()) if (tile.state === 'ready') paint(tile);
      map.triggerRepaint();
    },

    /** Highlight one building, by its id in the building tiles, or none with null. */
    setHover(buildingId) {
      hovered = buildingId;
      map?.triggerRepaint();
    },

    /** The zoom from which the meshes are drawn. */
    zoom,
  };
}
