import { AmbientLight, BufferGeometry, Camera, Color, DataTexture, DirectionalLight, DoubleSide, Float32BufferAttribute,
  Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, MeshToonMaterial, NearestFilter, PlaneGeometry, RedFormat, Scene,
  ShaderMaterial, SkinnedMesh, Vector2, Vector3, WebGLRenderer, WebGLRenderTarget } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { CharacterRig } from './character-rig.ts';
import type { CharacterEffort } from './character-rig.ts';
import { ClimbFade, bodyBlocksTarget } from './climb-visibility.ts';
import type { ClimbDepth } from './climb-visibility.ts';
import { GYM_SUN } from './gym-light.ts';
import type { Camera as ClimbCamera } from './camera.ts';
import type { Vec3 } from './math.ts';
import { clamp, v } from './math.ts';
import type { Simulation } from './simulation.ts';
import type { Limb } from './model.ts';
import type { Surface } from './route-geometry.ts';
import type { WallProjection } from './wall-projection.ts';

export type CharacterMode = 'original' | 'model' | 'pixel';
const v3 = (p: Vec3) => new Vector3(p.x, p.y, p.z);
type Paint = { mesh: SkinnedMesh; ordinary: MeshStandardMaterial; pixel: MeshToonMaterial; part?: 'head' | 'torso' };
type Stage = { width: number; height: number; scale: number; center: { x: number; y: number } };

/** The optical axis and crop match Canvas projection in both camera modes. */
export function syncCharacterCamera(camera: Camera, projection: WallProjection, stage: Stage): void {
  const { right, up, near, eye, imageOrigin, perspective, distance } = projection.frameForRendering();
  const basis = new Matrix4().makeBasis(v3(right), v3(up), v3(near)).setPosition(v3(eye));
  camera.matrixWorld.copy(basis);
  camera.matrixWorldInverse.copy(basis).invert();
  camera.matrixWorldAutoUpdate = false;
  const w = stage.width / (2 * stage.scale), h = stage.height / (2 * stage.scale);
  const x = stage.center.x - imageOrigin.x, y = stage.center.y - imageOrigin.y;
  const clip = .15;
  if (perspective) {
    const k = clip / distance;
    camera.projectionMatrix.makePerspective((x - w) * k, (x + w) * k, (y + h) * k, (y - h) * k, clip, 80);
  } else camera.projectionMatrix.makeOrthographic(x - w, x + w, y + h, y - h, clip, 80);
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
}

const vertexShader = `
varying vec2 screenUV;
void main() {
  screenUV = uv;
  gl_Position = vec4(position.xy, 0., 1.);
}`;
const fragmentShader = `
uniform sampler2D portrait;
uniform vec2 texel;
varying vec2 screenUV;
void main() {
  vec4 source = texture2D(portrait, screenUV);
  if (source.a > 0.001) {
    gl_FragColor = vec4(source.rgb / source.a, source.a);
  } else {
    float edge = max(max(texture2D(portrait, screenUV + vec2(texel.x, 0.)).a, texture2D(portrait, screenUV - vec2(texel.x, 0.)).a),
                     max(texture2D(portrait, screenUV + vec2(0., texel.y)).a, texture2D(portrait, screenUV - vec2(0., texel.y)).a));
    gl_FragColor = vec4(.022, .030, .026, edge * .58);
  }
  #include <colorspace_fragment>
}`;

export class CharacterRenderer {
  private readonly canvas = document.createElement('canvas');
  private readonly gl: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new Camera();
  private readonly pixelScene = new Scene();
  private readonly pixelCamera = new Camera();
  private readonly target = new WebGLRenderTarget(1, 1, { minFilter: NearestFilter, magFilter: NearestFilter });
  private readonly pixelShader = new ShaderMaterial({ vertexShader, fragmentShader, transparent: true, depthTest: false,
    uniforms: { portrait: { value: this.target.texture }, texel: { value: new Vector2(1, 1) } } });
  private readonly wallMask = new Mesh(new BufferGeometry(), new MeshBasicMaterial({ colorWrite: false, side: DoubleSide }));
  private readonly fade = new ClimbFade({ opacity: .35 });
  private readonly meshes: Paint[] = [];
  private readonly rig: CharacterRig;
  private faces?: readonly { face: Surface }[];
  private lost = false;
  private lastRig: Simulation['rig'] | null = null;
  private hadEffort = false;
  loadMs = 0;
  frameMs = 0;
  width = 0;
  height = 0;
  readonly visibleFades: string[] = [];
  get available() { return !this.lost; }
  get animating() { return this.fade.animating; }
  get endpointError() { return this.error; }
  private error = 0;

  contactMarkers(frame: Simulation['rig'], limb: Limb): { tip: Vec3; palm?: Vec3 } | undefined {
    if (this.lastRig !== frame || this.lost) return undefined;
    const tip = this.rig.endpoints.get(limb), palm = this.rig.palms.get(limb);
    return tip && { tip: v(tip.x, tip.y, tip.z), palm: palm && v(palm.x, palm.y, palm.z) };
  }

  private constructor(root: import('three').Object3D, refresh: () => void) {
    this.gl = new WebGLRenderer({ canvas: this.canvas, alpha: true, antialias: false, powerPreference: 'low-power' });
    this.gl.setClearColor(0, 0);
    this.canvas.addEventListener('webglcontextlost', (event) => {
      event.preventDefault();
      this.lost = true;
      this.fade.reset();
      refresh();
    });
    this.canvas.addEventListener('webglcontextrestored', () => { this.lost = false; refresh(); });
    const ramp = new DataTexture(new Uint8Array([95, 153, 209, 250]), 4, 1, RedFormat);
    ramp.magFilter = ramp.minFilter = NearestFilter;
    ramp.needsUpdate = true;
    this.rig = new CharacterRig(root);
    root.traverse((object) => {
      if (!(object instanceof SkinnedMesh) || Array.isArray(object.material)) return;
      const source = object.material;
      const color = source instanceof MeshStandardMaterial ? source.color.clone() : new Color(0x9baa83);
      const part = object.name.includes('_Head') ? 'head'
        : object.name.includes('_Body') && source.name !== 'Skin' ? 'torso' : undefined;
      const pixel = new MeshToonMaterial({ color, gradientMap: ramp });
      const ordinary = new MeshStandardMaterial({ color, roughness: .9 });
      this.meshes.push({ mesh: object, ordinary, pixel, part });
    });
    if (!this.meshes.length) throw new Error('模型没有可绘制的蒙皮网格');
    const key = new DirectionalLight(0xffebc8, 2.25);
    key.position.copy(v3(GYM_SUN).multiplyScalar(8));
    const bounce = new DirectionalLight(0xb7dedb, .52);
    bounce.position.set(3, 1, -2);
    this.wallMask.renderOrder = -10;
    this.wallMask.frustumCulled = false;
    this.scene.add(root, new AmbientLight(0xe7e9df, 1.12), key, bounce, this.wallMask);
    this.pixelScene.add(new Mesh(new PlaneGeometry(2, 2), this.pixelShader));
  }

  static async load(refresh: () => void): Promise<CharacterRenderer> {
    const started = performance.now();
    const url = import.meta.env.BASE_URL + 'models/quaternius-adventurer.glb?v=0.5.5-torso';
    const { scene } = await new GLTFLoader().loadAsync(url);
    const renderer = new CharacterRenderer(scene, refresh);
    renderer.loadMs = performance.now() - started;
    return renderer;
  }

  private mask(faces: readonly { face: Surface }[]): void {
    if (this.faces === faces) return;
    const points: number[] = [];
    for (const { face: { points: corners } } of faces) {
      for (let i = 1; i + 1 < corners.length; i++)
        for (const { x, y, z } of [corners[0], corners[i], corners[i + 1]]) points.push(x, y, z);
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(points, 3));
    this.wallMask.geometry.dispose();
    this.wallMask.geometry = geometry;
    this.faces = faces;
  }

  render(sim: Simulation, projection: WallProjection, camera: ClimbCamera, faces: readonly { face: Surface }[],
    mode: 'model' | 'pixel', density: number, focus: readonly Vec3[], depth: ClimbDepth,
    project: (p: Vec3) => Vec3, now: number, effort?: Omit<CharacterEffort, 'now'>): HTMLCanvasElement | null {
    if (this.lost) return null;
    const started = performance.now();
    const height = mode === 'pixel' ? Math.min(camera.height, density) : camera.height;
    const width = Math.round(height * camera.width / camera.height);
    if (width !== this.width || height !== this.height) {
      this.width = width;
      this.height = height;
      this.gl.setSize(width, height, false);
    }
    if (this.lastRig !== sim.rig || effort || this.hadEffort) {
      this.rig.sync(sim, effort && { ...effort, now });
      this.lastRig = sim.rig;
      this.error = Math.max(0, ...[...this.rig.endpoints].map(([id, p]) => p.distanceTo(v3(sim.rig.limbs[id].end))));
    }
    this.hadEffort = !!effort;
    this.mask(faces);
    syncCharacterCamera(this.camera, projection, camera);
    this.updateFades(sim, focus, depth, project, mode, now);
    if (mode === 'pixel') {
      this.target.setSize(width, height);
      this.gl.setRenderTarget(this.target);
      this.gl.render(this.scene, this.camera);
      this.gl.setRenderTarget(null);
      this.pixelShader.uniforms.texel.value.set(1 / width, 1 / height);
      this.gl.render(this.pixelScene, this.pixelCamera);
    } else this.gl.render(this.scene, this.camera);
    this.frameMs = this.frameMs * .85 + (performance.now() - started) * .15;
    return this.canvas;
  }

  private updateFades(sim: Simulation, focus: readonly Vec3[], depth: ClimbDepth, project: (p: Vec3) => Vec3,
    mode: 'model' | 'pixel', now: number): void {
    this.visibleFades.length = 0;
    this.fade.animating = false;
    const alpha = { head: 1, torso: 1 };
    const { rig } = sim;
    const volumes = {
      head: { from: rig.head, to: rig.head, radius: .125 },
      torso: { from: rig.chest, to: rig.pelvis, radius: .15 },
    };
    for (const name of ['head', 'torso'] as const) {
      const { from, to, radius } = volumes[name];
      const a = project(from), b = project(to);
      const dx = b.x - a.x, dy = b.y - a.y, span = dx * dx + dy * dy;
      const rim = project(v(from.x + radius, from.y, from.z));
      const r = Math.hypot(rim.x - a.x, rim.y - a.y) * 1.2;
      const blocked = focus.some((p) => {
        const t = span < 1 ? 0 : clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / span, 0, 1);
        const near = a.z + t * (b.z - a.z);
        const x = Math.floor(p.x), y = Math.floor(p.y);
        if (x < 0 || x >= depth.width || y < 0 || y >= depth.height) return false;
        const index = y * depth.width + x;
        return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)) < r
          && bodyBlocksTarget(near, p.z, depth.depth[index] ?? -Infinity);
      });
      alpha[name] = this.fade.update(name, true, blocked, now);
      if (alpha[name] < .999) this.visibleFades.push(name);
    }
    for (const item of this.meshes) {
      const material = mode === 'pixel' ? item.pixel : item.ordinary;
      material.opacity = item.part ? alpha[item.part] : 1;
      material.transparent = material.opacity < .999;
      material.depthWrite = !material.transparent;
      item.mesh.material = material;
    }
  }
}
