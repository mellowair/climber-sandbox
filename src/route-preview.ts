import { hasContactSurface } from './contact-surfaces.ts';
import {
  AmbientLight, BasicShadowMap, BoxGeometry, BufferGeometry, Color, DataTexture, DirectionalLight, Float32BufferAttribute, GridHelper, Group, LinearFilter, LinearMipmapLinearFilter, PlaneGeometry, RepeatWrapping,
  LineBasicMaterial, LineLoop, LineSegments, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, PerspectiveCamera,
  Raycaster, RingGeometry, Scene, TOUCH, Vector2, Vector3, WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { contactOutlines, localPoint } from './holds.ts';
import { RESIN, resinDepthShade, resinNoise, resinNormals, resinRoughness, resinSeed } from './resin.ts';
import { rad, v } from './math.ts';
import type { Vec3 } from './math.ts';
import type { RouteData } from './model.ts';
import { fitPerspective, panelSurfaces, routeLandmarks, routePad, routeVertices, surface } from './route-geometry.ts';
import type { HoldVolume, Surface } from './route-geometry.ts';
import type { SegmentFrame } from './wall-segments.ts';
import { GYM_COLORS, HOLD_COLORS, gymFacets, gymMatSeams, gymPanelInlays, gymRasterSize, gymSceneryFocus, gymStructure } from './gym-environment.ts';
import { GYM_SUN, GYM_WALL_PALETTE, floorWindowLight, wallWindowLight } from './gym-light.ts';

export type RouteView = 'front' | 'side' | 'oblique';

const markerColors = { start: 0x9debb1, finish: 0xffce75 };
const directions: Record<RouteView, [number, number, number]> = {
  front: [0, -.07, 1], side: [-1, -.12, .19], oblique: [.86, .38, 1],
};
const space = ({ x, y, z }: Vec3) => new Vector3(x, y, z);
const panelBasis = (panel: SegmentFrame) => new Matrix4().makeBasis(space(panel.right), space(panel.up), space(panel.normal));

function surfaceMeshGeometry(surfaces: readonly Surface[], normalAt?: (face: Surface, point: Vec3) => Vec3): BufferGeometry {
  const vertices: number[] = [];
  const normals: number[] = [];
  const geometry = new BufferGeometry();
  const group = (kind: number) => {
    const start = vertices.length / 3;
    for (const face of surfaces) {
      if ((face.kind === 'top' ? 0 : 1) !== kind) continue;
      const [a, ...rest] = face.points;
      for (let i = 0; i < rest.length - 1; i++) {
        for (const p of [a, rest[i], rest[i + 1]]) {
          vertices.push(p.x, p.y, p.z);
          if (normalAt) { const n = normalAt(face, p); normals.push(n.x, n.y, n.z); }
        }
      }
    }
    geometry.addGroup(start, vertices.length / 3 - start, kind);
  };
  group(0); group(1);
  geometry.setAttribute('position', new Float32BufferAttribute(vertices, 3));
  if (normalAt) geometry.setAttribute('normal', new Float32BufferAttribute(normals, 3));
  else geometry.computeVertexNormals();
  return geometry;
}

export function holdMeshGeometry(volume: HoldVolume): BufferGeometry {
  const { surfaces, hold, panel } = volume;
  const geometry = surfaceMeshGeometry(surfaces, resinNormals(hold, surfaces));
  const position = geometry.getAttribute('position');
  const uv: number[] = [], color: number[] = [];
  const frontCount = geometry.groups[0].count;
  const seed = resinSeed(hold);
  const tileX = (seed & 255) / 256, tileY = ((seed >>> 8) & 255) / 256;
  for (let i = 0; i < position.count; i++) {
    const world = v(position.getX(i),position.getY(i),position.getZ(i));
    const point = panel?.local(world) ?? world;
    const xy = localPoint(hold,point);
    uv.push(tileX + (xy.x + point.z * .29) * 7, tileY + (xy.y + point.z * .37) * 7);
    const shade = i < frontCount ? resinDepthShade(hold, point.z) : 1;
    color.push(shade, shade, shade);
  }
  geometry.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  geometry.setAttribute('color', new Float32BufferAttribute(color, 3));
  return geometry;
}

const resinTextures = new Map<number, DataTexture>();
function resinTexture(seed: number): DataTexture {
  const variant = seed & 3;
  const cached = resinTextures.get(variant);
  if (cached) return cached;
  const size = 32, data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const index = y * size + x;
    const fine = resinNoise(427+variant,index), coarse = resinNoise(818+variant,(y>>2)*8+(x>>2));
    const light = Math.round(211 + 41 * fine + 14 * (coarse - .5));
    data.set([light,light,light,255], index*4);
  }
  const texture = new DataTexture(data,size,size);
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  resinTextures.set(variant, texture);
  return texture;
}

export function holdMaterials(volume: HoldVolume) {
  const { hold } = volume;
  const [edge, mid] = HOLD_COLORS[hold.type];
  const color = new Color(hold.color ?? mid);
  if (hold.onRoute === false) color.lerp(new Color(0xaaa298), .27).multiplyScalar(.82);
  const texture = resinTexture(resinSeed(hold));
  const properties = { map: texture, bumpMap: texture, bumpScale: .0017, metalness: RESIN.metalness, vertexColors: true };
  return [new MeshStandardMaterial({ ...properties, color, roughness: resinRoughness(hold) }),
    new MeshStandardMaterial({ ...properties, color: hold.color || hold.onRoute === false ? color.clone().multiplyScalar(.68) : edge,
      roughness: RESIN.sideRoughness })];
}

function windowLight(polygons: Vec3[][], opacity: number, normal = v(0, 1)) {
  const faces = polygons.map((points) => {
    const face = surface(points, 'top');
    return space(face.normal).dot(space(normal)) >= 0 ? face : surface([...points].reverse(), 'top');
  });
  return new Mesh(surfaceMeshGeometry(faces), new MeshBasicMaterial({ color: '#fff0c1', opacity, transparent: true,
    depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 }));
}

export function applyRouteAngle(object: Group, degrees: number): void {
  object.rotation.x = rad(degrees);
}

export class RoutePreview3D {
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly wall = new Group();
  private readonly rocks = new Group();
  private readonly slabs = new Group();
  private readonly patches = new Group();
  private readonly camera = new PerspectiveCamera(37, 1, .03, 65);
  private readonly controls: OrbitControls;
  private readonly grid: GridHelper;
  private readonly light = new DirectionalLight(0xffe6bb, 2.75);
  private readonly center = new Vector3();
  private readonly ray = new Raycaster();
  private readonly rayTargets: Mesh[] = [];
  private readonly rockTargets: Mesh[] = [];
  private selected: string | null = null;
  private dirty = true;
  private view: RouteView | null = 'oblique';
  private settingView = false;
  private angle = NaN;
  private panels: readonly SegmentFrame[] = [];
  private volumes: readonly HoldVolume[] = [];
  private fitNeedsUpdate = true;
  private pad?: Mesh;
  private padLight?: ReturnType<typeof windowLight>;
  private padSeams?: LineSegments<BufferGeometry, LineBasicMaterial>;
  private width = 0;
  private height = 0;
  private readonly route: RouteData;

  constructor(canvas: HTMLCanvasElement, route: RouteData, volumes: readonly HoldVolume[],
    onCustomView: () => void, onPick: (holdId: string | null) => void, panels: readonly SegmentFrame[] = []) {
    this.route = route;
    const context = canvas.getContext('webgl2', { alpha: false, antialias: false, powerPreference: 'low-power' });
    if (!context) throw new Error('WebGL 2 is unavailable');
    this.renderer = new WebGLRenderer({ canvas, context });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = BasicShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;
    this.scene.background = new Color(GYM_COLORS.room);
    this.scene.add(this.wall, new AmbientLight(0xb7d5df, .79), this.light, this.light.target);
    const fill = new DirectionalLight(0x9ec7d5, .53);
    fill.position.set(1.5, -2.5, 4);
    this.scene.add(fill);
    this.light.castShadow = true;
    this.light.shadow.mapSize.set(1024, 1024);
    this.light.shadow.bias = -.0003;
    this.light.shadow.normalBias = .012;
    const { minX, maxX, minY, maxY } = route.bounds;
    const shadowSpan = Math.max(maxX - minX, maxY - minY) * .95;
    this.light.shadow.camera.left = this.light.shadow.camera.bottom = -shadowSpan;
    this.light.shadow.camera.right = this.light.shadow.camera.top = shadowSpan;
    this.light.shadow.camera.updateProjectionMatrix();
    this.center.set((minX + maxX) / 2, (minY + maxY) / 2, 0);
    this.light.target.position.copy(this.center);
    this.light.position.copy(this.center).addScaledVector(space(GYM_SUN), 17);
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
    this.wall.add(this.slabs, this.rocks, this.patches);
    this.slabs.add(slab);
    const panelMaterial = new MeshStandardMaterial({ color: '#a09171', roughness: .9 });
    for (const x of [minX + (maxX - minX) / 3, maxX - (maxX - minX) / 3]) {
      const seam = new Mesh(new BoxGeometry(.008, maxY - minY, .002), panelMaterial);
      seam.position.set(x, this.center.y, .001);
      this.slabs.add(seam);
    }
    const gridSpan = Math.max(maxX - minX + 11, (maxY - minY) * 2.25);
    const floor = new Mesh(new PlaneGeometry(gridSpan * 2, gridSpan * 2), new MeshStandardMaterial({ color: GYM_COLORS.floor, roughness: .98 }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -.018;
    floor.receiveShadow = true;
    this.scene.add(floor);
    this.grid = new GridHelper(gridSpan, 18, 0xa9bab8, 0xb5c3c0);
    this.grid.material.transparent = true;
    this.grid.material.opacity = .20;
    this.scene.add(this.grid);
    if (panels.length) {
      this.scene.add(windowLight(floorWindowLight(route.bounds, -.015), .48));
      const structure = new Group();
      const geometry = new BoxGeometry(1, 1, 1);
      for (const { center, size, color, light } of gymStructure(route.bounds)) {
        const material = light ? new MeshBasicMaterial({ color }) : new MeshStandardMaterial({ color, roughness: .97 });
        const fixture = new Mesh(geometry, material);
        fixture.position.copy(space(center));
        fixture.scale.copy(space(size));
        fixture.receiveShadow = !light;
        structure.add(fixture);
      }
      const sceneryBatches = new Map<string, { color: string; castsShadow: boolean; faces: Surface[] }>();
      for (const { face, color, castsShadow = false } of gymFacets(route.bounds)) {
        const id = `${color}/${castsShadow}`;
        const batch = sceneryBatches.get(id) ?? { color, castsShadow, faces: [] };
        batch.faces.push(face);
        sceneryBatches.set(id, batch);
      }
      for (const { color, faces, castsShadow } of sceneryBatches.values()) {
        const facet = new Mesh(surfaceMeshGeometry(faces), new MeshStandardMaterial({ color, roughness: .97 }));
        facet.castShadow = castsShadow;
        facet.receiveShadow = true;
        structure.add(facet);
      }
      this.scene.add(structure);
    }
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
    if (panels.length) this.syncPanels(panels);
    else this.setAngle(route.wallAngle);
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
        const hit = this.ray.intersectObjects([...this.rayTargets, ...this.rockTargets], false)[0];
        this.selected = hit?.object.name || null;
        this.highlight();
        onPick(this.selected);
      }
      press = null;
    });
  }

  private highlight(): void {
    for (const mesh of this.rockTargets) {
      const materials = mesh.material as MeshStandardMaterial[];
      for (const material of materials) material.emissive.setHex(mesh.name === this.selected ? 0x53351c : 0);
    }
    for (const item of this.patches.children) if (item instanceof LineLoop) {
      item.geometry.dispose();
      (item.material as LineBasicMaterial).dispose();
    }
    this.patches.clear();
    const selected = this.volumes.find(({ id }) => id === this.selected);
    if (selected) for (const [limb, color] of [['leftHand', 0xffce75], ['leftFoot', 0x91d9ed]] as const) {
      if (!hasContactSurface(selected.hold, limb)) continue;
      for (const patch of contactOutlines(selected, limb)) {
        if (patch.length < 3) continue;
        const vertices = patch.map((p) => space(p).addScaledVector(space(selected.normal), .002));
        this.patches.add(new LineLoop(new BufferGeometry().setFromPoints(vertices), new LineBasicMaterial({ color })));
      }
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
    this.renderer.shadowMap.needsUpdate = true;
    this.dirty = true;
  }

  syncPanels(panels: readonly SegmentFrame[]): void {
    this.panels = panels;
    const materials = new Set<MeshStandardMaterial | MeshBasicMaterial>();
    this.slabs.traverse((object) => {
      if (!(object instanceof Mesh)) return;
      object.geometry.dispose();
      for (const material of (Array.isArray(object.material) ? object.material : [object.material])) materials.add(material);
    });
    materials.forEach((material) => material.dispose());
    this.slabs.clear();
    this.rayTargets.length = 0;
    for (const [i, panel] of panels.entries()) {
      const color = new Color(panel.segment.material?.color ?? GYM_WALL_PALETTE[i % GYM_WALL_PALETTE.length]);
      const slab = new Mesh(surfaceMeshGeometry(panelSurfaces(panel)), [
        new MeshStandardMaterial({ color, roughness: .9 }),
        new MeshStandardMaterial({ color: color.clone().multiplyScalar(.68), roughness: .95 }),
      ]);
      slab.receiveShadow = true;
      slab.castShadow = true;
      this.slabs.add(slab);
      this.rayTargets.push(slab);
      for (const { face, color } of gymPanelInlays(panel)) {
        const inlay = new Mesh(surfaceMeshGeometry([face]), new MeshStandardMaterial({ color, roughness: .96 }));
        inlay.receiveShadow = true;
        this.slabs.add(inlay);
      }
      this.slabs.add(windowLight(wallWindowLight(this.route.bounds, panel), .31, panel.normal));
    }
    if (this.pad) {
      this.scene.remove(this.pad);
      this.pad.geometry.dispose();
      (this.pad.material as MeshStandardMaterial).dispose();
    }
    if (this.padSeams) {
      this.scene.remove(this.padSeams);
      this.padSeams.geometry.dispose();
      this.padSeams.material.dispose();
      this.padSeams = undefined;
    }
    if (this.padLight) {
      this.scene.remove(this.padLight);
      this.padLight.geometry.dispose();
      this.padLight.material.dispose();
      this.padLight = undefined;
    }
    if (panels.length) {
      const { minX, maxX, minZ, maxZ, height } = routePad(panels[0], this.route.landingZone);
      this.pad = new Mesh(new BoxGeometry(maxX - minX, height, maxZ - minZ),
        new MeshStandardMaterial({ color: GYM_COLORS.pad, roughness: .98 }));
      this.pad.receiveShadow = true;
      this.pad.position.set((minX + maxX) / 2, height / 2, (minZ + maxZ) / 2);
      this.scene.add(this.pad);
      this.padLight = windowLight(floorWindowLight(this.route.bounds, height + .003, { minX, maxX, minZ, maxZ }), .42);
      this.scene.add(this.padLight);
      const seams = gymMatSeams({ minX, maxX, minZ, maxZ, height }).flat().map(point => space(point).add(new Vector3(0, .002, 0)));
      this.padSeams = new LineSegments(new BufferGeometry().setFromPoints(seams),
        new LineBasicMaterial({ color: '#adc2cb', transparent: true, opacity: .34, depthWrite: false }));
      this.scene.add(this.padSeams);
    }
    this.grid.position.y = -.012;
    this.renderer.shadowMap.needsUpdate = true;
    this.fitNeedsUpdate = true;
  }

  syncHolds(volumes: readonly HoldVolume[]): void {
    this.volumes = volumes;
    this.rocks.traverse((object) => {
      if (!(object instanceof Mesh)) return;
      object.geometry.dispose();
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of materials) material.dispose();
    });
    this.rocks.clear();
    this.rockTargets.length = 0;
    const landmarks = routeLandmarks(this.route);
    for (const volume of volumes) {
      const { hold } = volume;
      const mesh = new Mesh(holdMeshGeometry(volume), holdMaterials(volume));
      mesh.name = hold.id;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.rocks.add(mesh);
      this.rockTargets.push(mesh);
      const p = space(volume.point), normal = space(volume.normal);
      const basis = volume.panel ? panelBasis(volume.panel) : new Matrix4();
      const mark = landmarks.get(hold.id);
      if (!mark) continue;
      const radius = Math.hypot(hold.size.x, hold.size.y) + .025;
      const halo = new Mesh(new RingGeometry(radius - .014, radius, 32),
        new MeshBasicMaterial({ color: markerColors[mark] }));
      halo.position.copy(p).addScaledVector(normal, .012);
      halo.setRotationFromMatrix(basis);
      this.rocks.add(halo);
    }
    this.highlight();
    this.renderer.shadowMap.needsUpdate = true;
    this.fitNeedsUpdate = true;
  }

  setView(view: RouteView): void {
    this.view = view;
    this.settingView = true;
    const offset = new Vector3(...directions[view]).normalize();
    const points = routeVertices(this.panels, this.volumes, this.route).map((p) => space(p).applyQuaternion(this.wall.quaternion));
    if (this.panels.length) {
      const pad = routePad(this.panels[0], this.route.landingZone);
      for (const x of [pad.minX, pad.maxX]) for (const z of [pad.minZ, pad.maxZ]) points.push(space(v(x, pad.height, z)));
      if (view === 'oblique') points.push(...gymSceneryFocus(this.route.bounds).map(space));
    }
    const frame = () => fitPerspective(points, offset, this.camera.fov, this.camera.aspect);
    let fit = frame();
    const finish = this.volumes.find(({ id }) => id === this.route.top?.holdId);
    if (view === 'oblique' && finish?.panel && finish.normal.y < -.96
      && fit.center.y + offset.y * fit.distance > finish.panel.origin.y - .1) {
      // Keep the roof's finish visible as the viewport becomes narrower or the scenery gets taller.
      const ceiling = finish.panel.origin.y - .1;
      const [x, y, z] = directions.oblique;
      let low = 0, high = y;
      for (let step = 0; step < 8; step++) {
        const pitch = (low + high) / 2;
        offset.set(x, pitch, z).normalize();
        fit = frame();
        if (fit.center.y + offset.y * fit.distance > ceiling) high = pitch;
        else low = pitch;
      }
      offset.set(x, low, z).normalize();
      fit = frame();
    }
    if (fit.center.y + offset.y * fit.distance < .32) {
      offset.y = 0;
      offset.normalize();
      fit = frame();
    }
    const { center, distance } = fit;
    const damping = this.controls.enableDamping;
    this.controls.enableDamping = false;
    this.controls.update();
    this.controls.minDistance = 1.2;
    this.controls.maxDistance = Math.max(distance * 2.3, 12);
    this.controls.target.copy(space(center));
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
      const pixels = gymRasterSize(width, height);
      this.renderer.setSize(pixels.width, pixels.height, false);
      this.fitNeedsUpdate = true;
      this.dirty = true;
    }
    if (this.fitNeedsUpdate) {
      this.setView(this.view ?? 'oblique');
      this.fitNeedsUpdate = false;
    }
    this.controls.update();
    if (!this.dirty) return;
    this.renderer.render(this.scene, this.camera);
    this.dirty = false;
  }
}
