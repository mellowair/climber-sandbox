import {
  AmbientLight, BoxGeometry, BufferGeometry, Color, DirectionalLight, Float32BufferAttribute, GridHelper, Group,
  Mesh, MeshBasicMaterial, MeshStandardMaterial, PerspectiveCamera, Raycaster, RingGeometry, Scene, TOUCH, Vector2, Vector3, WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { rad } from './math.ts';
import type { Vec3 } from './math.ts';
import type { HoldType, RouteData } from './model.ts';
import { routeLandmarks } from './route-geometry.ts';
import type { HoldVolume } from './route-geometry.ts';

export type RouteView = 'front' | 'side' | 'oblique';

const colors: Record<HoldType, number> = {
  Jug: 0x8db584, Crimp: 0xd28361, Sloper: 0xaa7992, Pinch: 0x9aaccd,
  Pocket: 0xc4a456, Edge: 0x9da83d, Foothold: 0x78a0bb, Volume: 0x485b60,
};
const markerColors = { start: 0x9debb1, finish: 0xffce75 };
const directions: Record<RouteView, [number, number, number]> = {
  front: [0, 0, 1], side: [1, .01, .11], oblique: [.65, .26, 1],
};

export function holdMeshGeometry({ face, base }: HoldVolume): BufferGeometry {
  const vertices: number[] = [];
  const triangle = (...points: Vec3[]) => {
    for (const p of points) vertices.push(p.x, p.y, p.z);
  };
  for (let i = 1; i < face.length - 1; i++) {
    triangle(face[0], face[i], face[i + 1]);
    triangle(base[0], base[i + 1], base[i]);
  }
  const caps = vertices.length / 3;
  for (let i = 0; i < face.length; i++) {
    const n = (i + 1) % face.length;
    triangle(base[i], base[n], face[n]);
    triangle(base[i], face[n], face[i]);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(vertices, 3));
  geometry.addGroup(0, caps, 0);
  geometry.addGroup(caps, vertices.length / 3 - caps, 1);
  geometry.computeVertexNormals();
  return geometry;
}

export function applyRouteAngle(object: Group, degrees: number): void {
  object.rotation.x = rad(degrees);
}

export class RoutePreview3D {
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly wall = new Group();
  private readonly rocks = new Group();
  private readonly camera = new PerspectiveCamera(37, 1, .03, 65);
  private readonly controls: OrbitControls;
  private readonly grid: GridHelper;
  private readonly light = new DirectionalLight(0xffefd7, 3.15);
  private readonly center = new Vector3();
  private readonly ray = new Raycaster();
  private readonly rayTargets: Mesh[] = [];
  private selected: string | null = null;
  private dirty = true;
  private view: RouteView | null = 'oblique';
  private settingView = false;
  private angle = NaN;
  private fitNeedsUpdate = true;
  private width = 0;
  private height = 0;
  private readonly route: RouteData;

  constructor(canvas: HTMLCanvasElement, route: RouteData, volumes: readonly HoldVolume[],
    onCustomView: () => void, onPick: (holdId: string | null) => void) {
    this.route = route;
    const context = canvas.getContext('webgl2', { alpha: false, antialias: true, powerPreference: 'low-power' });
    if (!context) throw new Error('WebGL 2 is unavailable');
    this.renderer = new WebGLRenderer({ canvas, context });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.6));
    this.renderer.shadowMap.enabled = true;
    this.scene.background = new Color('#142a23');
    this.scene.add(this.wall, new AmbientLight(0xc7dec9, 1.3), this.light, this.light.target);
    this.light.position.set(-2, 4, 4);
    this.light.castShadow = true;
    this.light.shadow.mapSize.set(1024, 1024);
    this.light.shadow.bias = -.0003;
    this.light.shadow.normalBias = .012;
    this.light.shadow.camera.left = this.light.shadow.camera.bottom = -4;
    this.light.shadow.camera.right = this.light.shadow.camera.top = 4;
    const { minX, maxX, minY, maxY } = route.bounds;
    this.center.set((minX + maxX) / 2, (minY + maxY) / 2, 0);
    const slab = new Mesh(new BoxGeometry(maxX - minX, maxY - minY, .18), [
      new MeshStandardMaterial({ color: '#827866', roughness: .92 }),
      new MeshStandardMaterial({ color: '#827866', roughness: .92 }),
      new MeshStandardMaterial({ color: '#9b8a71', roughness: .92 }),
      new MeshStandardMaterial({ color: '#776855', roughness: .92 }),
      new MeshStandardMaterial({ color: '#b5a27f', roughness: .92 }),
      new MeshStandardMaterial({ color: '#655e51', roughness: .92 }),
    ]);
    slab.position.set(this.center.x, this.center.y, -.09);
    slab.receiveShadow = true;
    this.rayTargets.push(slab);
    this.wall.add(slab, this.rocks);
    const panelMaterial = new MeshStandardMaterial({ color: '#a09171', roughness: .9 });
    for (const x of [minX + (maxX - minX) / 3, maxX - (maxX - minX) / 3]) {
      const seam = new Mesh(new BoxGeometry(.008, maxY - minY, .002), panelMaterial);
      seam.position.set(x, this.center.y, .001);
      this.wall.add(seam);
    }
    const gridSpan = Math.max(maxX - minX, maxY - minY) * 2.25;
    this.grid = new GridHelper(gridSpan, 20, 0x5a786a, 0x314f42);
    this.scene.add(this.grid);
    this.camera.position.set(3, 2, 5);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.enablePan = false;
    this.controls.touches.ONE = TOUCH.ROTATE;
    this.controls.touches.TWO = TOUCH.DOLLY_PAN;
    this.controls.addEventListener('change', () => {
      this.dirty = true;
      if (this.view && !this.settingView) {
        this.view = null;
        onCustomView();
      }
    });
    this.camera.lookAt(this.center);
    this.setAngle(route.wallAngle);
    this.syncHolds(volumes);
    this.bindPick(canvas, onPick);
  }

  private bindPick(canvas: HTMLCanvasElement, onPick: (holdId: string | null) => void): void {
    let press: { id: number; x: number; y: number } | null = null;
    const nearPress = (event: PointerEvent) => press && Math.hypot(event.clientX - press.x, event.clientY - press.y) < 7;
    canvas.addEventListener('pointerdown', (event) => {
      press = event.isPrimary && event.button === 0 ? { id: event.pointerId, x: event.clientX, y: event.clientY } : null;
    });
    canvas.addEventListener('pointermove', (event) => { if (!nearPress(event)) press = null; });
    canvas.addEventListener('pointercancel', () => { press = null; });
    canvas.addEventListener('pointerup', (event) => {
      if (press?.id === event.pointerId && nearPress(event)) {
        const rect = canvas.getBoundingClientRect();
        const pointer = new Vector2((event.clientX - rect.left) / rect.width * 2 - 1, 1 - (event.clientY - rect.top) / rect.height * 2);
        this.ray.setFromCamera(pointer, this.camera);
        const hit = this.ray.intersectObjects(this.rayTargets, false)[0];
        this.selected = hit?.object.name || null;
        this.highlight();
        onPick(this.selected);
      }
      press = null;
    });
  }

  private highlight(): void {
    for (const mesh of this.rayTargets.slice(1)) {
      const materials = mesh.material as MeshStandardMaterial[];
      for (const material of materials) material.emissive.setHex(mesh.name === this.selected ? 0x53351c : 0);
    }
    this.dirty = true;
  }

  setAngle(degrees: number): void {
    if (this.angle === degrees) return;
    this.angle = degrees;
    applyRouteAngle(this.wall, degrees);
    const focus = this.center.clone().applyQuaternion(this.wall.quaternion);
    this.camera.position.add(focus.clone().sub(this.controls.target));
    this.controls.target.copy(focus);
    const { minY, maxY } = this.route.bounds;
    this.grid.position.set(this.center.x, Math.min(0, minY * Math.cos(rad(degrees)), maxY * Math.cos(rad(degrees))) - .25, focus.z);
    if (this.view) this.setView(this.view);
    this.dirty = true;
  }

  syncHolds(volumes: readonly HoldVolume[]): void {
    this.rocks.traverse((object) => {
      if (!(object instanceof Mesh)) return;
      object.geometry.dispose();
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of materials) material.dispose();
    });
    this.rocks.clear();
    this.rayTargets.length = 1;
    const landmarks = routeLandmarks(this.route);
    for (const volume of volumes) {
      const { hold } = volume;
      const color = new Color(colors[hold.type]);
      const mesh = new Mesh(holdMeshGeometry(volume), [
        new MeshStandardMaterial({ color, roughness: .86, flatShading: true }),
        new MeshStandardMaterial({ color: color.clone().multiplyScalar(.53), roughness: .92, flatShading: true }),
      ]);
      mesh.name = hold.id;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.rocks.add(mesh);
      this.rayTargets.push(mesh);
      const p = hold.position;
      if (hold.type === 'Volume') {
        const trim = new Mesh(new BoxGeometry(hold.size.x * 1.28, .009, .003),
          new MeshBasicMaterial({ color: '#a6bcba' }));
        trim.position.set(p.x, p.y, p.z + .002);
        trim.rotation.z = rad(hold.rotationDeg);
        this.rocks.add(trim);
      }
      const mark = landmarks.get(hold.id);
      if (!mark) continue;
      const radius = Math.hypot(hold.size.x, hold.size.y) + .034;
      const halo = new Mesh(new RingGeometry(radius - .013, radius, 36),
        new MeshBasicMaterial({ color: markerColors[mark] }));
      halo.position.set(p.x, p.y, p.z + .012);
      this.rocks.add(halo);
    }
    this.highlight();
  }

  setView(view: RouteView): void {
    this.view = view;
    this.settingView = true;
    const { minX, maxX, minY, maxY } = this.route.bounds;
    const span = Math.max(maxX - minX, maxY - minY);
    const tan = Math.tan(rad(this.camera.fov / 2)) * Math.min(this.camera.aspect, 1);
    const distance = span * .62 / tan;
    const offset = new Vector3(...directions[view]).applyQuaternion(this.wall.quaternion).normalize();
    if (Math.abs(offset.y) > .999) offset.z += .035;
    const damping = this.controls.enableDamping;
    this.controls.enableDamping = false;
    this.controls.update();
    this.controls.minDistance = Math.min(1.35, span * .48);
    this.controls.maxDistance = Math.max(distance * 2.3, span * 3);
    this.camera.position.copy(this.controls.target).addScaledVector(offset, distance);
    this.controls.update();
    this.controls.enableDamping = damping;
    this.settingView = false;
    this.dirty = true;
  }

  render(): void {
    const canvas = this.renderer.domElement;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (width < 1 || height < 1) return;
    if (width !== this.width || height !== this.height) {
      this.width = width;
      this.height = height;
      this.camera.aspect = width / height;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(width, height, false);
      if (this.fitNeedsUpdate || this.view) this.setView(this.view ?? 'oblique');
      this.fitNeedsUpdate = false;
      this.dirty = true;
    }
    this.controls.update();
    if (!this.dirty) return;
    this.renderer.render(this.scene, this.camera);
    this.dirty = false;
  }
}
