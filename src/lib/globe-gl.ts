/**
 * Minimal WebGL 1 globe renderer (no library): one textured sphere with soft limb shading and a
 * thin atmosphere rim in TriPlan blue/champagne. Draws only when asked (no idle animation loop).
 */
import { FOV_DEG, modelMatrix, perspective, type GlobeView } from "./globe-math";

const VERT = `
attribute vec3 aPos;
attribute vec2 aUv;
uniform mat4 uModel;
uniform mat4 uProj;
uniform float uDist;
varying vec2 vUv;
varying vec3 vNormal;
varying vec3 vView;
void main() {
  vec4 world = uModel * vec4(aPos, 1.0);
  vNormal = world.xyz;
  vec3 eye = world.xyz - vec3(0.0, 0.0, uDist);
  vView = normalize(-eye);
  vUv = aUv;
  gl_Position = uProj * vec4(eye, 1.0);
}`;

const FRAG = `
precision mediump float;
uniform sampler2D uTex;
varying vec2 vUv;
varying vec3 vNormal;
varying vec3 vView;
void main() {
  vec3 n = normalize(vNormal);
  float facing = clamp(dot(n, vView), 0.0, 1.0);
  vec3 col = texture2D(uTex, vUv).rgb;
  // Soft limb darkening, a faint "sun" from the upper left, and an atmosphere rim at the edge.
  float limb = mix(0.55, 1.0, pow(facing, 0.6));
  float sun = 0.88 + 0.12 * clamp(dot(n, normalize(vec3(-0.5, 0.6, 0.65))), 0.0, 1.0);
  float rim = pow(1.0 - facing, 3.0);
  col = col * limb * sun + rim * vec3(0.38, 0.52, 0.78) * 0.55 + rim * rim * vec3(0.78, 0.65, 0.41) * 0.25;
  gl_FragColor = vec4(col, 1.0);
}`;

function compile(gl: WebGLRenderingContext, type: number, src: string) {
  const s = gl.createShader(type)!;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader");
  return s;
}

function sphere(latSeg = 64, lngSeg = 128) {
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
  draw(view: GlobeView): void;
  resize(width: number, height: number, pixelRatio: number): void;
  dispose(): void;
}

/** Returns null when WebGL isn't available (the page then shows the list only). */
export function createGlobeRenderer(canvas: HTMLCanvasElement, textureUrl: string, onReady: () => void, onError: () => void): GlobeRenderer | null {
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
  const loc = {
    pos: gl.getAttribLocation(program, "aPos"),
    uv: gl.getAttribLocation(program, "aUv"),
    model: gl.getUniformLocation(program, "uModel"),
    proj: gl.getUniformLocation(program, "uProj"),
    dist: gl.getUniformLocation(program, "uDist"),
    tex: gl.getUniformLocation(program, "uTex"),
  };
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  // Navy placeholder until the image arrives.
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([12, 32, 57, 255]));
  let last: GlobeView | null = null;
  let disposed = false;
  const img = new Image();
  img.decoding = "async";
  img.crossOrigin = "anonymous";
  img.onload = () => {
    if (disposed) return;
    const max = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    let source: TexImageSource = img;
    if (img.naturalWidth > max) {
      // Older phones: scale the image down to what the GPU accepts.
      const c = document.createElement("canvas");
      c.width = max;
      c.height = max / 2;
      c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
      source = c;
    }
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, source);
    const pow2 = (n: number) => (n & (n - 1)) === 0;
    const w = (source as HTMLImageElement).width, h = (source as HTMLImageElement).height;
    if (pow2(w) && pow2(h)) {
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    } else {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const aniso = gl.getExtension("EXT_texture_filter_anisotropic");
    if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
    if (last) api.draw(last);
    onReady();
  };
  img.onerror = () => onError();
  img.src = textureUrl;

  gl.enable(gl.DEPTH_TEST);
  gl.enable(gl.CULL_FACE);
  gl.cullFace(gl.BACK);
  gl.frontFace(gl.CCW);

  const api: GlobeRenderer = {
    draw(view) {
      last = view;
      if (disposed) return;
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
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(loc.tex, 0);
      gl.drawElements(gl.TRIANGLES, mesh.idx.length, gl.UNSIGNED_SHORT, 0);
    },
    resize(width, height, ratio) {
      canvas.width = Math.max(1, Math.round(width * ratio));
      canvas.height = Math.max(1, Math.round(height * ratio));
      if (last) api.draw(last);
    },
    dispose() {
      disposed = true;
      gl.deleteTexture(tex);
      gl.deleteBuffer(posBuf);
      gl.deleteBuffer(uvBuf);
      gl.deleteBuffer(idxBuf);
      gl.deleteProgram(program);
    },
  };
  return api;
}
