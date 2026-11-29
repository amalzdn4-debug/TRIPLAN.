/**
 * WebGL 1 globe renderer (no library).
 *  • Surface = NASA Blue Marble (day relief & bathymetry), toned down to a night look in TriPlan
 *    colours, plus NASA Black Marble city lights in champagne gold.
 *  • Level of detail: a whole-Earth image, plus up to two 3×3-tile detail blocks around the view
 *    (the newer fades in over the older; their edges blend into the base), so zooming in gets sharper.
 *  • Until the NASA images arrive (or if they can't), a local "city lights" image is shown.
 * Draws only when asked; `draw` returns true while a fade is still running.
 */
import { FOV_DEG, modelMatrix, perspective, type GlobeView, type TileRegion } from "./globe-math";

const VERT = `
attribute vec3 aPos;
attribute vec2 aUv;
uniform mat4 uModel;
uniform mat4 uProj;
uniform float uDist;
uniform float uShift;
uniform vec4 uRegA; // west lng, north lat, span lng, span lat
uniform vec4 uRegB;
varying vec2 vUv;
varying vec2 vRegA;
varying vec2 vRegB;
varying vec3 vNormal;
varying vec3 vView;
vec2 regionUv(vec4 r, float lng, float lat) {
  // Longitude measured from the block's centre, wrapped to ±180 (the seam is on the far side).
  float rel = lng - (r.x + r.z * 0.5);
  rel = rel - 360.0 * floor((rel + 180.0) / 360.0);
  return vec2((rel + r.z * 0.5) / r.z, (r.y - lat) / r.w);
}
void main() {
  vec4 world = uModel * vec4(aPos, 1.0);
  vNormal = world.xyz;
  vec3 eye = world.xyz - vec3(0.0, 0.0, uDist);
  vView = normalize(-eye);
  vUv = aUv;
  float lng = aUv.x * 360.0 - 180.0;
  float lat = 90.0 - aUv.y * 180.0;
  vRegA = regionUv(uRegA, lng, lat);
  vRegB = regionUv(uRegB, lng, lat);
  vec4 p = uProj * vec4(eye, 1.0);
  p.x += uShift * p.w;
  gl_Position = p;
}`;

const FRAG = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform sampler2D uFallback;
uniform sampler2D uDay;
uniform sampler2D uNight;
uniform sampler2D uDayA;
uniform sampler2D uNightA;
uniform sampler2D uDayB;
uniform sampler2D uNightB;
uniform float uBaseMix;
uniform float uMixA;
uniform float uMixB;
uniform float uTopB;
varying vec2 vUv;
varying vec2 vRegA;
varying vec2 vRegB;
varying vec3 vNormal;
varying vec3 vView;

// Blue Marble (day) → a deep-navy night Earth; Black Marble (red channel = light) → champagne glow.
vec3 surface(vec3 day, float night) {
  float ocean = smoothstep(0.02, 0.12, day.b - day.r);
  vec3 land = day * vec3(0.50, 0.47, 0.45);
  vec3 sea = mix(vec3(0.030, 0.085, 0.170), day * vec3(0.30, 0.42, 0.58), 0.45);
  vec3 c = mix(land, sea, ocean);
  float l = smoothstep(0.14, 0.85, night);
  c += vec3(1.0, 0.78, 0.45) * l * 1.35 + vec3(1.0, 0.95, 0.85) * pow(l, 3.0) * 0.45;
  return c;
}
float inside(vec2 uv) {
  float e = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  return smoothstep(0.0, 0.05, e);
}
vec3 applyA(vec3 c) {
  float w = inside(vRegA) * uMixA;
  if (w <= 0.0) return c;
  return mix(c, surface(texture2D(uDayA, vRegA).rgb, texture2D(uNightA, vRegA).r), w);
}
vec3 applyB(vec3 c) {
  float w = inside(vRegB) * uMixB;
  if (w <= 0.0) return c;
  return mix(c, surface(texture2D(uDayB, vRegB).rgb, texture2D(uNightB, vRegB).r), w);
}
void main() {
  vec3 n = normalize(vNormal);
  float facing = clamp(dot(n, vView), 0.0, 1.0);
  vec3 col = texture2D(uFallback, vUv).rgb;
  if (uBaseMix > 0.0) {
    vec3 day = texture2D(uDay, vUv).rgb;
    col = mix(col, surface(day, texture2D(uNight, vUv).r), uBaseMix);
    if (uTopB > 0.5) col = applyB(applyA(col)); else col = applyA(applyB(col));
  }
  // Light from the upper left, soft edge darkening, a faint sheen on the sea, and the atmosphere rim.
  vec3 sunDir = normalize(vec3(-0.5, 0.6, 0.65));
  float sun = 0.86 + 0.14 * clamp(dot(n, sunDir), 0.0, 1.0);
  float limb = mix(0.55, 1.0, pow(facing, 0.6));
  float sea = smoothstep(0.03, 0.09, col.b - col.r) * uBaseMix;
  float spec = pow(clamp(dot(reflect(-sunDir, n), vView), 0.0, 1.0), 36.0) * 0.22 * sea;
  float rim = pow(1.0 - facing, 3.0);
  col = col * limb * sun + spec * vec3(0.78, 0.70, 0.52) + rim * vec3(0.38, 0.52, 0.78) * 0.55 + rim * rim * vec3(0.78, 0.65, 0.41) * 0.25;
  gl_FragColor = vec4(col, 1.0);
}`;

function compile(gl: WebGLRenderingContext, type: number, src: string) {
  const s = gl.createShader(type)!;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader");
  return s;
}

function sphere(latSeg = 96, lngSeg = 192) {
  const pos: number[] = [];
  const uv: number[] = [];
  for (let i = 0; i <= latSeg; i++) {
    const lat = 90 - (180 * i) / latSeg;
    const la = (lat * Math.PI) / 180;
    for (let j = 0; j <= lngSeg; j++) {
      const lng = -180 + (360 * j) / lngSeg;
      const lo = (lng * Math.PI) / 180;
      pos.push(Math.cos(la) * Math.sin(lo), Math.sin(la), Math.cos(la) * Math.cos(lo));
      uv.push(j / lngSeg, i / latSeg);
    }
  }
  const idx: number[] = [];
  for (let i = 0; i < latSeg; i++)
    for (let j = 0; j < lngSeg; j++) {
      const a = i * (lngSeg + 1) + j;
      const b = a + lngSeg + 1;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  return { pos: new Float32Array(pos), uv: new Float32Array(uv), idx: new Uint16Array(idx) };
}

export interface GlobeRenderer {
  /** Draws a frame; returns true while a fade-in is still running. */
  draw(view: GlobeView): boolean;
  resize(width: number, height: number, pixelRatio: number): void;
  /** Whole-Earth NASA images (day colour, night lights) replace the local image with a fade. */
  setBase(day: TexImageSource, night: TexImageSource): void;
  /** Detail blocks: slot 0 = medium detail (wide), slot 1 = sharpest (on top). Each fades in. */
  setRegion(slot: 0 | 1, region: TileRegion, day: TexImageSource, night: TexImageSource): void;
  hasBase(): boolean;
  dispose(): void;
}

const FADE_MS = 450;

/** Returns null when WebGL isn't available (the page then shows the list only). */
export function createGlobeRenderer(canvas: HTMLCanvasElement, fallbackUrl: string, onReady: () => void, onError: () => void): GlobeRenderer | null {
  const gl = (canvas.getContext("webgl", { antialias: true, alpha: true, premultipliedAlpha: true, powerPreference: "low-power" }) ??
    canvas.getContext("experimental-webgl")) as WebGLRenderingContext | null;
  if (!gl) return null;
  let program: WebGLProgram;
  try {
    program = gl.createProgram()!;
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERT));
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  } catch {
    return null;
  }
  const mesh = sphere();
  const buf = (data: Float32Array | Uint16Array, target: number) => {
    const b = gl.createBuffer()!;
    gl.bindBuffer(target, b);
    gl.bufferData(target, data, gl.STATIC_DRAW);
    return b;
  };
  const posBuf = buf(mesh.pos, gl.ARRAY_BUFFER);
  const uvBuf = buf(mesh.uv, gl.ARRAY_BUFFER);
  const idxBuf = buf(mesh.idx, gl.ELEMENT_ARRAY_BUFFER);
  const U = (n: string) => gl.getUniformLocation(program, n);
  const loc = {
    pos: gl.getAttribLocation(program, "aPos"),
    uv: gl.getAttribLocation(program, "aUv"),
    model: U("uModel"), proj: U("uProj"), dist: U("uDist"), shift: U("uShift"),
    regA: U("uRegA"), regB: U("uRegB"), mixA: U("uMixA"), mixB: U("uMixB"), topB: U("uTopB"), baseMix: U("uBaseMix"),
  };
  const maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
  const aniso = gl.getExtension("EXT_texture_filter_anisotropic");

  /** Texture units: 0 fallback, 1 day, 2 night, 3 dayA, 4 nightA, 5 dayB, 6 nightB. */
  const names = ["uFallback", "uDay", "uNight", "uDayA", "uNightA", "uDayB", "uNightB"];
  const tex = names.map((n, unit) => {
    const t = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(unit === 0 ? [12, 32, 57, 255] : [0, 0, 0, 255]));
    gl.useProgram(program);
    gl.uniform1i(U(n), unit);
    return t;
  });

  const shrink = (src: TexImageSource): TexImageSource => {
    const w = (src as HTMLCanvasElement).width;
    if (w <= maxSize) return src;
    const c = document.createElement("canvas");
    c.width = maxSize;
    c.height = Math.round(((src as HTMLCanvasElement).height * maxSize) / w);
    c.getContext("2d")!.drawImage(src as CanvasImageSource, 0, 0, c.width, c.height);
    return c;
  };
  const upload = (unit: number, src: TexImageSource, format: number, mip: boolean) => {
    src = shrink(src);
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex[unit]);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, format, format, gl.UNSIGNED_BYTE, src);
    const w = (src as HTMLCanvasElement).width, h = (src as HTMLCanvasElement).height;
    const pow2 = (n: number) => (n & (n - 1)) === 0;
    if (mip && pow2(w) && pow2(h)) {
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    } else {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
  };

  let last: GlobeView | null = null;
  let disposed = false;
  const fade = { base: { from: 0, to: 0, t0: 0 }, a: { from: 0, to: 0, t0: 0 }, b: { from: 0, to: 0, t0: 0 } };
  const level = (f: { from: number; to: number; t0: number }, now: number) => (f.to === f.from ? f.to : f.from + (f.to - f.from) * Math.min(1, (now - f.t0) / FADE_MS));
  const start = (f: { from: number; to: number; t0: number }, to: number, now: number) => {
    f.from = level(f, now);
    f.to = to;
    f.t0 = now;
  };
  let regA: [number, number, number, number] = [0, 90, 1, 1];
  let regB: [number, number, number, number] = [0, 90, 1, 1];
  let topB = 0;
  let baseSet = false;

  const img = new Image();
  img.decoding = "async";
  img.onload = () => {
    if (disposed) return;
    upload(0, img, gl.RGB, true);
    if (last) api.draw(last);
    onReady();
  };
  img.onerror = () => onError();
  img.src = fallbackUrl;

  gl.enable(gl.DEPTH_TEST);
  gl.enable(gl.CULL_FACE);
  gl.cullFace(gl.BACK);
  gl.frontFace(gl.CCW);

  const api: GlobeRenderer = {
    draw(view) {
      last = view;
      if (disposed) return false;
      const now = performance.now();
      const mBase = level(fade.base, now), mA = level(fade.a, now), mB = level(fade.b, now);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
      gl.enableVertexAttribArray(loc.pos);
      gl.vertexAttribPointer(loc.pos, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf);
      gl.enableVertexAttribArray(loc.uv);
      gl.vertexAttribPointer(loc.uv, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf);
      gl.uniformMatrix4fv(loc.model, false, modelMatrix(view));
      gl.uniformMatrix4fv(loc.proj, false, perspective(FOV_DEG, canvas.width / Math.max(1, canvas.height), 0.05, 20));
      gl.uniform1f(loc.dist, view.dist);
      gl.uniform1f(loc.shift, view.shift ?? 0);
      gl.uniform4fv(loc.regA, regA);
      gl.uniform4fv(loc.regB, regB);
      gl.uniform1f(loc.mixA, mA);
      gl.uniform1f(loc.mixB, mB);
      gl.uniform1f(loc.topB, topB);
      gl.uniform1f(loc.baseMix, mBase);
      for (let u = 0; u < tex.length; u++) {
        gl.activeTexture(gl.TEXTURE0 + u);
        gl.bindTexture(gl.TEXTURE_2D, tex[u]);
      }
      gl.drawElements(gl.TRIANGLES, mesh.idx.length, gl.UNSIGNED_SHORT, 0);
      return [fade.base, fade.a, fade.b].some((f) => f.to !== f.from && now - f.t0 < FADE_MS);
    },
    resize(width, height, ratio) {
      canvas.width = Math.max(1, Math.round(width * ratio));
      canvas.height = Math.max(1, Math.round(height * ratio));
      if (last) api.draw(last);
    },
    setBase(day, night) {
      if (disposed) return;
      upload(1, day, gl.RGB, true);
      upload(2, night, gl.LUMINANCE, true);
      baseSet = true;
      start(fade.base, 1, performance.now());
    },
    setRegion(slot, r, day, night) {
      if (disposed) return;
      const bounds: [number, number, number, number] = [r.lng0, r.latTop, r.spanLng, r.spanLat];
      const now = performance.now();
      if (slot === 1) {
        upload(5, day, gl.RGB, false);
        upload(6, night, gl.LUMINANCE, false);
        regB = bounds;
        fade.b = { from: 0, to: 1, t0: now };
      } else {
        upload(3, day, gl.RGB, false);
        upload(4, night, gl.LUMINANCE, false);
        regA = bounds;
        fade.a = { from: 0, to: 1, t0: now };
      }
      topB = 1;
    },
    hasBase: () => baseSet,
    dispose() {
      disposed = true;
      tex.forEach((t) => gl.deleteTexture(t));
      gl.deleteBuffer(posBuf);
      gl.deleteBuffer(uvBuf);
      gl.deleteBuffer(idxBuf);
      gl.deleteProgram(program);
    },
  };
  return api;
}
