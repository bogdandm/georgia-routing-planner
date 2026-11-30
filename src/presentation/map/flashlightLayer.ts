import type { CustomLayerInterface, Map as MapLibreMap } from 'maplibre-gl';

import type { TrackCoordinate } from '@/domain/tracks/gpx';

/**
 * A hiker's flashlight after dark: the light it casts on the ground ahead, sampled on a
 * grid of rays fanning out from the hiker across the beam.
 */
export interface VideoFlashlight {
  /** Every ray starts at the hiker and has the same number of points out to the far edge. */
  readonly rays: readonly (readonly TrackCoordinate[])[];
  /**
   * Light at each ray point, before `strength`: 1 on ground squarely facing the lamp at
   * the beam's full reach, more nearer, 0 outside the beam or behind relief.
   */
  readonly light: readonly (readonly number[])[];
  /** 0–1: eases in as it gets dark. */
  readonly strength: number;
}

export const flashlightLayerId = 'track-video-flashlight';

const vertexShader = `
attribute vec2 a_position;
attribute float a_light;
varying float v_light;
void main() {
  v_light = a_light;
  gl_Position = vec4(a_position, 0.0, 1.0);
}`;

/**
 * Added light brightens what the map draws, as more light on the same ground would: the
 * night map is the ground's own colors under little light, so the lamp multiplies them,
 * and dark forest shows its canopy instead of turning a flat glow. Like an eye adapted
 * to the dark, the response counts stops of light over `u_threshold`, about level ground
 * at the beam's full reach, and saturates smoothly: the gain is
 * `1 + (u_maximum_gain − 1) × (1 − exp(−stops / u_stops))` per lamp color channel, so the
 * whole beam reads, brightest near the hiker, without a clipped plateau or a hard rim.
 * One blend (`dst · (1 + src)`) can at most double the map, so `gainPasses` passes each
 * multiply it by that root of the gain.
 */
const fragmentShader = `
precision mediump float;
uniform vec3 u_lamp;
uniform float u_strength;
uniform float u_threshold;
uniform float u_stops;
uniform float u_maximum_gain;
uniform float u_passes;
varying float v_light;
void main() {
  float stops = log2(1.0 + u_strength * v_light / u_threshold);
  vec3 gain = 1.0 + (u_maximum_gain - 1.0) * (1.0 - exp(-stops / u_stops)) * u_lamp;
  gl_FragColor = vec4(pow(gain, vec3(1.0 / u_passes)) - 1.0, 0.0);
}`;

/**
 * A warm lamp. Its color multiplies the night map's own, whose blue night tint it
 * largely cancels, so lit ground takes the lamp's warmth instead of turning cyan.
 */
const lampColor = [1, 0.8, 0.55] as const;
/**
 * Level ground at 300 m gets about 0.24, mostly from the wrapped cosine of its grazing
 * light. It is drawn about 1.7 times as bright, at 100 m about 2.4 times, at 40 m about
 * 2.9 times, and the brightest ground near the hiker approaches `maximumGain`.
 */
const visibleLight = 0.2;
const saturationStops = 6;
const maximumGain = 4;
const gainPasses = 2;

function compile(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
): WebGLShader {
  const shader = gl.createShader(type);
  if (shader === null) throw new Error('The flashlight shader could not be created.');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS) !== true) {
    throw new Error(
      `The flashlight shader failed: ${String(gl.getShaderInfoLog(shader))}`,
    );
  }
  return shader;
}

/**
 * Draws the track video's flashlight into the map itself, so the live map shows it while
 * recording and the captured frames include it. Each draw projects the light grid with
 * `map.project`, which follows the rendered terrain, so in 3D the light lies on the
 * slopes and foreshortens with the tilt; the grid is then drawn in screen space without
 * depth, its light interpolated between grid points.
 */
export class FlashlightLayer implements CustomLayerInterface {
  public readonly id = flashlightLayerId;
  public readonly type = 'custom';
  public readonly renderingMode = '2d';
  #map: MapLibreMap | null = null;
  #program: WebGLProgram | null = null;
  #buffer: WebGLBuffer | null = null;
  #flashlight: VideoFlashlight | null = null;

  /** Shows `flashlight`, or nothing with null, from the next map frame. */
  public setFlashlight(flashlight: VideoFlashlight | null): void {
    if (flashlight === this.#flashlight) return;
    this.#flashlight = flashlight;
    this.#map?.triggerRepaint();
  }

  public onAdd(map: MapLibreMap, gl: WebGL2RenderingContext): void {
    const program = gl.createProgram();
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, vertexShader));
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, fragmentShader));
    gl.linkProgram(program);
    if (gl.getProgramParameter(program, gl.LINK_STATUS) !== true) {
      throw new Error(
        `The flashlight program failed: ${String(gl.getProgramInfoLog(program))}`,
      );
    }
    this.#map = map;
    this.#program = program;
    this.#buffer = gl.createBuffer();
  }

  public onRemove(_map: MapLibreMap, gl: WebGL2RenderingContext): void {
    gl.deleteProgram(this.#program);
    gl.deleteBuffer(this.#buffer);
    this.#map = null;
    this.#program = null;
    this.#buffer = null;
  }

  public render(gl: WebGL2RenderingContext): void {
    const map = this.#map;
    const program = this.#program;
    const flashlight = this.#flashlight;
    if (map === null || program === null || flashlight === null) return;
    const vertices = this.screenGrid(map, flashlight);
    if (vertices.length === 0) return;

    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.#buffer);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STREAM_DRAW);
    const stride = 3 * Float32Array.BYTES_PER_ELEMENT;
    const position = gl.getAttribLocation(program, 'a_position');
    const light = gl.getAttribLocation(program, 'a_light');
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(light);
    gl.vertexAttribPointer(
      light,
      1,
      gl.FLOAT,
      false,
      stride,
      2 * Float32Array.BYTES_PER_ELEMENT,
    );
    gl.uniform3f(gl.getUniformLocation(program, 'u_lamp'), ...lampColor);
    gl.uniform1f(gl.getUniformLocation(program, 'u_strength'), flashlight.strength);
    gl.uniform1f(gl.getUniformLocation(program, 'u_threshold'), visibleLight);
    gl.uniform1f(gl.getUniformLocation(program, 'u_stops'), saturationStops);
    gl.uniform1f(gl.getUniformLocation(program, 'u_maximum_gain'), maximumGain);
    gl.uniform1f(gl.getUniformLocation(program, 'u_passes'), gainPasses);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    // Multiplies the map's color and keeps its alpha.
    gl.blendFuncSeparate(gl.DST_COLOR, gl.ONE, gl.ZERO, gl.ONE);
    for (let pass = 0; pass < gainPasses; pass += 1) {
      gl.drawArrays(gl.TRIANGLES, 0, vertices.length / 3);
    }
  }

  /**
   * Triangles between neighbouring rays and points as clip-space positions, each vertex
   * followed by its light.
   */
  private screenGrid(map: MapLibreMap, flashlight: VideoFlashlight): Float32Array {
    const { rays, light } = flashlight;
    const canvas = map.getCanvas();
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const lastRay = rays.length - 1;
    const lastPoint = (rays[0]?.length ?? 0) - 1;
    if (lastRay < 1 || lastPoint < 1 || width === 0 || height === 0) {
      return new Float32Array(0);
    }
    const screen = rays.map((ray) =>
      ray.map((coordinate) => {
        const point = map.project([coordinate[0], coordinate[1]]);
        return [(2 * point.x) / width - 1, 1 - (2 * point.y) / height] as const;
      }),
    );
    const vertices = new Float32Array(lastRay * lastPoint * 6 * 3);
    let offset = 0;
    const push = (ray: number, point: number) => {
      const [x, y] = screen[ray]?.[point] ?? [0, 0];
      vertices.set([x, y, light[ray]?.[point] ?? 0], offset);
      offset += 3;
    };
    for (let ray = 0; ray < lastRay; ray += 1) {
      for (let point = 0; point < lastPoint; point += 1) {
        push(ray, point);
        push(ray + 1, point);
        push(ray, point + 1);
        push(ray, point + 1);
        push(ray + 1, point);
        push(ray + 1, point + 1);
      }
    }
    return vertices;
  }
}
