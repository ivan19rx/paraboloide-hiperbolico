"use client";

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { contour, fmt, rulingSegments, type Domain, type Fn, type Grid, type Quadric } from "@/lib/surface";

export interface ViewOptions {
  colorMode: "altura" | "solida";
  opacity: number;
  wireframe: boolean;
  contours: boolean;
  contourCount: number;
  projectContours: boolean;
  rulings: boolean;
  rulingCount: number;
  tangentPlane: boolean;
  sections: boolean;
  normal: boolean;
  axes: boolean;
  floorGrid: boolean;
  sectionPlane: boolean;
  sectionZ: number;
  autoRotate: boolean;
}

/** Eixo do paraboloide: qual variável fica isolada na equação. */
export type Axis = "x" | "y" | "z";

/**
 * A superfície é sempre calculada em coordenadas locais (u, v, w) com w = f(u, v)
 * e depois girada para que w fique no eixo escolhido:
 *   eixo Oz: (x, y, z) = (u, v, w)
 *   eixo Oy: (x, y, z) = (−u, w, v)   (u entra ao quadrado, então o sinal não muda a superfície)
 *   eixo Ox: (x, y, z) = (w, u, v)
 * As três matrizes são rotações (determinante +1), então a iluminação não se inverte.
 */
export function axisMatrix(axis: Axis): THREE.Matrix4 {
  const m = new THREE.Matrix4();
  if (axis === "y") m.set(-1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 1);
  else if (axis === "x") m.set(0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1);
  return m;
}

/** Converte um ponto local (u, v, w) para coordenadas reais (x, y, z). */
export function toWorld(axis: Axis, u: number, v: number, w: number): [number, number, number] {
  if (axis === "y") return [-u, w, v];
  if (axis === "x") return [w, u, v];
  return [u, v, w];
}

export interface PointInfo {
  x: number;
  y: number;
  z: number;
  fx: number;
  fy: number;
  fxx: number;
  fyy: number;
  fxy: number;
  K: number;
  H: number;
  pinned: boolean;
}

interface Props {
  f: Fn | null;
  grid: Grid | null;
  quadric: Quadric | null;
  /** planos de corte x = lx, y = ly, z = lz (curvas vermelha, verde e azul) */
  cuts?: { x: number; y: number; z: number; showPlanes: boolean };
  /** caixa fixa (x, y e |z| ≤ zClip) usada para enquadrar a câmera e desenhar os eixos */
  viewBox?: Domain;
  domain: Domain;
  zScale: number;
  zClip: number;
  options: ViewOptions;
  /** eixo do paraboloide (padrão: Oz) */
  axis?: Axis;
  /** cores das curvas de corte u = 0, v = 0 e w = nível */
  cutColors?: { u: number; v: number; w: number };
}

interface Ctx {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  /** grupo girado conforme o eixo escolhido (tudo menos os eixos) */
  content: THREE.Group;
  groups: {
    surface: THREE.Group;
    contours: THREE.Group;
    rulings: THREE.Group;
    axes: THREE.Group;
    section: THREE.Group;
    hover: THREE.Group;
    hoverCurves: THREE.Group;
    cuts: THREE.Group;
  };
  mesh: THREE.Mesh | null;
  marker: THREE.Mesh;
  plane: THREE.Mesh;
  planeOutline: THREE.LineLoop;
  arrow: THREE.ArrowHelper;
  size: { w: number; h: number };
}

// ---------- utilidades ----------

function disposeObject(obj: THREE.Object3D) {
  obj.traverse((o) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const anyO = o as any;
    anyO.geometry?.dispose?.();
    const m = anyO.material;
    const mats = Array.isArray(m) ? m : m ? [m] : [];
    for (const mat of mats) {
      mat.map?.dispose?.();
      mat.dispose?.();
    }
  });
}

function clearGroup(g: THREE.Group) {
  for (const c of [...g.children]) {
    g.remove(c);
    disposeObject(c);
  }
}

const STOPS: [number, [number, number, number]][] = [
  [-1, [0.13, 0.2, 0.62]],
  [-0.5, [0.24, 0.52, 0.95]],
  [0, [0.93, 0.94, 0.96]],
  [0.5, [0.98, 0.6, 0.24]],
  [1, [0.82, 0.16, 0.2]],
];

function colormap(t: number, out: THREE.Color) {
  t = Math.max(-1, Math.min(1, t));
  for (let k = 0; k < STOPS.length - 1; k++) {
    const [a, ca] = STOPS[k];
    const [b, cb] = STOPS[k + 1];
    if (t <= b) {
      const u = (t - a) / (b - a);
      out.setRGB(ca[0] + u * (cb[0] - ca[0]), ca[1] + u * (cb[1] - ca[1]), ca[2] + u * (cb[2] - ca[2]));
      return out;
    }
  }
  const last = STOPS[STOPS.length - 1][1];
  return out.setRGB(last[0], last[1], last[2]);
}

function fatSegments(
  positions: number[],
  color: number,
  width: number,
  size: { w: number; h: number },
  opacity = 1,
): LineSegments2 | null {
  if (positions.length < 6) return null;
  const geo = new LineSegmentsGeometry();
  geo.setPositions(positions);
  const mat = new LineMaterial({
    color,
    linewidth: width,
    transparent: opacity < 1,
    opacity,
    worldUnits: false,
  });
  mat.resolution.set(size.w, size.h);
  return new LineSegments2(geo, mat);
}

function polyToSegments(pts: number[]): number[] {
  const out: number[] = [];
  for (let k = 0; k + 5 < pts.length; k += 3) {
    out.push(pts[k], pts[k + 1], pts[k + 2], pts[k + 3], pts[k + 4], pts[k + 5]);
  }
  return out;
}

function makeLabel(text: string, color: string, scale: number) {
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const g = canvas.getContext("2d")!;
  g.font = "bold 84px ui-sans-serif, system-ui, sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillStyle = color;
  g.fillText(text, 64, 68);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  sprite.scale.set(scale, scale, 1);
  sprite.renderOrder = 10;
  return sprite;
}

function spanOf(d: Domain) {
  return Math.max(d.xmax - d.xmin, d.ymax - d.ymin);
}

function floorZ(grid: Grid | null, zScale: number, d: Domain) {
  const zmin = grid ? grid.zmin : 0;
  return Math.min(zmin * zScale, 0) - 0.06 * spanOf(d);
}

// ---------- cálculo do ponto sob o mouse ----------

function computePoint(f: Fn, d: Domain, x: number, y: number): Omit<PointInfo, "pinned"> | null {
  const z = f(x, y);
  if (!Number.isFinite(z)) return null;
  const span = spanOf(d);
  const h = 1e-4 * span;
  const h2 = 2e-3 * span;
  const fx = (f(x + h, y) - f(x - h, y)) / (2 * h);
  const fy = (f(x, y + h) - f(x, y - h)) / (2 * h);
  const fxx = (f(x + h2, y) - 2 * z + f(x - h2, y)) / (h2 * h2);
  const fyy = (f(x, y + h2) - 2 * z + f(x, y - h2)) / (h2 * h2);
  const fxy = (f(x + h2, y + h2) - f(x + h2, y - h2) - f(x - h2, y + h2) + f(x - h2, y - h2)) / (4 * h2 * h2);
  const w = 1 + fx * fx + fy * fy;
  const K = (fxx * fyy - fxy * fxy) / (w * w);
  const H = ((1 + fy * fy) * fxx - 2 * fx * fy * fxy + (1 + fx * fx) * fyy) / (2 * Math.pow(w, 1.5));
  return { x, y, z, fx, fy, fxx, fyy, fxy, K, H };
}

function classifyPoint(p: PointInfo): string {
  const grad = Math.hypot(p.fx, p.fy);
  const det = p.fxx * p.fyy - p.fxy * p.fxy;
  const tol = 1e-3;
  if (grad < tol) {
    if (det < -tol) return "Ponto crítico: ponto de SELA";
    if (det > tol) return p.fxx > 0 ? "Ponto crítico: mínimo local" : "Ponto crítico: máximo local";
    return "Ponto crítico degenerado";
  }
  if (p.K < -1e-6) return "Ponto hiperbólico (K < 0)";
  if (p.K > 1e-6) return "Ponto elíptico (K > 0)";
  return "Ponto parabólico / planar (K ≈ 0)";
}

// ---------- componente ----------

export default function SurfaceViewer(props: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const ctxRef = useRef<Ctx | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const hoverRef = useRef({ x: 0, y: 0, active: false, pinned: false });
  const pointerRef = useRef({ ndc: new THREE.Vector2(), dirty: false, downX: 0, downY: 0 });
  const [info, setInfo] = useState<PointInfo | null>(null);

  const { f, grid, quadric, domain, zScale, zClip, options, cuts, viewBox } = props;
  const axis: Axis = props.axis ?? "z";
  const cutColors = props.cutColors ?? { u: 0xd50000, v: 0x1b5e20, w: 0x1a3fd6 };

  /** Atualiza marcador, plano tangente, normal e cortes no ponto (x, y). */
  const updateHover = (x: number, y: number): PointInfo | null => {
    const ctx = ctxRef.current;
    const p = propsRef.current;
    if (!ctx || !p.f) return null;
    const pt = computePoint(p.f, p.domain, x, y);
    clearGroup(ctx.groups.hoverCurves);
    if (!pt || Math.abs(pt.z) > p.zClip) {
      ctx.groups.hover.visible = false;
      return null;
    }
    const zs = p.zScale;
    const span = spanOf(p.domain);
    ctx.groups.hover.visible = true;
    ctx.marker.position.set(x, y, pt.z * zs);
    ctx.marker.scale.setScalar(span * 0.014);

    // plano tangente
    const s = span * 0.17;
    const corners = [
      [-s, -s],
      [s, -s],
      [s, s],
      [-s, s],
    ];
    const posAttr = ctx.plane.geometry.getAttribute("position") as THREE.BufferAttribute;
    const outAttr = ctx.planeOutline.geometry.getAttribute("position") as THREE.BufferAttribute;
    corners.forEach(([dx, dy], k) => {
      const zc = (pt.z + pt.fx * dx + pt.fy * dy) * zs;
      posAttr.setXYZ(k, x + dx, y + dy, zc);
      outAttr.setXYZ(k, x + dx, y + dy, zc);
    });
    posAttr.needsUpdate = true;
    outAttr.needsUpdate = true;
    ctx.plane.geometry.computeBoundingSphere();
    ctx.planeOutline.geometry.computeBoundingSphere();
    ctx.plane.visible = p.options.tangentPlane;
    ctx.planeOutline.visible = p.options.tangentPlane;

    // vetor normal (em coordenadas de exibição)
    const n = new THREE.Vector3(-zs * pt.fx, -zs * pt.fy, 1).normalize();
    ctx.arrow.position.set(x, y, pt.z * zs);
    ctx.arrow.setDirection(n);
    ctx.arrow.setLength(span * 0.22, span * 0.045, span * 0.025);
    ctx.arrow.visible = p.options.normal;

    // cortes verticais y = y0 e x = x0 (parábolas no paraboloide hiperbólico)
    if (p.options.sections) {
      const N = 160;
      const cx: number[] = [];
      const cy: number[] = [];
      const clamp = (v: number) => Math.max(-p.zClip, Math.min(p.zClip, Number.isFinite(v) ? v : 0)) * zs;
      for (let k = 0; k <= N; k++) {
        const xx = p.domain.xmin + ((p.domain.xmax - p.domain.xmin) * k) / N;
        cx.push(xx, y, clamp(p.f(xx, y)));
        const yy = p.domain.ymin + ((p.domain.ymax - p.domain.ymin) * k) / N;
        cy.push(x, yy, clamp(p.f(x, yy)));
      }
      const lx = fatSegments(polyToSegments(cx), 0x22d3ee, 3, ctx.size);
      const ly = fatSegments(polyToSegments(cy), 0xe879f9, 3, ctx.size);
      if (lx) ctx.groups.hoverCurves.add(lx);
      if (ly) ctx.groups.hoverCurves.add(ly);
    }
    return { ...pt, pinned: hoverRef.current.pinned };
  };
  const updateHoverRef = useRef(updateHover);
  updateHoverRef.current = updateHover;

  // ---------- montagem da cena ----------
  useEffect(() => {
    const el = containerRef.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setClearColor(0xffffff);
    renderer.localClippingEnabled = true;
    el.appendChild(renderer.domElement);
    renderer.domElement.style.display = "block";

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1000);
    camera.up.set(0, 0, 1);
    camera.position.set(7, -8, 6);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.autoRotateSpeed = 1.2;

    scene.add(new THREE.AmbientLight(0xffffff, 1.1));
    const key = new THREE.DirectionalLight(0xffffff, 1.1);
    key.position.set(5, -4, 9);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xbcd0ff, 0.45);
    fill.position.set(-6, 5, -4);
    scene.add(fill);
    const hemi = new THREE.HemisphereLight(0xffffff, 0x8a7a50, 0.6);
    hemi.position.set(0, 0, 1);
    scene.add(hemi);

    const groups = {
      surface: new THREE.Group(),
      contours: new THREE.Group(),
      rulings: new THREE.Group(),
      axes: new THREE.Group(),
      section: new THREE.Group(),
      hover: new THREE.Group(),
      hoverCurves: new THREE.Group(),
      cuts: new THREE.Group(),
    };
    // os eixos ficam fixos; o resto entra no grupo que gira conforme o eixo escolhido
    const content = new THREE.Group();
    content.matrixAutoUpdate = false;
    scene.add(content);
    Object.entries(groups).forEach(([name, g]) => (name === "axes" ? scene.add(g) : content.add(g)));

    const marker = new THREE.Mesh(
      new THREE.SphereGeometry(1, 24, 16),
      new THREE.MeshStandardMaterial({ color: 0xfde047, emissive: 0x7a5c00, roughness: 0.3 }),
    );
    const planeGeo = new THREE.BufferGeometry();
    planeGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(12), 3));
    planeGeo.setIndex([0, 1, 2, 0, 2, 3]);
    const plane = new THREE.Mesh(
      planeGeo,
      new THREE.MeshBasicMaterial({
        color: 0xfde047,
        transparent: true,
        opacity: 0.28,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    const outlineGeo = new THREE.BufferGeometry();
    outlineGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(12), 3));
    const planeOutline = new THREE.LineLoop(outlineGeo, new THREE.LineBasicMaterial({ color: 0xfde047 }));
    const arrow = new THREE.ArrowHelper(new THREE.Vector3(0, 0, 1), new THREE.Vector3(), 1, 0x34d399);
    groups.hover.add(marker, plane, planeOutline, arrow);
    groups.hover.visible = false;

    const ctx: Ctx = {
      renderer,
      scene,
      camera,
      controls,
      content,
      groups,
      mesh: null,
      marker,
      plane,
      planeOutline,
      arrow,
      size: { w: 1, h: 1 },
    };
    ctxRef.current = ctx;

    // redimensionamento
    const resize = () => {
      const w = Math.max(1, el.clientWidth);
      const h = Math.max(1, el.clientHeight);
      ctx.size = { w, h };
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      scene.traverse((o) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const m = (o as any).material;
        if (m instanceof LineMaterial) m.resolution.set(w, h);
      });
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(el);

    // interação com o mouse
    const raycaster = new THREE.Raycaster();
    const canvas = renderer.domElement;
    const onMove = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      pointerRef.current.ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      pointerRef.current.dirty = true;
    };
    const hide = () => {
      hoverRef.current.active = false;
      groups.hover.visible = false;
      clearGroup(groups.hoverCurves);
      setInfo(null);
    };
    const onLeave = () => {
      if (!hoverRef.current.pinned) hide();
    };
    const onDown = (e: PointerEvent) => {
      pointerRef.current.downX = e.clientX;
      pointerRef.current.downY = e.clientY;
    };
    const onUp = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const moved = Math.hypot(e.clientX - pointerRef.current.downX, e.clientY - pointerRef.current.downY);
      if (moved > 5) return; // foi um arrasto (rotação)
      const hv = hoverRef.current;
      if (hv.pinned) {
        hv.pinned = false;
        onMove(e);
        setInfo((prev) => (prev ? { ...prev, pinned: false } : prev));
      } else if (hv.active) {
        hv.pinned = true;
        setInfo((prev) => (prev ? { ...prev, pinned: true } : prev));
      }
    };
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerleave", onLeave);
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointerup", onUp);

    const doRaycast = () => {
      if (hoverRef.current.pinned || !ctx.mesh) return;
      raycaster.setFromCamera(pointerRef.current.ndc, camera);
      const hits = raycaster.intersectObject(ctx.mesh, false);
      if (hits.length) {
        // ponto de impacto convertido para as coordenadas locais (u, v) da superfície
        const { x, y } = ctx.mesh.worldToLocal(hits[0].point.clone());
        const res = updateHoverRef.current(x, y);
        if (res) {
          hoverRef.current = { ...hoverRef.current, x, y, active: true };
          setInfo(res);
          canvas.style.cursor = "crosshair";
          return;
        }
      }
      canvas.style.cursor = "grab";
      if (hoverRef.current.active) hide();
    };

    let raf = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      controls.update();
      if (pointerRef.current.dirty) {
        pointerRef.current.dirty = false;
        doRaycast();
      }
      renderer.render(scene, camera);
    };
    loop();

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerleave", onLeave);
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointerup", onUp);
      controls.dispose();
      disposeObject(scene);
      renderer.dispose();
      el.removeChild(canvas);
      ctxRef.current = null;
    };
  }, []);

  // ---------- enquadra a câmera quando o domínio muda ----------
  const fitCamera = () => {
    const ctx = ctxRef.current;
    if (!ctx) return;
    const vb = propsRef.current.viewBox;
    const d = vb ?? propsRef.current.domain;
    const cx = (d.xmin + d.xmax) / 2;
    const cy = (d.ymin + d.ymax) / 2;
    const span = spanOf(d);
    const g = propsRef.current.grid;
    const zs = propsRef.current.zScale;
    const zc = propsRef.current.zClip;
    const zlo = vb ? -zc * zs : Math.min(0, Math.max(-zc, g?.zmin ?? 0) * zs);
    const zhi = vb ? zc * zs : Math.max(0, Math.min(zc, g?.zmax ?? 0) * zs);
    const cz = (zlo + zhi) / 2;
    // raio da esfera que envolve a superfície
    const r = Math.hypot((d.xmax - d.xmin) / 2, (d.ymax - d.ymin) / 2, (zhi - zlo) / 2, span * 0.1);
    const vfov = (ctx.camera.fov * Math.PI) / 180;
    const dist = ((vb ? 0.78 : 1) * r) / Math.sin(vfov / 2) / Math.min(1, ctx.camera.aspect);
    const dir = new THREE.Vector3(1.05, -1.3, 0.85).normalize();
    ctx.controls.target.set(cx, cy, cz);
    ctx.camera.position.set(cx + dir.x * dist, cy + dir.y * dist, cz + dir.z * dist);
    ctx.camera.near = span / 500;
    ctx.camera.far = span * 100;
    ctx.camera.updateProjectionMatrix();
    ctx.controls.update();
  };
  const fitBox = props.viewBox ?? domain;
  useEffect(fitCamera, [fitBox.xmin, fitBox.xmax, fitBox.ymin, fitBox.ymax]);

  // ---------- superfície ----------
  useEffect(() => {
    const ctx = ctxRef.current;
    if (!ctx) return;
    clearGroup(ctx.groups.surface);
    ctx.mesh = null;
    if (!grid) return;
    const { nx, ny, xs, ys, z } = grid;
    const pos = new Float32Array(nx * ny * 3);
    const col = new Float32Array(nx * ny * 3);
    const M = Math.max(Math.abs(grid.zmin), Math.abs(grid.zmax)) || 1;
    const c = new THREE.Color();
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const k = j * nx + i;
        const v = Number.isNaN(z[k]) ? 0 : z[k];
        pos[3 * k] = xs[i];
        pos[3 * k + 1] = ys[j];
        pos[3 * k + 2] = v * zScale;
        colormap(v / M, c);
        col[3 * k] = c.r;
        col[3 * k + 1] = c.g;
        col[3 * k + 2] = c.b;
      }
    }
    const idx: number[] = [];
    for (let j = 0; j < ny - 1; j++) {
      for (let i = 0; i < nx - 1; i++) {
        const a = j * nx + i;
        const b = a + 1;
        const cc = a + nx + 1;
        const d = a + nx;
        if (Number.isNaN(z[a]) || Number.isNaN(z[b]) || Number.isNaN(z[cc]) || Number.isNaN(z[d])) continue;
        idx.push(a, b, cc, a, cc, d);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
    geo.setIndex(new THREE.BufferAttribute(new Uint32Array(idx), 1));
    geo.computeVertexNormals();
    const solid = options.colorMode === "solida";
    // recorte suave da superfície em |z| ≤ zClip (feito pela GPU, sem bordas serrilhadas)
    const zc = zClip * zScale;
    const clip = [new THREE.Plane(new THREE.Vector3(0, 0, -1), zc), new THREE.Plane(new THREE.Vector3(0, 0, 1), zc)];
    const mat = new THREE.MeshStandardMaterial({
      color: solid ? 0xf0c419 : 0xffffff,
      vertexColors: !solid,
      side: THREE.DoubleSide,
      roughness: 0.55,
      metalness: 0.05,
      transparent: options.opacity < 1,
      opacity: options.opacity,
      depthWrite: options.opacity >= 1,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
      clippingPlanes: clip,
    });
    const mesh = new THREE.Mesh(geo, mat);
    ctx.groups.surface.add(mesh);
    ctx.mesh = mesh;

    if (options.wireframe) {
      const step = Math.max(1, Math.round((nx - 1) / 30));
      const lines: number[] = [];
      const push = (k1: number, k2: number) => {
        if (Number.isNaN(z[k1]) || Number.isNaN(z[k2])) return;
        lines.push(pos[3 * k1], pos[3 * k1 + 1], pos[3 * k1 + 2], pos[3 * k2], pos[3 * k2 + 1], pos[3 * k2 + 2]);
      };
      for (let j = 0; j < ny; j += step) for (let i = 0; i < nx - 1; i++) push(j * nx + i, j * nx + i + 1);
      for (let i = 0; i < nx; i += step) for (let j = 0; j < ny - 1; j++) push(j * nx + i, (j + 1) * nx + i);
      const lg = new THREE.BufferGeometry();
      lg.setAttribute("position", new THREE.Float32BufferAttribute(lines, 3));
      ctx.groups.surface.add(
        new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0x0b1020, transparent: true, opacity: 0.35, clippingPlanes: clip })),
      );
    }
  }, [grid, zScale, zClip, options.colorMode, options.wireframe, options.opacity]);

  // ---------- curvas de nível ----------
  useEffect(() => {
    const ctx = ctxRef.current;
    if (!ctx) return;
    clearGroup(ctx.groups.contours);
    if (!grid || !options.contours || grid.zmax - grid.zmin < 1e-9) return;
    const N = options.contourCount;
    const onSurf: number[] = [];
    const onFloor: number[] = [];
    const floorCol: number[] = [];
    const fz = floorZ(grid, zScale, domain);
    const M = Math.max(Math.abs(grid.zmin), Math.abs(grid.zmax)) || 1;
    const c = new THREE.Color();
    for (let k = 1; k <= N; k++) {
      const level = grid.zmin + ((grid.zmax - grid.zmin) * k) / (N + 1);
      const segs = contour(grid, level);
      colormap(level / M, c);
      for (let s = 0; s < segs.length; s += 2) {
        onSurf.push(segs[s], segs[s + 1], level * zScale);
        onFloor.push(segs[s], segs[s + 1], fz);
        floorCol.push(c.r, c.g, c.b);
      }
    }
    if (onSurf.length) {
      const g1 = new THREE.BufferGeometry();
      g1.setAttribute("position", new THREE.Float32BufferAttribute(onSurf, 3));
      ctx.groups.contours.add(
        new THREE.LineSegments(g1, new THREE.LineBasicMaterial({ color: 0x0f172a, transparent: true, opacity: 0.75 })),
      );
      if (options.projectContours) {
        const g2 = new THREE.BufferGeometry();
        g2.setAttribute("position", new THREE.Float32BufferAttribute(onFloor, 3));
        g2.setAttribute("color", new THREE.Float32BufferAttribute(floorCol, 3));
        ctx.groups.contours.add(new THREE.LineSegments(g2, new THREE.LineBasicMaterial({ vertexColors: true })));
      }
    }
  }, [grid, zScale, domain, options.contours, options.contourCount, options.projectContours]);

  // ---------- retas geratrizes ----------
  useEffect(() => {
    const ctx = ctxRef.current;
    if (!ctx) return;
    clearGroup(ctx.groups.rulings);
    if (!f || !options.rulings || !quadric || quadric.kind !== "hiperbolico") return;
    const fams = rulingSegments(quadric, f, domain, options.rulingCount, zClip);
    const colors = [0xfbbf24, 0x4ade80];
    fams.forEach((seg, k) => {
      const scaled = seg.map((v, i) => (i % 3 === 2 ? v * zScale : v));
      const l = fatSegments(scaled, colors[k], 2.2, ctx.size);
      if (l) ctx.groups.rulings.add(l);
    });
  }, [f, quadric, domain, zScale, zClip, options.rulings, options.rulingCount]);

  // ---------- eixos e grade ----------
  useEffect(() => {
    const ctx = ctxRef.current;
    if (!ctx) return;
    clearGroup(ctx.groups.axes);
    const span = spanOf(domain);
    const pad = span * 0.12;
    const ls = span * 0.07;
    if (options.floorGrid) {
      const cx = (domain.xmin + domain.xmax) / 2;
      const cy = (domain.ymin + domain.ymax) / 2;
      const gh = new THREE.GridHelper(span, 12, 0x334155, 0x1e293b);
      gh.rotation.x = Math.PI / 2;
      gh.position.set(cx, cy, floorZ(grid, zScale, domain) - 1e-3 * span);
      ctx.groups.axes.add(gh);
    }
    if (options.axes && viewBox) {
      // eixos no estilo GeoGebra: atravessam a origem, com marcas e números inteiros
      const vb = viewBox;
      const ext = 1.25;
      const tick = span * 0.012;
      const numScale = span * 0.07;
      const axis = (
        dir: THREE.Vector3,
        side: THREE.Vector3,
        lo: number,
        hi: number,
        color: number,
        css: string,
        label: string,
        scale: number,
      ) => {
        const a = dir.clone().multiplyScalar(lo * ext);
        const bpt = dir.clone().multiplyScalar(hi * ext);
        const segs: number[] = [a.x, a.y, a.z, bpt.x, bpt.y, bpt.z];
        for (let k = Math.ceil(lo * ext); k <= Math.floor(hi * ext); k++) {
          if (k === 0) continue;
          const p = dir.clone().multiplyScalar(k * scale);
          segs.push(p.x - side.x * tick, p.y - side.y * tick, p.z - side.z * tick, p.x + side.x * tick, p.y + side.y * tick, p.z + side.z * tick);
          const s = makeLabel(String(k), css, numScale);
          s.position.copy(p).addScaledVector(side, tick * 3.5);
          ctx.groups.axes.add(s);
        }
        const l = fatSegments(segs, color, 2, ctx.size);
        if (l) ctx.groups.axes.add(l);
        const head = new THREE.Mesh(
          new THREE.ConeGeometry(span * 0.012, span * 0.04, 16),
          new THREE.MeshBasicMaterial({ color }),
        );
        head.position.copy(bpt);
        head.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
        ctx.groups.axes.add(head);
        const name = makeLabel(label, css, numScale * 1.3);
        name.position.copy(bpt).addScaledVector(dir, span * 0.05);
        ctx.groups.axes.add(name);
      };
      const X = new THREE.Vector3(1, 0, 0);
      const Y = new THREE.Vector3(0, 1, 0);
      const Z = new THREE.Vector3(0, 0, 1);
      axis(X, Y, vb.xmin, vb.xmax, 0xd32f2f, "#c62828", "x", 1);
      axis(Y, X, vb.ymin, vb.ymax, 0x2e7d32, "#2e7d32", "y", 1);
      // eixo z: números em unidades reais (a escala vertical é aplicada na posição)
      const zDir = Z.clone().multiplyScalar(zScale);
      const zl = -zClip;
      const zh = zClip;
      const segs: number[] = [0, 0, zl * ext * zScale, 0, 0, zh * ext * zScale];
      for (let k = Math.ceil(zl * ext); k <= Math.floor(zh * ext); k++) {
        if (k === 0) continue;
        const p = zDir.clone().multiplyScalar(k);
        segs.push(p.x - tick, p.y, p.z, p.x + tick, p.y, p.z);
        const s = makeLabel(String(k), "#1565c0", numScale);
        s.position.copy(p).add(new THREE.Vector3(tick * 3.5, 0, 0));
        ctx.groups.axes.add(s);
      }
      const zl2 = fatSegments(segs, 0x1565c0, 2, ctx.size);
      if (zl2) ctx.groups.axes.add(zl2);
      const zTop = new THREE.Vector3(0, 0, zh * ext * zScale);
      const head = new THREE.Mesh(new THREE.ConeGeometry(span * 0.012, span * 0.04, 16), new THREE.MeshBasicMaterial({ color: 0x1565c0 }));
      head.position.copy(zTop);
      head.rotation.x = Math.PI / 2;
      ctx.groups.axes.add(head);
      const zn = makeLabel("z", "#1565c0", numScale * 1.3);
      zn.position.copy(zTop).add(new THREE.Vector3(0, 0, span * 0.05));
      ctx.groups.axes.add(zn);
    } else if (options.axes) {
      const zTop = Math.max(Math.min(zClip, grid?.zmax ?? 1) * zScale, span * 0.3) + pad;
      const zBot = Math.min(Math.max(-zClip, grid?.zmin ?? -1) * zScale, 0) - pad * 0.3;
      const mk = (from: THREE.Vector3, to: THREE.Vector3, color: number, label: string, css: string) => {
        const dir = to.clone().sub(from);
        const len = dir.length();
        const a = new THREE.ArrowHelper(dir.normalize(), from, len, color, span * 0.04, span * 0.022);
        ctx.groups.axes.add(a);
        const s = makeLabel(label, css, ls);
        s.position.copy(to).addScaledVector(dir, ls * 0.6);
        ctx.groups.axes.add(s);
      };
      mk(new THREE.Vector3(Math.min(domain.xmin, 0) - pad * 0.3, 0, 0), new THREE.Vector3(Math.max(domain.xmax, 0) + pad, 0, 0), 0xef4444, "x", "#f87171");
      mk(new THREE.Vector3(0, Math.min(domain.ymin, 0) - pad * 0.3, 0), new THREE.Vector3(0, Math.max(domain.ymax, 0) + pad, 0), 0x22c55e, "y", "#4ade80");
      mk(new THREE.Vector3(0, 0, zBot), new THREE.Vector3(0, 0, zTop), 0x3b82f6, "z", "#60a5fa");
    }
  }, [grid, domain, viewBox, zScale, zClip, options.axes, options.floorGrid]);

  // ---------- planos x = lx, y = ly, z = lz e suas curvas de interseção ----------
  useEffect(() => {
    const ctx = ctxRef.current;
    if (!ctx) return;
    clearGroup(ctx.groups.cuts);
    if (!cuts || !f || !grid) return;
    const { xmin, xmax, ymin, ymax } = domain;
    const zlo = -zClip * zScale;
    const zhi = zClip * zScale;
    const N = 240;
    const RED = cutColors.u;
    const GREEN = cutColors.v;
    const BLUE = cutColors.w;

    // curva sobre a superfície; quebra onde |z| passa do limite ou sai do domínio de definição
    const curve = (pt: (s: number) => [number, number]) => {
      const segs: number[] = [];
      let prev: number[] | null = null;
      for (let k = 0; k <= N; k++) {
        const [x, y] = pt(k / N);
        const z = f(x, y);
        const cur = Number.isFinite(z) && Math.abs(z) <= zClip ? [x, y, z * zScale] : null;
        if (prev && cur) segs.push(...prev, ...cur);
        prev = cur;
      }
      return segs;
    };
    const addPlane = (geo: THREE.BufferGeometry, color: number) => {
      if (!cuts.showPlanes) return;
      const m = new THREE.Mesh(
        geo,
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.12, side: THREE.DoubleSide, depthWrite: false }),
      );
      ctx.groups.cuts.add(m);
    };
    const quad = (pts: number[][]) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(pts.flat(), 3));
      g.setIndex([0, 1, 2, 0, 2, 3]);
      return g;
    };

    // plano x = lx → parábola (vermelha)
    if (cuts.x >= xmin && cuts.x <= xmax) {
      const l = fatSegments(curve((s) => [cuts.x, ymin + s * (ymax - ymin)]), RED, 5, ctx.size);
      if (l) ctx.groups.cuts.add(l);
      addPlane(quad([[cuts.x, ymin, zlo], [cuts.x, ymax, zlo], [cuts.x, ymax, zhi], [cuts.x, ymin, zhi]]), RED);
    }
    // plano y = ly → parábola (verde)
    if (cuts.y >= ymin && cuts.y <= ymax) {
      const l = fatSegments(curve((s) => [xmin + s * (xmax - xmin), cuts.y]), GREEN, 5, ctx.size);
      if (l) ctx.groups.cuts.add(l);
      addPlane(quad([[xmin, cuts.y, zlo], [xmax, cuts.y, zlo], [xmax, cuts.y, zhi], [xmin, cuts.y, zhi]]), GREEN);
    }
    // plano z = lz → hipérbole (azul)
    {
      const segs = contour(grid, cuts.z);
      const zz = cuts.z * zScale;
      const pts: number[] = [];
      for (let s = 0; s < segs.length; s += 4) pts.push(segs[s], segs[s + 1], zz, segs[s + 2], segs[s + 3], zz);
      const l = fatSegments(pts, BLUE, 5, ctx.size);
      if (l) ctx.groups.cuts.add(l);
      addPlane(quad([[xmin, ymin, zz], [xmax, ymin, zz], [xmax, ymax, zz], [xmin, ymax, zz]]), BLUE);
    }
  }, [cuts?.x, cuts?.y, cuts?.z, cuts?.showPlanes, f, grid, domain, zScale, zClip, cutColors.u, cutColors.v, cutColors.w]);

  // ---------- gira a superfície para o eixo escolhido ----------
  useEffect(() => {
    const ctx = ctxRef.current;
    if (!ctx) return;
    ctx.content.matrix.copy(axisMatrix(axis));
    ctx.content.matrixWorldNeedsUpdate = true;
  }, [axis]);

  // ---------- plano de corte horizontal z = k ----------
  useEffect(() => {
    const ctx = ctxRef.current;
    if (!ctx) return;
    clearGroup(ctx.groups.section);
    if (!grid || !options.sectionPlane) return;
    const k = options.sectionZ;
    const w = domain.xmax - domain.xmin;
    const h = domain.ymax - domain.ymin;
    const pl = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ color: 0xfacc15, transparent: true, opacity: 0.14, side: THREE.DoubleSide, depthWrite: false }),
    );
    pl.position.set((domain.xmin + domain.xmax) / 2, (domain.ymin + domain.ymax) / 2, k * zScale);
    ctx.groups.section.add(pl);
    const segs = contour(grid, k);
    const pts: number[] = [];
    for (let s = 0; s < segs.length; s += 4) {
      pts.push(segs[s], segs[s + 1], k * zScale, segs[s + 2], segs[s + 3], k * zScale);
    }
    const l = fatSegments(pts, 0xfacc15, 3.5, ctx.size);
    if (l) ctx.groups.section.add(l);
  }, [grid, domain, zScale, options.sectionPlane, options.sectionZ]);

  // ---------- recalcula ponto em foco quando a superfície muda ----------
  useEffect(() => {
    const hv = hoverRef.current;
    if (!hv.active) return;
    const res = updateHover(hv.x, hv.y);
    if (res) setInfo(res);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [f, grid, zScale, zClip, options.tangentPlane, options.sections, options.normal]);

  useEffect(() => {
    if (ctxRef.current) ctxRef.current.controls.autoRotate = options.autoRotate;
  }, [options.autoRotate]);

  const unpin = () => {
    hoverRef.current.pinned = false;
    hoverRef.current.active = false;
    const ctx = ctxRef.current;
    if (ctx) {
      ctx.groups.hover.visible = false;
      clearGroup(ctx.groups.hoverCurves);
    }
    setInfo(null);
  };

  return (
    <div className="viewer">
      <div ref={containerRef} className="viewer-canvas" />

      <div className="viewer-help">
        <span><b>Arrastar</b> girar</span>
        <span><b>Scroll</b> zoom</span>
        <span><b>Botão direito</b> mover</span>
        <span><b>Clique</b> fixar ponto</span>
        <button onClick={fitCamera}>Recentralizar</button>
      </div>

      {info && (
        <div className="point-panel">
          <div className="point-head">
            <strong>{info.pinned ? "📌 Ponto fixado" : "Ponto sob o mouse"}</strong>
            {info.pinned && <button onClick={unpin}>soltar</button>}
          </div>
          <div className="point-xyz">
            {(() => {
              const [wx, wy, wz] = toWorld(axis, info.x, info.y, info.z);
              return (
                <>
                  <span>x = <b>{fmt(wx, 2)}</b></span>
                  <span>y = <b>{fmt(wy, 2)}</b></span>
                  <span>z = <b>{fmt(wz, 2)}</b></span>
                </>
              );
            })()}
          </div>
          {!info.pinned && <div className="muted">Clique para fixar este ponto</div>}
        </div>
      )}
    </div>
  );
}
