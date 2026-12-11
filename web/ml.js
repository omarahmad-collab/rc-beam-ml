// ml.js - in-browser inference for the neural-network sizing models exported by
// src/export_web_model.py (window.ANN_MODELS is defined in model/ann_models.js).
(function (global) {
  "use strict";

  function predict(target, x) {
    const m = global.ANN_MODELS && global.ANN_MODELS[target];
    if (!m) throw new Error("ML model not loaded: " + target);
    let a = x.map((v, i) => (v - m.x_mean[i]) / m.x_std[i]);
    m.layers.forEach((layer, k) => {
      const out = layer.b.slice();
      for (let i = 0; i < a.length; i++) {
        const ai = a[i], row = layer.W[i];
        if (ai === 0) continue;
        for (let j = 0; j < out.length; j++) out[j] += ai * row[j];
      }
      a = k < m.layers.length - 1 ? out.map(v => (v > 0 ? v : 0)) : out;   // ReLU hidden, linear output
    });
    return a[0] * m.y_std + m.y_mean;
  }

  // raw predictions for [L, wD, wL, fc, fy]
  function suggest(L, wD, wL, fc, fy) {
    const x = [L, wD, wL, fc, fy];
    return { h: predict("h_mm", x), b: predict("b_mm", x), As: predict("As_mm2", x) };
  }

  const RANGES = { L: [3, 10], wD: [5, 30], wL: [5, 20], fc: [20, 50], fy: [400, 600] };
  function outOfRange(inp) {
    return Object.entries(RANGES).filter(([k, [lo, hi]]) => inp[k] < lo || inp[k] > hi).map(([k]) => k);
  }

  global.RCML = { predict, suggest, outOfRange, RANGES, available: () => !!global.ANN_MODELS };
})(window);
