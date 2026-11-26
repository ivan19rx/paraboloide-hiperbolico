"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import SurfaceViewer, { type ViewOptions } from "@/components/SurfaceViewer";
import { buildGrid, fmt, type Domain, type Fn } from "@/lib/surface";

const VIEW = 5; // caixa de visualização: x, y, z ∈ [−5, 5]
const VIEW_BOX: Domain = { xmin: -VIEW, xmax: VIEW, ymin: -VIEW, ymax: VIEW };
const RESOLUTION = 120;

// planos de corte fixos
const LX = 0;
const LY = 0;
const LZ = 1;

const DEFAULTS = { a: 2, b: 3, c: 4 };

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

  // z/c = y²/b² − x²/a²
  const f: Fn = useMemo(() => (x, y) => c * ((y * y) / (b * b) - (x * x) / (a * a)), [a, b, c]);

  // Região retangular |x| ≤ a·k, |y| ≤ b·k: as bordas ficam retas (parábolas) e |z| ≤ 5,
  // dando a forma clássica de "sela" sem recortes.
  const domain: Domain = useMemo(() => {
    const k = Math.sqrt((VIEW * 0.999) / Math.abs(c));
    const xr = Math.min(VIEW, Math.abs(a) * k);
    const yr = Math.min(VIEW, Math.abs(b) * k);
    return { xmin: -xr, xmax: xr, ymin: -yr, ymax: yr };
  }, [a, b, c]);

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

  const a2 = fmt(a * a, 2);
  const b2 = fmt(b * b, 2);
  const cs = fmt(c, 2);

  return (
    <main className="app">
      <aside className="sidebar">
        <div className="vars">
          <label>a = <NumInput value={a} onChange={setA} /></label>
          <label>b = <NumInput value={b} onChange={setB} /></label>
          <label>c = <NumInput value={c} onChange={setC} /></label>
        </div>

        <div className="eqs">
          <h3>Paraboloide Hiperbólico</h3>
          <div className="eq">
            <Frac n="z" d={cs} /> = <Frac n="y²" d={b2} /> − <Frac n="x²" d={a2} />
          </div>

          <h3>plano x = {LX}</h3>
          <div className="eq red">
            <Frac n="z" d={cs} /> = <Frac n="y²" d={b2} />
          </div>

          <h3>plano y = {LY}</h3>
          <div className="eq green">
            <Frac n="z" d={cs} /> = − <Frac n="x²" d={a2} />
          </div>

          <h3>plano z = {LZ}</h3>
          <div className="eq blue">
            <Frac n="y²" d={b2} /> − <Frac n="x²" d={a2} /> = {fmt(LZ / c, 2)}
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
      />
    </main>
  );
}
