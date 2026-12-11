"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import SurfaceViewer, { type Axis, type ViewOptions } from "@/components/SurfaceViewer";
import { buildGrid, fmt, type Domain, type Fn } from "@/lib/surface";

const VIEW = 5; // caixa de visualização: x, y, z ∈ [−5, 5]
const VIEW_BOX: Domain = { xmin: -VIEW, xmax: VIEW, ymin: -VIEW, ymax: VIEW };
const RESOLUTION = 120;

// planos de corte fixos
const LX = 0;
const LY = 0;
const LZ = 1;

const DEFAULTS = { a: 2, b: 3, c: 4 };

// cor de cada eixo real; um plano de corte usa a cor do eixo perpendicular a ele
const COLOR: Record<Axis, { hex: number; cls: string }> = {
  x: { hex: 0xd50000, cls: "red" },
  y: { hex: 0x1b5e20, cls: "green" },
  z: { hex: 0x1a3fd6, cls: "blue" },
};

type Param = "a" | "b" | "c";

/**
 * Forma de cada eixo: dep = plus²/q² − minus²/r²
 *   Oz: z = y²/b² − x²/a²
 *   Oy: y = z²/c² − x²/a²
 *   Ox: x = z²/c² − y²/b²
 * A variável isolada não tem coeficiente (seria redundante: pode ser absorvido por q e r).
 */
const FORMS: Record<Axis, { dep: Axis; plus: Axis; minus: Axis; q: Param; r: Param }> = {
  z: { dep: "z", plus: "y", minus: "x", q: "b", r: "a" },
  y: { dep: "y", plus: "z", minus: "x", q: "c", r: "a" },
  x: { dep: "x", plus: "z", minus: "y", q: "c", r: "b" },
};

/** Caixa de número: aceita digitação livre e só confirma valores válidos (diferentes de zero). */
function NumInput({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => {
    if (parseFloat(text) !== value) setText(String(+value.toFixed(2)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <input
      type="number"
      step={0.1}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const v = parseFloat(e.target.value);
        if (Number.isFinite(v) && v !== 0) onChange(v);
      }}
    />
  );
}

function Frac({ n, d }: { n: ReactNode; d: ReactNode }) {
  return (
    <span className="frac">
      <span>{n}</span>
      <span>{d}</span>
    </span>
  );
}

export default function Home() {
  const [a, setA] = useState(DEFAULTS.a);
  const [b, setB] = useState(DEFAULTS.b);
  const [c, setC] = useState(DEFAULTS.c);
  const [axis, setAxis] = useState<Axis>("z");

  const form = FORMS[axis];
  const vals = { a, b, c };
  const P = 1; // variável isolada sem coeficiente
  const Q = vals[form.q];
  const R = vals[form.r];

  // Coordenadas locais: u = variável com sinal −, v = variável com sinal +, w = variável isolada.
  // w = v²/Q² − u²/R²  (no eixo Oz: u = x, v = y, w = z)
  const f: Fn = useMemo(() => (u, v) => P * ((v * v) / (Q * Q) - (u * u) / (R * R)), [P, Q, R]);

  // Região retangular |u| ≤ R·k, |v| ≤ Q·k: as bordas são parábolas e |w| ≤ 5,
  // dando a forma clássica de "sela" sem recortes.
  const domain: Domain = useMemo(() => {
    const k = Math.sqrt((VIEW * 0.999) / Math.abs(P));
    const xr = Math.min(VIEW, Math.abs(R) * k);
    const yr = Math.min(VIEW, Math.abs(Q) * k);
    return { xmin: -xr, xmax: xr, ymin: -yr, ymax: yr };
  }, [P, Q, R]);

  const grid = useMemo(() => buildGrid(f, domain, RESOLUTION, 1e6), [f, domain]);

  const options: ViewOptions = {
    colorMode: "solida",
    opacity: 1,
    wireframe: false,
    contours: false,
    contourCount: 0,
    projectContours: false,
    rulings: false,
    rulingCount: 0,
    tangentPlane: false,
    sections: false,
    normal: false,
    axes: true,
    floorGrid: false,
    sectionPlane: false,
    sectionZ: 0,
    autoRotate: false,
  };

  const reset = () => {
    setA(DEFAULTS.a);
    setB(DEFAULTS.b);
    setC(DEFAULTS.c);
  };

  const q2 = fmt(Q * Q, 2);
  const r2 = fmt(R * R, 2);
  const { dep, plus, minus } = form;

  return (
    <main className="app">
      <aside className="sidebar">
        <div className="axis-sel" role="group" aria-label="Eixo do paraboloide">
          {(["z", "y", "x"] as Axis[]).map((ax) => (
            <button key={ax} className={axis === ax ? "on" : ""} onClick={() => setAxis(ax)}>
              Eixo O{ax}
            </button>
          ))}
        </div>

        {/* só aparecem os parâmetros que estão na equação do eixo escolhido */}
        <div className="vars">
          {(form.r === "a" || form.q === "a") && <label>a = <NumInput value={a} onChange={setA} /></label>}
          {(form.r === "b" || form.q === "b") && <label>b = <NumInput value={b} onChange={setB} /></label>}
          {(form.r === "c" || form.q === "c") && <label>c = <NumInput value={c} onChange={setC} /></label>}
        </div>

        <div className="eqs">
          <h3>Paraboloide Hiperbólico</h3>
          {/* forma geral, só com as letras: muda conforme a variável isolada (z, y ou x) */}
          <div className="eq symbolic">
            {dep} = <Frac n={`${plus}²`} d={`${form.q}²`} /> − <Frac n={`${minus}²`} d={`${form.r}²`} />
          </div>
          <div className="eq">
            {dep} = <Frac n={`${plus}²`} d={q2} /> − <Frac n={`${minus}²`} d={r2} />
          </div>

          <h3>plano {minus} = {LX}</h3>
          <div className={`eq ${COLOR[minus].cls}`}>
            {dep} = <Frac n={`${plus}²`} d={q2} />
          </div>

          <h3>plano {plus} = {LY}</h3>
          <div className={`eq ${COLOR[plus].cls}`}>
            {dep} = − <Frac n={`${minus}²`} d={r2} />
          </div>

          <h3>plano {dep} = {LZ}</h3>
          <div className={`eq ${COLOR[dep].cls}`}>
            <Frac n={`${plus}²`} d={q2} /> − <Frac n={`${minus}²`} d={r2} /> = {LZ}
          </div>
        </div>

        <button className="reset" onClick={reset}>
          Restaurar valores
        </button>
      </aside>

      <SurfaceViewer
        f={f}
        grid={grid}
        quadric={null}
        domain={domain}
        viewBox={VIEW_BOX}
        zScale={1}
        zClip={VIEW}
        options={options}
        cuts={{ x: LX, y: LY, z: LZ, showPlanes: false }}
        axis={axis}
        cutColors={{ u: COLOR[minus].hex, v: COLOR[plus].hex, w: COLOR[dep].hex }}
      />
    </main>
  );
}
