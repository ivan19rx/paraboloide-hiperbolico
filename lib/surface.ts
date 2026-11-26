import { compile, parse } from "mathjs";

export type Fn = (x: number, y: number) => number;

export interface Domain {
  xmin: number;
  xmax: number;
  ymin: number;
  ymax: number;
}

export interface Grid {
  nx: number;
  ny: number;
  xs: Float64Array;
  ys: Float64Array;
  /** valores de z indexados por j * nx + i (NaN = indefinido) */
  z: Float64Array;
  zmin: number;
  zmax: number;
}

export type QuadricKind = "hiperbolico" | "eliptico" | "cilindro" | "plano";

export interface Quadric {
  A: number; // x²
  B: number; // xy
  C: number; // y²
  D: number; // x
  E: number; // y
  F: number; // constante
  kind: QuadricKind;
  discriminant: number; // B² − 4AC
  critical: { x: number; y: number; z: number } | null;
  /** direções assintóticas (retas geratrizes) no plano xy */
  directions: [number, number][];
}

const RESERVED = new Set([
  "x", "y", "e", "E", "pi", "PI", "i", "Infinity", "NaN", "tau", "phi", "true", "false", "null",
]);

export function normalizeExpr(src: string): string {
  return src.trim().replace(/^z\s*=\s*/i, "").replace(/\*\*/g, "^");
}

export type ExprAnalysis = { ok: true; params: string[] } | { ok: false; error: string };

/** Faz o parse da expressão e descobre os parâmetros (símbolos que não são x, y ou constantes). */
export function analyzeExpression(src: string): ExprAnalysis {
  const text = normalizeExpr(src);
  if (!text) return { ok: false, error: "Digite uma expressão para z." };
  try {
    const node = parse(text);
    const params = new Set<string>();
    let usesZ = false;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    node.traverse((n: any, path: string, parent: any) => {
      if (!n.isSymbolNode) return;
      if (parent && parent.isFunctionNode && path === "fn") return; // nome de função (sin, cos...)
      if (n.name === "z") {
        usesZ = true;
        return;
      }
      if (!RESERVED.has(n.name)) params.add(n.name);
    });
    if (usesZ) {
      return { ok: false, error: "Use a forma explícita z = f(x, y): a expressão não pode conter z." };
    }
    return { ok: true, params: [...params].sort() };
  } catch (e) {
    return { ok: false, error: traduzErro((e as Error).message) };
  }
}

function traduzErro(msg: string): string {
  return msg
    .replace(/^Undefined symbol (.+)$/, "Símbolo indefinido: $1")
    .replace(/^Undefined function (.+)$/, "Função desconhecida: $1")
    .replace(/Unexpected end of expression/, "Expressão incompleta")
    .replace(/Unexpected operator/, "Operador inesperado")
    .replace(/Parenthesis \) expected/, "Falta fechar parênteses")
    .replace(/Value expected/, "Valor esperado");
}

export function makeFunction(
  src: string,
  params: Record<string, number>,
): { f: Fn } | { error: string } {
  try {
    const code = compile(normalizeExpr(src));
    const scope: Record<string, number> = { ...params, x: 0, y: 0 };
    const f: Fn = (x, y) => {
      scope.x = x;
      scope.y = y;
      try {
        const v = code.evaluate(scope);
        if (typeof v === "number") return v;
        // números complexos com parte imaginária nula (ex.: sqrt de negativo → NaN)
        if (v && typeof v.re === "number" && Math.abs(v.im) < 1e-12) return v.re;
        return NaN;
      } catch {
        return NaN;
      }
    };
    // validação: avalia uma vez fora do try interno para detectar símbolos indefinidos
    scope.x = 0.37;
    scope.y = -0.21;
    code.evaluate(scope);
    return { f };
  } catch (e) {
    return { error: traduzErro((e as Error).message) };
  }
}

/** cut = true: pontos com |z| > zClip são removidos (superfície recortada) em vez de achatados. */
export function buildGrid(f: Fn, d: Domain, res: number, zClip: number, cut = false): Grid {
  const nx = res + 1;
  const ny = res + 1;
  const xs = new Float64Array(nx);
  const ys = new Float64Array(ny);
  for (let i = 0; i < nx; i++) xs[i] = d.xmin + ((d.xmax - d.xmin) * i) / res;
  for (let j = 0; j < ny; j++) ys[j] = d.ymin + ((d.ymax - d.ymin) * j) / res;
  const z = new Float64Array(nx * ny);
  let zmin = Infinity;
  let zmax = -Infinity;
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      let v = f(xs[i], ys[j]);
      if (cut && !(Math.abs(v) <= zClip)) v = NaN;
      else if (v === Infinity) v = zClip;
      else if (v === -Infinity) v = -zClip;
      else if (Number.isFinite(v)) v = Math.max(-zClip, Math.min(zClip, v));
      else v = NaN;
      z[j * nx + i] = v;
      if (!Number.isNaN(v)) {
        if (v < zmin) zmin = v;
        if (v > zmax) zmax = v;
      }
    }
  }
  if (!Number.isFinite(zmin)) {
    zmin = 0;
    zmax = 0;
  }
  return { nx, ny, xs, ys, z, zmin, zmax };
}

/** Marching squares: retorna segmentos [x1, y1, x2, y2, ...] da curva de nível f = level. */
export function contour(g: Grid, level: number): number[] {
  const out: number[] = [];
  const { nx, ny, xs, ys, z } = g;
  const px = [0, 0, 0, 0];
  const py = [0, 0, 0, 0];
  for (let j = 0; j < ny - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const v0 = z[j * nx + i];
      const v1 = z[j * nx + i + 1];
      const v2 = z[(j + 1) * nx + i + 1];
      const v3 = z[(j + 1) * nx + i];
      if (Number.isNaN(v0) || Number.isNaN(v1) || Number.isNaN(v2) || Number.isNaN(v3)) continue;
      const s0 = v0 >= level;
      const s1 = v1 >= level;
      const s2 = v2 >= level;
      const s3 = v3 >= level;
      if (s0 === s1 && s1 === s2 && s2 === s3) continue;
      const x0 = xs[i];
      const x1 = xs[i + 1];
      const y0 = ys[j];
      const y1 = ys[j + 1];
      const has = [false, false, false, false];
      if (s0 !== s1) {
        const t = (level - v0) / (v1 - v0);
        px[0] = x0 + t * (x1 - x0);
        py[0] = y0;
        has[0] = true;
      }
      if (s1 !== s2) {
        const t = (level - v1) / (v2 - v1);
        px[1] = x1;
        py[1] = y0 + t * (y1 - y0);
        has[1] = true;
      }
      if (s2 !== s3) {
        const t = (level - v3) / (v2 - v3);
        px[2] = x0 + t * (x1 - x0);
        py[2] = y1;
        has[2] = true;
      }
      if (s3 !== s0) {
        const t = (level - v0) / (v3 - v0);
        px[3] = x0;
        py[3] = y0 + t * (y1 - y0);
        has[3] = true;
      }
      const idx: number[] = [];
      for (let k = 0; k < 4; k++) if (has[k]) idx.push(k);
      if (idx.length === 2) {
        out.push(px[idx[0]], py[idx[0]], px[idx[1]], py[idx[1]]);
      } else if (idx.length === 4) {
        // caso de sela: decide pelo valor no centro da célula
        const center = (v0 + v1 + v2 + v3) / 4 >= level;
        if (center === s0) {
          out.push(px[0], py[0], px[1], py[1], px[2], py[2], px[3], py[3]);
        } else {
          out.push(px[3], py[3], px[0], py[0], px[1], py[1], px[2], py[2]);
        }
      }
    }
  }
  return out;
}

/** Ajusta f a uma quádrica z = Ax² + Bxy + Cy² + Dx + Ey + F e verifica se o ajuste é exato. */
export function analyzeQuadric(f: Fn, d: Domain): Quadric | null {
  const span = Math.max(d.xmax - d.xmin, d.ymax - d.ymin);
  const h = Math.max(span * 0.2, 1e-3);
  const F = f(0, 0);
  const fxp = f(h, 0);
  const fxm = f(-h, 0);
  const fyp = f(0, h);
  const fym = f(0, -h);
  const A = (fxp - 2 * F + fxm) / (2 * h * h);
  const C = (fyp - 2 * F + fym) / (2 * h * h);
  const D = (fxp - fxm) / (2 * h);
  const E = (fyp - fym) / (2 * h);
  const B = (f(h, h) - f(h, -h) - f(-h, h) + f(-h, -h)) / (4 * h * h);
  const coefs = [A, B, C, D, E, F];
  if (!coefs.every(Number.isFinite)) return null;

  const q = (x: number, y: number) => A * x * x + B * x * y + C * y * y + D * x + E * y + F;
  // pontos pseudo-aleatórios determinísticos para verificação
  let seed = 12345;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  for (let k = 0; k < 30; k++) {
    const x = d.xmin + rnd() * (d.xmax - d.xmin);
    const y = d.ymin + rnd() * (d.ymax - d.ymin);
    const fv = f(x, y);
    const qv = q(x, y);
    if (!Number.isFinite(fv)) return null;
    if (Math.abs(fv - qv) > 1e-7 * (1 + Math.abs(fv) + Math.abs(qv))) return null;
  }

  const s = Math.abs(A) + Math.abs(B) + Math.abs(C);
  const disc = B * B - 4 * A * C;
  let kind: QuadricKind;
  if (s < 1e-10) kind = "plano";
  else if (disc > 1e-9 * s * s) kind = "hiperbolico";
  else if (disc < -1e-9 * s * s) kind = "eliptico";
  else kind = "cilindro";

  let critical: Quadric["critical"] = null;
  if (kind === "hiperbolico" || kind === "eliptico") {
    const det = 4 * A * C - B * B;
    const x = (-2 * C * D + B * E) / det;
    const y = (-2 * A * E + B * D) / det;
    critical = { x, y, z: q(x, y) };
  }

  const directions: [number, number][] = [];
  if (kind === "hiperbolico") {
    const sq = Math.sqrt(disc);
    if (Math.abs(A) > 1e-12 * s) {
      directions.push([(-B + sq) / (2 * A), 1], [(-B - sq) / (2 * A), 1]);
    } else {
      directions.push([1, 0], [C, -B]);
    }
    for (const dir of directions) {
      const n = Math.hypot(dir[0], dir[1]);
      dir[0] /= n;
      dir[1] /= n;
    }
  }

  return { A, B, C, D, E, F, kind, discriminant: disc, critical, directions };
}

/**
 * Retas geratrizes de um paraboloide hiperbólico. Retorna duas famílias,
 * cada uma como lista plana [x1, y1, z1, x2, y2, z2, ...] (z em unidades matemáticas).
 */
export function rulingSegments(q: Quadric, f: Fn, d: Domain, count: number, zClip: number): number[][] {
  const families: number[][] = [];
  const inside = (x: number, y: number) => x >= d.xmin && x <= d.xmax && y >= d.ymin && y <= d.ymax;
  let cx = (d.xmin + d.xmax) / 2;
  let cy = (d.ymin + d.ymax) / 2;
  if (q.critical && inside(q.critical.x, q.critical.y)) {
    cx = q.critical.x;
    cy = q.critical.y;
  }
  const R = Math.max(
    Math.hypot(d.xmin - cx, d.ymin - cy),
    Math.hypot(d.xmax - cx, d.ymin - cy),
    Math.hypot(d.xmin - cx, d.ymax - cy),
    Math.hypot(d.xmax - cx, d.ymax - cy),
  );
  const n = Math.max(3, count | 1); // ímpar → inclui a reta pelo ponto de sela
  for (const [dx, dy] of q.directions) {
    const seg: number[] = [];
    const nx = -dy;
    const ny = dx;
    for (let k = 0; k < n; k++) {
      const s = -R + (2 * R * k) / (n - 1);
      const bx = cx + s * nx;
      const by = cy + s * ny;
      let t0 = -Infinity;
      let t1 = Infinity;
      if (Math.abs(dx) < 1e-12) {
        if (bx < d.xmin || bx > d.xmax) continue;
      } else {
        const a = (d.xmin - bx) / dx;
        const b = (d.xmax - bx) / dx;
        t0 = Math.max(t0, Math.min(a, b));
        t1 = Math.min(t1, Math.max(a, b));
      }
      if (Math.abs(dy) < 1e-12) {
        if (by < d.ymin || by > d.ymax) continue;
      } else {
        const a = (d.ymin - by) / dy;
        const b = (d.ymax - by) / dy;
        t0 = Math.max(t0, Math.min(a, b));
        t1 = Math.min(t1, Math.max(a, b));
      }
      if (!(t1 > t0)) continue;
      // ao longo da reta, z é linear em t: recorta onde |z| > zClip
      const za = f(bx + t0 * dx, by + t0 * dy);
      const zb = f(bx + t1 * dx, by + t1 * dy);
      let u0 = 0;
      let u1 = 1;
      const dz = zb - za;
      if (Math.abs(dz) < 1e-12) {
        if (Math.abs(za) > zClip) continue;
      } else {
        const a = (-zClip - za) / dz;
        const b = (zClip - za) / dz;
        u0 = Math.max(u0, Math.min(a, b));
        u1 = Math.min(u1, Math.max(a, b));
        if (!(u1 > u0)) continue;
      }
      const ta = t0 + u0 * (t1 - t0);
      const tb = t0 + u1 * (t1 - t0);
      seg.push(
        bx + ta * dx, by + ta * dy, za + u0 * dz,
        bx + tb * dx, by + tb * dy, za + u1 * dz,
      );
    }
    families.push(seg);
  }
  return families;
}

export function fmt(n: number, digits = 3): string {
  if (!Number.isFinite(n)) return String(n);
  if (Math.abs(n) < 1e-10) return "0";
  const s = n.toFixed(digits);
  return s.replace(/\.?0+$/, "").replace(/^-0$/, "0");
}

export function formatQuadric(q: Quadric): string {
  const terms: [number, string][] = [
    [q.A, "x²"],
    [q.B, "xy"],
    [q.C, "y²"],
    [q.D, "x"],
    [q.E, "y"],
    [q.F, ""],
  ];
  let out = "";
  for (const [c, t] of terms) {
    if (Math.abs(c) < 1e-9) continue;
    const abs = Math.abs(c);
    const num = t && Math.abs(abs - 1) < 1e-9 ? "" : fmt(abs);
    if (!out) out = (c < 0 ? "−" : "") + num + t;
    else out += (c < 0 ? " − " : " + ") + num + t;
  }
  return "z = " + (out || "0");
}
