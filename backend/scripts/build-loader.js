// Builds the portal's loading animation, light and dark, from the one timeline below.
// Run after changing it: node scripts/build-loader.js   (writes public/assets, no other output)
//
// The motion is computed (gravity, springs), sampled, thinned out and written as SMIL. It is SMIL
// and not CSS because the loader is shown in an <img>, where Safari has not always run CSS
// animations. Units are the drawing's own: the clipboard is 512 high.
const fs = require("fs");
const path = require("path");
const T = 4.8,
  HZ = 240,
  N = Math.round(T * HZ);
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a, b, p) => a + (b - a) * p;
const seg = (t, a, b) => clamp((t - a) / (b - a));
const inOut = (p) => p * p * (3 - 2 * p),
  out3 = (p) => 1 - Math.pow(1 - p, 3),
  in2 = (p) => p * p;
// Damped ring after a hit at t0; step spring from 0 to 1.
const ring = (t, t0, amp, hz, decay) => (t < t0 ? 0 : amp * Math.exp(-decay * (t - t0)) * Math.sin(2 * Math.PI * hz * (t - t0)));
const spring = (t, t0, hz, decay) => (t < t0 ? 0 : 1 - Math.exp(-decay * (t - t0)) * Math.cos(2 * Math.PI * hz * (t - t0)));
const bump = (t, a, m, b) => (t < a || t > b ? 0 : t < m ? inOut(seg(t, a, m)) : 1 - inOut(seg(t, m, b)));

// ---------- timeline (seconds) ----------
// The clipboard lands at 0 and squeezes the O out; the X slashes in; the arrow runs past it and hits
// the clip; they cheer; the board jumps and the page turns, which leads back to the landing.
const POP = 0.05,
  FLOOR = 0.4,
  LIFT = 0.47,
  HOME = 0.8;
const S1 = 1.0,
  S2 = 1.2,
  HIT = 1.31,
  DOT = 1.62,
  RUN = 1.86,
  BONK = 2.52;
const CHEER_O = 2.92,
  CHEER_X = 3.06,
  CROUCH = 3.74,
  JUMP = 4.0,
  FLIP = 4.1,
  FLIP_END = 4.72;

// Body of the clipboard.
const JUMP_H = 58;
const hop = (t) => {
  const p = seg(t, JUMP, T);
  return p <= 0 ? 0 : 4 * JUMP_H * p * (1 - p);
};
const bodyScaleY = (t) =>
  1 -
  0.085 * Math.exp(-9 * t) * Math.cos(2 * Math.PI * 3.1 * t) -
  0.075 * inOut(seg(t, CROUCH, JUMP - 0.05)) * (1 - seg(t, JUMP - 0.05, JUMP + 0.05)) +
  0.05 * bump(t, JUMP - 0.02, JUMP + 0.08, JUMP + 0.42) -
  0.012 * bump(t, FLOOR - 0.02, FLOOR + 0.05, FLOOR + 0.22) +
  ring(t, BONK, 0.022, 3.4, 7) +
  0.03 * in2(seg(t, T - 0.2, T));
const bodyRot = (t) =>
  ring(t, S1 + 0.08, -0.9, 3, 7) +
  ring(t, HIT - 0.02, 2.3, 2.7, 5) +
  ring(t, BONK, -1.5, 2.6, 5) +
  ring(t, FLOOR, -0.8, 3, 7) -
  3.4 * bump(t, JUMP, JUMP + 0.28, JUMP + 0.56) +
  2.0 * bump(t, JUMP + 0.42, JUMP + 0.66, T);
const bodyDrop = (t) => ring(t, HIT - 0.02, 5, 3.2, 8) + ring(t, FLOOR, 4, 3.2, 9);

// Clip: hangs open in the air, snaps shut on landing, is knocked up by the arrow.
const clipY = (t) =>
  15 * bump(t, 0, 0.05, 0.17) -
  ring(t, 0.12, 6, 3.4, 8) -
  34 * Math.abs(ring(t, BONK, 1, 1.9, 5.2)) -
  20 * inOut(seg(t, JUMP + 0.04, JUMP + 0.2)) * (1 - seg(t, T - 0.05, T));
const clipRot = (t) => ring(t, BONK, -8, 2.1, 5) + ring(t, 0.05, 1.6, 4, 8);
const clipSY = (t) => 1 - 0.2 * bump(t, 0, 0.05, 0.2) + 0.12 * bump(t, 0.05, 0.16, 0.32) + ring(t, BONK, 0.08, 4, 8);

// O: squeezed out, falls, bounces, tops out exactly at its place.
const HX = 181,
  HY = 211,
  FY = 424;
const oPos = (t) => {
  if (t < POP) return [256, 92];
  const x = lerp(256, HX, clamp((t - POP) / (HOME - POP)));
  let y;
  if (t < FLOOR) y = 92 + (FY - 92) * in2(seg(t, POP, FLOOR));
  else if (t < LIFT) y = FY + 13 * Math.sin(Math.PI * seg(t, FLOOR, LIFT));
  else y = FY + (HY - FY) * (1 - in2(1 - seg(t, LIFT, HOME)));
  const settle = ring(t, HOME, 7, 2.3, 6);
  const scare = -11 * bump(t, HIT, HIT + 0.12, HIT + 0.28) + ring(t, HIT + 0.28, 5, 3.4, 8);
  const cheer =
    46 * bump(t, CHEER_O - 0.1, CHEER_O + 0.1, CHEER_O + 0.27) -
    13 * bump(t, CHEER_O + 0.2, CHEER_O + 0.34, CHEER_O + 0.48) +
    ring(t, CHEER_O + 0.48, 5, 3, 7);
  const lean = 7 * bump(t, RUN, RUN + 0.5, BONK + 0.25);
  return [x + lean - 9 * bump(t, HIT, HIT + 0.1, HIT + 0.5), y + settle + scare + cheer];
};
const oScaleY = (t) => {
  let s = 1;
  s +=
    0.2 * bump(t, POP, FLOOR - 0.06, FLOOR) -
    0.36 * Math.sin(Math.PI * seg(t, FLOOR - 0.01, LIFT + 0.02)) +
    0.18 * bump(t, LIFT, LIFT + 0.08, HOME - 0.08);
  s += ring(t, HOME, 0.07, 3.2, 7) + 0.16 * bump(t, HIT, HIT + 0.06, HIT + 0.16) - 0.2 * bump(t, HIT + 0.24, HIT + 0.32, HIT + 0.44);
  s +=
    -0.26 * bump(t, CHEER_O, CHEER_O + 0.1, CHEER_O + 0.18) +
    0.2 * bump(t, CHEER_O + 0.14, CHEER_O + 0.24, CHEER_O + 0.36) -
    0.14 * bump(t, CHEER_O + 0.32, CHEER_O + 0.42, CHEER_O + 0.54) +
    ring(t, CHEER_O + 0.52, 0.05, 4, 8);
  return s;
};
const oGrow = (t) => (t < POP ? 0 : lerp(0.35, 1, out3(seg(t, POP, POP + 0.17))));

// X: two slashes with a hit, a lunge at the runner, a quarter turn in the cheer.
const XC = [323.5, 399.5];
const xScale = (t) => 1 + 0.34 * Math.exp(-11 * Math.max(0, t - HIT)) * (t >= HIT ? Math.cos(2 * Math.PI * 3 * (t - HIT)) : 0);
const LUNGE = 2.04;
const xPos = (t) => {
  const l = bump(t, LUNGE, LUNGE + 0.13, LUNGE + 0.36),
    back = bump(t, LUNGE - 0.16, LUNGE - 0.03, LUNGE + 0.06);
  return [
    XC[0] - 30 * l + 9 * back + ring(t, LUNGE + 0.34, 5, 3, 7),
    XC[1] - 20 * l + 6 * back - 40 * Math.sin(Math.PI * seg(t, CHEER_X + 0.12, CHEER_X + 0.46)),
  ];
};
const xRot = (t) =>
  -34 * bump(t, LUNGE, LUNGE + 0.13, LUNGE + 0.4) +
  10 * bump(t, LUNGE - 0.16, LUNGE - 0.03, LUNGE + 0.06) +
  ring(t, LUNGE + 0.38, 9, 2.6, 6) +
  90 * inOut(seg(t, CHEER_X + 0.12, CHEER_X + 0.46));
const xScaleY = (t) =>
  1 -
  0.2 * bump(t, CHEER_X - 0.05, CHEER_X + 0.07, CHEER_X + 0.15) +
  0.12 * bump(t, CHEER_X + 0.13, CHEER_X + 0.2, CHEER_X + 0.32) -
  0.18 * bump(t, CHEER_X + 0.43, CHEER_X + 0.5, CHEER_X + 0.62);

// Arrow: the original curve, straightened into the arrowhead and lengthened so it can overshoot.
const CURVE = [
  [
    [173, 390],
    [226, 372],
    [271, 342],
    [294, 307],
  ],
  [
    [294, 307],
    [312, 279],
    [320, 246],
    [321, 215],
  ],
  [
    [321, 215],
    [321, 190],
    [321, 165],
    [321, 140],
  ],
];
const pts = [];
CURVE.forEach((c, i) => {
  for (let k = i ? 1 : 0; k <= 200; k += 1) {
    const u = k / 200,
      v = 1 - u;
    pts.push([0, 1].map((d) => v * v * v * c[0][d] + 3 * v * v * u * c[1][d] + 3 * v * u * u * c[2][d] + u * u * u * c[3][d]));
  }
});
const cum = [0];
for (let i = 1; i < pts.length; i += 1) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
const LEN = cum[cum.length - 1];
const at = (d) => {
  d = clamp(d, 0, LEN);
  let i = 1;
  while (i < cum.length - 1 && cum[i] < d) i += 1;
  const p = (d - cum[i - 1]) / (cum[i] - cum[i - 1]);
  return {
    x: lerp(pts[i - 1][0], pts[i][0], p),
    y: lerp(pts[i - 1][1], pts[i][1], p),
    a: (Math.atan2(pts[i][1] - pts[i - 1][1], pts[i][0] - pts[i - 1][0]) * 180) / Math.PI,
  };
};
const HOME_D = LEN - 41,
  TOP_D = LEN - 12; // home: tip at y 181; top: touching the clip
const run = (t) => {
  if (t < RUN) return 5 * bump(t, RUN - 0.16, RUN - 0.05, RUN);
  if (t < BONK) {
    const p = seg(t, RUN, BONK);
    return TOP_D * (p < 0.42 ? 0.4 * inOut(p / 0.42) : 0.4 + 0.6 * Math.pow((p - 0.42) / 0.58, 1.7));
  }
  return HOME_D + (TOP_D - HOME_D) * Math.exp(-8 * (t - BONK)) * Math.cos(2 * Math.PI * 2.4 * (t - BONK));
};
const cheerArrow = (t) => ring(t, CHEER_O + 0.3, 9, 2.6, 5);
const dotScale = (t) => (t < DOT ? 0 : spring(t, DOT, 3.2, 13));
const barb = (t) => {
  const o = spring(t, BONK - 0.03, 3.0, 8);
  return { len: clamp((t - (BONK - 0.05)) / 0.07), ang: 45 * o + ring(t, CHEER_O + 0.32, 10, 3, 5) };
};

// The page: hinged under the clip, whips up and over, then drops behind the board.
const HINGE = 98,
  PH = 481 - HINGE,
  PL = 105,
  PR = 406;
const theta = (t) => {
  const p = seg(t, FLIP, FLIP_END);
  return 270 * (p < 0.5 ? 2 * p * p * 0.96 + 0.02 * p * 2 : 1 - 0.5 * Math.pow((1 - p) / 0.5, 1.5));
};
const rad = Math.PI / 180;
const tip = (th) => {
  const k = th <= 90 ? 1 : lerp(1, 0.42, inOut(seg(th, 90, 150)));
  return HINGE + PH * Math.cos(th * rad) * k;
};
const wide = (th) => (th < 180 ? 30 * Math.sin(th * rad) : 10 * Math.sin(th * rad));
const pageD = (th) => {
  const y = tip(th),
    lag = Math.max(0, th - 30 * Math.sin(Math.min(th, 180) * rad)),
    my = (HINGE + tip(lag)) / 2,
    w = wide(th),
    mw = w * 0.35,
    sag = 16 * Math.sin(Math.min(th, 180) * rad);
  const n = (v) => v.toFixed(1).replace(/\.0$/, "");
  return `M${PL} ${HINGE}Q${n(PL - mw)} ${n(my)} ${n(PL - w)} ${n(y)}Q256 ${n(y + sag)} ${n(PR + w)} ${n(y)}Q${n(PR + mw)} ${n(my)} ${PR} ${HINGE}Z`;
};

// The O's hole is its eye: it follows whatever is happening, a little late.
const eyeTarget = (t) => {
  const [ox, oy] = oPos(t);
  let q;
  if (t < HOME) {
    const [a, b] = [oPos(Math.min(HOME, t + 0.03)), oPos(t)];
    const v = [a[0] - b[0], a[1] - b[1]],
      m = Math.hypot(...v) || 1;
    return [(v[0] / m) * 9, (v[1] / m) * 10];
  }
  if (t < S1 - 0.02) q = [ox, oy];
  else if (t < DOT + 0.02) q = xPos(t);
  else if (t < BONK + 0.3) {
    const p = at(run(t));
    q = [p.x, p.y];
  } else if (t < CROUCH) {
    return [2, 2];
  } else return [0, 11];
  const dx = q[0] - ox,
    dy = q[1] - oy,
    m = Math.hypot(dx, dy);
  return m < 1 ? [0, 0] : [(dx / m) * 13, (dy / m) * 13];
};
const eye = [];
{
  let e = [0, 0];
  for (let i = 0; i <= N; i += 1) {
    const g = eyeTarget(i / HZ),
      k = 1 - Math.exp(-24 / HZ);
    e = [e[0] + (g[0] - e[0]) * k, e[1] + (g[1] - e[1]) * k];
    eye.push(e);
  }
}
const blink = (t) =>
  1 - 0.9 * (bump(t, 0.88, 0.94, 1.03) + bump(t, 2.76, 2.82, 2.91) + bump(t, 3.5, 3.56, 3.65)) + 0.22 * bump(t, HIT, HIT + 0.06, HIT + 0.42);

// ---------- SMIL output ----------
function thin(samples, tol) {
  const keep = new Uint8Array(samples.length);
  keep[0] = keep[samples.length - 1] = 1;
  const st = [[0, samples.length - 1]];
  while (st.length) {
    const [a, b] = st.pop();
    let worst = 0,
      far = -1;
    for (let i = a + 1; i < b; i += 1) {
      const p = (i - a) / (b - a);
      let d = 0;
      samples[i].forEach((v, k) => {
        d = Math.max(d, Math.abs(v - lerp(samples[a][k], samples[b][k], p)) / tol[k]);
      });
      if (d > worst) {
        worst = d;
        far = i;
      }
    }
    if (worst > 1) {
      keep[far] = 1;
      st.push([a, far], [far, b]);
    }
  }
  return [...keep].map((k, i) => (k ? i : -1)).filter((i) => i >= 0);
}
const num = (v, d) => {
  const s = v.toFixed(d).replace(/\.?0+$/, "");
  return (s === "-0" || s === "" ? "0" : s).replace(/^(-?)0\./, "$1.");
};
const TIMING = `dur="${T}s" begin="-.3s" repeatCount="indefinite"`;
const keyT = (idx) => idx.map((i) => num(i / N, 4)).join(";");
function track(fn, tol, dec) {
  const s = [];
  for (let i = 0; i <= N; i += 1) {
    const v = fn(i / HZ, i);
    s.push(Array.isArray(v) ? v : [v]);
  }
  const idx = thin(s, tol);
  return { keys: keyT(idx), vals: idx.map((i) => s[i].map((v) => num(v, dec)).join(" ")).join(";") };
}
const xf = (type, fn, tol, dec) => {
  const k = track(fn, tol, dec);
  return `<animateTransform attributeName="transform" type="${type}" values="${k.vals}" keyTimes="${k.keys}" ${TIMING}/>`;
};
const attr = (name, fn, tol, dec) => {
  const k = track(fn, [tol], dec);
  return `<animate attributeName="${name}" values="${k.vals}" keyTimes="${k.keys}" ${TIMING}/>`;
};
const step = (name, pairs) =>
  `<animate attributeName="${name}" calcMode="discrete" values="${pairs.map((p) => p[1]).join(";")}" keyTimes="${pairs.map((p) => num(p[0] / T, 4)).join(";")}" ${TIMING}/>`;
const move = (fn, body, tol = 0.35) => `<g>${xf("translate", fn, [tol, tol], 1)}${body}</g>`;
const turn = (fn, body) => `<g>${xf("rotate", fn, [0.18], 1)}${body}</g>`;
const size = (fn, body) => `<g>${xf("scale", fn, [0.005, 0.005], 3)}${body}</g>`;
const shift = (x, y, body) => `<g transform="translate(${x} ${y})">${body}</g>`;
const vol = (s) => [1 / Math.sqrt(s), s]; // keep the volume when squashing
function pageTrack(from, to) {
  const idx = [];
  const steps = 11;
  for (let k = 0; k <= steps; k += 1) idx.push(from + ((to - from) * k) / steps);
  const ks = [0, ...idx, T],
    ds = [pageD(theta(from)), ...idx.map((t) => pageD(theta(t))), pageD(theta(to))];
  return `<animate attributeName="d" values="${ds.join(";")}" keyTimes="${ks.map((t) => num(t / T, 4)).join(";")}" ${TIMING}/>`;
}
const when = (deg) => {
  for (let i = 0; i <= N; i += 1) if (theta(i / HZ) >= deg) return i / HZ;
  return T;
};
const T90 = when(89),
  T180 = when(180);

function svg(c) {
  const ink = c.ink,
    stroke = (d, col, w = 30, extra = "") =>
      `<path d="${d}" fill="none" stroke="${col}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"${extra}>`;
  const slash = (d, a, b) =>
    stroke(d, "#E04449", 30, ' pathLength="100" stroke-dasharray="100 200" stroke-dashoffset="101" visibility="hidden"') +
    step("visibility", [
      [0, "hidden"],
      [a, "visible"],
    ]) +
    attr("stroke-dashoffset", (t) => 100 * (1 - out3(seg(t, a, b))), 0.8, 1) +
    `</path>`;
  const eyeHole = move(
    (t, i) => eye[i],
    size((t) => [1, blink(t)], `<circle r="30" fill="${c.paper}"/>`),
    0.3
  );
  const O = move(
    oPos,
    size((t) => {
      const g = oGrow(t),
        v = vol(oScaleY(t));
      return [v[0] * g, v[1] * g];
    }, `<circle r="60" fill="#F2BD3B"/>${eyeHole}`)
  );
  const X = move(
    xPos,
    turn(
      xRot,
      size(
        (t) => {
          const v = vol(xScaleY(t)),
            s = xScale(t);
          return [v[0] * s, v[1] * s];
        },
        slash("M-22.5 -22.5L22.5 22.5", S1, S1 + 0.1) + slash("M22.5 -22.5L-22.5 22.5", S2, HIT)
      )
    )
  );
  const ticks = [-150, -90, -30, 40]
    .map((a) => {
      const p = (r) => `${num(XC[0] + r * Math.cos(a * rad), 1)} ${num(XC[1] + r * Math.sin(a * rad), 1)}`;
      return (
        stroke(`M${p(54)}L${p(82)}`, "#E04449", 9, ' pathLength="100" stroke-dasharray="0 300" visibility="hidden"') +
        step("visibility", [
          [0, "hidden"],
          [HIT, "visible"],
          [HIT + 0.24, "hidden"],
        ]) +
        (() => {
          const k = track(
            (t) => {
              const h = seg(t, HIT, HIT + 0.13),
                q = seg(t, HIT + 0.06, HIT + 0.24);
              return [0, 100 * out3(q), Math.max(0.1, 100 * (out3(h) - out3(q))), 300];
            },
            [1, 1, 1, 1],
            1
          );
          return `<animate attributeName="stroke-dasharray" values="${k.vals}" keyTimes="${k.keys}" ${TIMING}/>`;
        })() +
        `</path>`
      );
    })
    .join("");
  const tailD = "M173 390C226 372 271 342 294 307C312 279 320 246 321 215C321 190 321 165 321 140";
  const tail =
    stroke(tailD, "#2F80ED", 30, ` pathLength="${num(LEN, 1)}" stroke-dasharray="0 900" visibility="hidden"`) +
    step("visibility", [
      [0, "hidden"],
      [RUN - 0.16, "visible"],
    ]) +
    (() => {
      const k = track((t) => [Math.max(0.1, run(t)), 900], [0.6, 1], 1);
      return `<animate attributeName="stroke-dasharray" values="${k.vals}" keyTimes="${k.keys}" ${TIMING}/>`;
    })() +
    `</path>`;
  const dot = shift(
    173,
    390,
    size((t) => {
      const s = t < RUN + 0.1 ? dotScale(t) : 1;
      return [s, s];
    }, `<circle r="15" fill="#2F80ED"/>`)
  );
  const barbLine = (side) =>
    turn(
      (t) => side * barb(t).ang,
      size((t) => {
        const s = Math.max(0.001, barb(t).len);
        return [1, s];
      }, `<path d="M0 0V53.7" stroke="#2F80ED" stroke-width="30" stroke-linecap="round"/>`)
    );
  const head = `<g visibility="hidden">${step("visibility", [
    [0, "hidden"],
    [BONK - 0.05, "visible"],
  ])}${move(
    (t) => {
      const p = at(run(t));
      return [p.x, p.y];
    },
    turn((t) => (t < RUN ? 0 : at(run(t)).a + 90), barbLine(1) + barbLine(-1))
  )}</g>`;
  const arrow = `<g>${xf("translate", (t) => [0, -Math.abs(cheerArrow(t)) * 0.9], [0.35, 0.35], 1)}${tail}${dot}${head}</g>`;
  const marks = shift(
    255.5,
    HINGE,
    size(
      (t) => {
        const th = theta(t);
        return [1 + (wide(Math.min(th, 90)) * 0.5) / 150, Math.max(0.001, (tip(Math.min(th, 90)) - HINGE) / PH)];
      },
      shift(-255.5, -HINGE, arrow + X + ticks + O)
    )
  );
  const pageLook = (fill) => `fill="${fill}" stroke="${ink}" stroke-width="12" stroke-linejoin="round"`;
  const front = `<g>${step("display", [
    [0, "inline"],
    [T90, "none"],
  ])}<path ${pageLook(c.paper)} visibility="hidden" d="${pageD(0)}">${step("visibility", [
    [0, "hidden"],
    [FLIP, "visible"],
    [T90, "hidden"],
  ])}${pageTrack(FLIP, T90)}</path>${marks}</g>`;
  const over = `<path ${pageLook(c.back)} visibility="hidden" d="${pageD(90)}">${step("visibility", [
    [0, "hidden"],
    [T90, "visible"],
    [T180, "hidden"],
  ])}${pageTrack(T90, T180)}</path>`;
  const behind = `<path ${pageLook(c.back)} visibility="hidden" d="${pageD(180)}">${step("visibility", [
    [0, "hidden"],
    [T180, "visible"],
    [FLIP_END, "hidden"],
  ])}${pageTrack(T180, FLIP_END)}</path>`;
  const board = `<rect x="90" y="85" width="331" height="412" rx="18" fill="${c.paper}" stroke="${ink}" stroke-width="30"/>`;
  const clip = shift(
    255.5,
    120,
    move(
      (t) => [0, clipY(t)],
      turn(
        clipRot,
        size(
          (t) => vol(clipSY(t)),
          shift(
            -255.5,
            -120,
            `<path d="M175 45H218A38 38 0 0 1 293 45H336A17 17 0 0 1 353 62V103A17 17 0 0 1 336 120H175A17 17 0 0 1 158 103V62A17 17 0 0 1 175 45Z" fill="${c.clip}" stroke="${ink}" stroke-width="30" stroke-linejoin="round"/>`
          )
        )
      )
    )
  );
  const body = shift(
    255.5,
    512,
    move(
      (t) => [0, bodyDrop(t) - hop(t)],
      turn(
        bodyRot,
        size((t) => vol(bodyScaleY(t)), shift(-255.5, -512, behind + board + front + over + clip))
      )
    )
  );
  const shadow = shift(
    255.5,
    526,
    size((t) => {
      const h = hop(t) / JUMP_H,
        q = 1 - 0.34 * h + 0.09 * (1 - bodyScaleY(t)) * 6 * (h ? 0 : 1);
      return [q, q];
    }, `<ellipse rx="196" ry="13" fill="${c.shadow}"/>`)
  );
  const dust = [
    [-1, 0],
    [-1, 1],
    [1, 0],
    [1, 1],
  ]
    .map(([s, k]) => {
      const x = 255.5 + s * 205,
        a = k ? -28 : -4,
        p = (r) => `${num(x + s * r * Math.cos(a * rad), 1)} ${num(512 + r * Math.sin(a * rad), 1)}`;
      return (
        stroke(`M${p(8)}L${p(k ? 44 : 58)}`, ink, 10, ' pathLength="100" stroke-dasharray="0 300" visibility="hidden"') +
        step("visibility", [
          [0, "visible"],
          [0.3, "hidden"],
        ]) +
        (() => {
          const kt = track(
            (t) => {
              const h = seg(t, 0, 0.14),
                q = seg(t, 0.05, 0.3);
              return [0, 100 * out3(q), Math.max(0.1, 100 * (out3(h) - out3(q))), 300];
            },
            [1, 1, 1, 1],
            1
          );
          return `<animate attributeName="stroke-dasharray" values="${kt.vals}" keyTimes="${kt.keys}" ${TIMING}/>`;
        })() +
        `</path>`
      );
    })
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="700" height="700" viewBox="-94.5 -150 700 700" role="img" aria-label="ACEIIIT loading animation"><title>ACEIIIT Loading</title>${shadow}${dust}${body}</svg>\n`;
}
const out = process.argv[2] || path.join(__dirname, "../public/assets");
const write = (name, colors) => fs.writeFileSync(path.join(out, name), svg(colors));
write("aceiiit_reference_exact_solid_loader.svg", { ink: "#1E2228", paper: "#FBF6EA", back: "#E9DDC5", clip: "#E9DDC5", shadow: "#D9CCB2" });
write("aceiiit_reference_exact_solid_loader-dark.svg", { ink: "#F3ECDF", paper: "#26231F", back: "#3A352E", clip: "#3A352E", shadow: "#0D0C0B" });
