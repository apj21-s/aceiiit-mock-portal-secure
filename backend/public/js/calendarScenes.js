/**
 * The picture on top of the plan calendar: one hill path to the exam flag, a new season every month.
 * The student on the path stands closer to the flag the closer the shown month is to the exam.
 */
(function () {
  "use strict";

  // Sky, far hills, near hill, sun (or moon) of each month, January first.
  var MONTHS = [
    ["#f6dfae", "#dcb978", "#b98f45", "#e8a33a"], ["#f4dccb", "#d9a98c", "#a9835a", "#e5a04a"], ["#f3dfe0", "#d8a5a4", "#a8895a", "#e8b04c"],
    ["#fbe6a6", "#dfb866", "#b48a3a", "#eb9a2d"], ["#fad9a0", "#dba25c", "#ab7a37", "#e47f2a"], ["#d5dcd6", "#9fb0a0", "#73855c", "#efe4c0"],
    ["#c3cfd2", "#8ba09b", "#5f7a56", "#e6e2cf"], ["#d3e0d8", "#93b096", "#5f8455", "#f1d27a"], ["#dbe6e6", "#a3bba6", "#758d56", "#f0c766"],
    ["#f3d9b0", "#cf9a5e", "#94713a", "#e2873a"], ["#3a3350", "#554668", "#3c3147", "#f1dfae"], ["#27324a", "#3f4d68", "#2b3549", "#f4ecd2"]
  ];

  function each(points, make) {
    return points.map(function (p, i) { return make(p[0], p[1], p[2], i); }).join("");
  }
  function cloud(x, y, size) {
    return '<path transform="translate(' + x + " " + y + ") scale(" + (size || 1) + ')" d="M0 16a9 9 0 0 1 3-17 14 14 0 0 1 26-4 11 11 0 0 1 15 21z"/>';
  }
  function tree(x, y, size, leaf) {
    return '<g transform="translate(' + x + " " + y + ") scale(" + size + ')"><path d="M0 0V-20M0-11l7-7M0-8l-6-6" stroke="#4d3a28" stroke-width="3" stroke-linecap="round"/>' +
      '<g fill="' + leaf + '"><circle cx="-8" cy="-23" r="9"/><circle cx="8" cy="-25" r="10"/><circle cx="0" cy="-34" r="10"/></g></g>';
  }
  function rain(slant) {
    var drops = "";
    for (var i = 0; i < 34; i += 1) drops += "M" + ((i * 53) % 372) + " " + ((i * 37) % 118) + "l" + slant + " 11";
    return '<path class="mp-rain" d="' + drops + '" stroke="#f7f4ea" stroke-width="1.6" stroke-linecap="round" opacity=".75"/>';
  }

  var SEASONS = [
    // January: kites
    function () {
      return each([[142, 28, "#b42318"], [184, 50, "#fff8e8"], [208, 20, "#14110f"]], function (x, y, fill) {
        return '<g class="mp-kite"><path d="M' + x + " " + (y + 12) + "q-10 26 8 " + (62 - y / 2) + '" stroke="#14110f" stroke-width=".8" opacity=".5"/><path d="M' + x + " " + (y - 13) + "l11 12-11 14-11-14z" + '" fill="' + fill + '"/></g>';
      });
    },
    // February: blossom
    function () { return tree(76, 104, 1.05, "#d9622b") + tree(112, 100, 0.7, "#e27a3f") + each([[60, 60], [128, 72], [98, 48], [150, 88], [40, 82]], function (x, y) { return '<circle cx="' + x + '" cy="' + y + '" r="1.8" fill="#d9622b"/>'; }); },
    // March: Holi colour
    function () { return '<g opacity=".75">' + each([[58, 88, "#d6547a"], [158, 32, "#e3a32c"], [152, 72, "#5a9a8a"]], function (x, y, fill) { return '<g fill="' + fill + '">' + cloud(x - 22, y, 1.05) + "</g>" + '<circle cx="' + (x + 34) + '" cy="' + (y - 14) + '" r="2.4" fill="' + fill + '"/><circle cx="' + (x - 26) + '" cy="' + (y + 20) + '" r="1.9" fill="' + fill + '"/>'; }) + "</g>"; },
    // April: mango tree
    function () { return tree(84, 106, 1.45, "#5f7f3b") + each([[72, 74], [90, 80], [98, 66]], function (x, y) { return '<ellipse cx="' + x + '" cy="' + y + '" rx="3" ry="4" fill="#eba42d"/>'; }); },
    // May: birds in the heat
    function () { return '<path d="M146 34q7-8 13 0 6-8 13 0M178 54q5-6 10 0 5-6 10 0M136 66q4-5 8 0 4-5 8 0" stroke="#14110f" stroke-width="1.8" stroke-linecap="round"/>'; },
    // June: first clouds
    function () { return '<g fill="#fffaf0">' + cloud(60, 38, 1.4) + cloud(150, 24, 1) + '</g><g fill="#8c9a94">' + cloud(104, 50, 1.2) + "</g>"; },
    // July: rain
    function () { return '<g fill="#7d8f91">' + cloud(56, 28, 1.6) + cloud(150, 20, 1.5) + cloud(262, 14, 1.1) + "</g>" + rain(-4); },
    // August: green hills, clearing sky
    function () { return '<g fill="#fffaf0">' + cloud(74, 34, 1.3) + "</g>" + tree(70, 108, 0.9, "#3f6b3f") + tree(100, 102, 0.7, "#4c7a48") + '<path d="M118 78a62 62 0 0 1 116-24" stroke="#d8894a" stroke-width="3" opacity=".6"/><path d="M123 80a57 57 0 0 1 107-22" stroke="#e8c15c" stroke-width="3" opacity=".6"/>'; },
    // September: tall white grass
    function () { return '<g fill="#fffaf0">' + cloud(110, 30, 1.2) + "</g>" + each([[46, 112], [58, 108], [72, 110], [88, 104], [102, 106]], function (x, y) { return '<path d="M' + x + " " + y + 'q2-18 8-28" stroke="#7a6a3c" stroke-width="1.5"/><path d="M' + (x + 4) + " " + (y - 16) + 'q0-13 9-20 1 13-9 20z" fill="#fffaf0"/>'; }); },
    // October: marigold strings
    function () { return '<path d="M138 6q46 46 92 0" stroke="#7a4a1e" stroke-width="1"/>' + each([[148, 15], [162, 24], [176, 28], [192, 28], [206, 24], [220, 15]], function (x, y, _n, i) { return '<circle cx="' + x + '" cy="' + y + '" r="5" fill="' + (i % 2 ? "#e2872a" : "#efb737") + '"/>'; }) + tree(84, 106, 1, "#b5722c"); },
    // November: sky lamps
    function () { return each([[152, 60, 1], [140, 26, 0.7], [182, 38, 0.8], [206, 18, 0.55], [60, 88, 0.7]], function (x, y, size) { return '<g class="mp-lamp" transform="translate(' + x + " " + y + ") scale(" + size + ')"><circle r="19" fill="#f2b545" opacity=".18"/><path d="M-8-10q8-6 16 0l-3 19h-10z" fill="#f2b545"/><path d="M-4 9h8" stroke="#b42318" stroke-width="2"/></g>'; }); },
    // December: stars and mist
    function () { return each([[136, 62, 1.2], [128, 18, 1.4], [150, 46, 1], [186, 30, 1.7], [222, 18, 1.1], [68, 74, 1], [262, 30, 1.2], [340, 54, 1.4]], function (x, y, r) { return '<circle cx="' + x + '" cy="' + y + '" r="' + r + '" fill="#f4ecd2"/>'; }) + '<path d="M0 92q60-10 120 0t130-6 110 2v10H0z" fill="#f4ecd2" opacity=".16"/>'; }
  ];

  // The student, standing on 0,0 and about 44 high.
  var STUDENT = '<g stroke="#14110f" stroke-width="4" stroke-linecap="round"><path class="mp-leg" d="M-1-13l-5 13"/><path class="mp-leg is-front" d="M1-13l5 12"/></g><rect x="-11" y="-29" width="8" height="14" rx="3.5" fill="#14110f"/>' +
    '<rect x="-6" y="-31" width="12" height="20" rx="5" fill="#fff8e8"/><path d="M3-26l7 7" stroke="#fff8e8" stroke-width="3.6" stroke-linecap="round"/>' +
    '<circle cx="1" cy="-37" r="6.4" fill="#e0a878"/><path d="M-6-37a7 7 0 0 1 13-4q-5 3-8 2-2 4-5 2z" fill="#14110f"/>';

  // The path up the hill, in two curves; `t` 0 is its start and 1 the flag.
  var PATH = [[[34, 134], [120, 122], [210, 118], [200, 98]], [[200, 98], [190, 78], [230, 70], [284, 46]]];
  function onPath(t) {
    var curve = PATH[t < 0.5 ? 0 : 1];
    var u = t < 0.5 ? t * 2 : t * 2 - 1;
    var v = 1 - u;
    return [0, 1].map(function (axis) {
      return v * v * v * curve[0][axis] + 3 * v * v * u * curve[1][axis] + 3 * v * u * u * curve[2][axis] + u * u * u * curve[3][axis];
    });
  }

  window.AceIIIT = window.AceIIIT || {};
  window.AceIIIT.studentFigure = STUDENT;
  /** `month` is 0 to 11; `monthsLeft` runs from the shown month to the exam month (null when no exam is set). */
  window.AceIIIT.calendarScene = function (month, monthsLeft) {
    var c = MONTHS[month];
    var night = month > 9;
    var t = monthsLeft == null ? 0.45 : Math.max(0.06, Math.min(0.93, 0.93 - monthsLeft * 0.082));
    var at = onPath(t);
    var size = 1.25 - t * 0.6;
    return '<svg class="mp-scene" viewBox="0 6 360 134" fill="none" aria-hidden="true">' +
      '<path fill="' + c[0] + '" d="M0 0h360v140H0z"/><circle cx="244" cy="28" r="' + (month === 4 ? 21 : 15) + '" fill="' + c[3] + '"/>' +
      '<path fill="' + c[1] + '" d="M0 92q50-34 104-10t96-16 92 4 68-14v84H0z"/>' + SEASONS[month]() +
      '<path fill="' + c[2] + '" d="M0 108C70 96 130 92 176 72S250 36 292 44s48 26 68 34v62H0z"/>' +
      '<path d="M34 134C120 122 210 118 200 98S230 70 284 46" stroke="' + (night ? "#d9c9a0" : "#fff3d6") + '" stroke-width="5" stroke-linecap="round" stroke-dasharray="1 9"/>' +
      '<path d="M290 46V14" stroke="' + (night ? "#f4ecd2" : "#14110f") + '" stroke-width="2.4" stroke-linecap="round"/><path class="mp-flag" d="M291 14q10-5 19 0t17-1l-6 8 6 8q-9 4-17 0t-19 1z" fill="#b42318"/>' +
      '<g transform="translate(' + at[0].toFixed(1) + " " + at[1].toFixed(1) + ") scale(" + size.toFixed(2) + ')"><g class="mp-walker">' +
      STUDENT + '</g></g></svg>';
  };
})();
