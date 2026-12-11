// engine.js - ACI 318-19 design engine for simply supported rectangular RC beams.
// Line-by-line port of src/rc_engine.py (keep the two files in sync).
// Units: mm, N, MPa internally; loads kN/m (= N/mm); span m; moments kN.m.
(function (global) {
  "use strict";
  const ES = 200000, GAMMA_C = 24, STEEL_DENSITY = 7850;

  const DEFAULTS = {
    cover: 40, stirrupDia: 10, stirrupLegs: 2, fyt: 420, aggSize: 20, hangerDia: 12,
    lambdaConc: 1.0, xi: 2.0, sustainedLiveFraction: 0.0, rhoPrime: 0.0,
    limitLive: 360, limitLongterm: 240, includeSelfWeight: true,
    priceConcrete: 110, priceSteel: 1.10, priceFormwork: 30, priceBarFixing: 0.5,
    bValues: [200, 250, 300, 350, 400, 450, 500],
    hValues: [300, 350, 400, 450, 500, 550, 600, 650, 700, 750, 800, 850, 900, 950, 1000],
    barDias: [12, 14, 16, 18, 20, 22, 25, 28, 32],
    nBars: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
    maxLayers: 2, maxHOverB: 3.0,
  };

  const barArea = (db) => Math.PI * db * db / 4;
  const beta1 = (fc) => Math.min(0.85, Math.max(0.65, 0.85 - 0.05 * (fc - 28) / 7));
  function phiFlexure(epsT, fy) {
    const epsTy = fy / ES;
    return Math.min(0.9, Math.max(0.65, 0.65 + 0.25 * (epsT - epsTy) / 0.003));
  }

  function buildCandidates(s, bFixed, hFixed) {
    const out = [];
    const bVals = bFixed ? [bFixed] : s.bValues;
    const hVals = hFixed ? [hFixed] : s.hValues;
    for (const b of bVals) {
      for (const h of hVals) {
        if (!bFixed && !(b <= h && h <= s.maxHOverB * b)) continue;
        for (const db of s.barDias) {
          const clear = Math.max(25, db, 4 / 3 * s.aggSize);
          const width = b - 2 * s.cover - 2 * s.stirrupDia;
          const perLayer = Math.floor((width + clear) / (db + clear));
          if (perLayer < 2) continue;
          const dt = h - s.cover - s.stirrupDia - db / 2;
          for (const n of s.nBars) {
            let layers, d;
            if (n <= perLayer) { layers = 1; d = dt; }
            else if (n <= s.maxLayers * perLayer && s.maxLayers >= 2) {
              layers = 2;
              const y2 = dt - db - Math.max(25, db);
              d = (perLayer * dt + (n - perLayer) * y2) / n;
            } else continue;
            out.push({ b, h, db, n, layers, dt, d, perLayer, As: n * barArea(db) });
          }
        }
      }
    }
    return out;
  }

  // Evaluate one candidate. Returns all checks, quantities and cost.
  function evaluate(c, L, wD, wL, fc, fy, s) {
    const { b, h, d, dt, As } = c;
    const Lmm = L * 1000, sqfc = Math.sqrt(fc);
    const sw = s.includeSelfWeight ? GAMMA_C * b * h / 1e6 : 0;
    const D = wD + sw;
    const wu = Math.max(1.4 * D, 1.2 * D + 1.6 * wL);
    const Mu = wu * Lmm * Lmm / 8;

    // flexure
    const b1 = beta1(fc);
    const a = As * fy / (0.85 * fc * b);
    const cna = a / b1;
    const epsT = 0.003 * (dt - cna) / cna;
    const phi = phiFlexure(epsT, fy);
    const Mn = As * fy * (d - a / 2);
    const phiMn = phi * Mn;
    const AsMin = Math.max(0.25 * sqfc, 1.4) / fy * b * d;
    const flexOk = phiMn >= Mu && epsT >= 0.004 && As >= AsMin;

    // shear
    const Vu = wu * (Lmm / 2 - d);
    const Vc = 0.17 * s.lambdaConc * sqfc * b * d;
    const VsReq = Math.max(Vu / 0.75 - Vc, 0);
    const VsLim = 0.66 * sqfc * b * d;
    const Av = s.stirrupLegs * barArea(s.stirrupDia);
    const sStrength = VsReq > 0 ? Av * s.fyt * d / VsReq : Infinity;
    const sMax = VsReq > 0.33 * sqfc * b * d ? Math.min(d / 4, 300) : Math.min(d / 2, 600);
    const sAvMin = Av * s.fyt / (Math.max(0.062 * sqfc, 0.35) * b);
    const sUse = Math.floor(Math.min(sStrength, sMax, sAvMin) / 25) * 25;
    const shearOk = VsReq <= VsLim && sUse >= 75;
    const phiVn = 0.75 * (Vc + Av * s.fyt * d / Math.max(sUse, 1));

    // deflection
    const Ec = 4700 * sqfc;
    const Ig = b * h ** 3 / 12;
    const fr = 0.62 * s.lambdaConc * sqfc;
    const Mcr = fr * Ig / (h / 2);
    const nm = ES / Ec;
    const kd = (Math.sqrt((nm * As) ** 2 + 2 * b * nm * As * d) - nm * As) / b;
    const Icr = b * kd ** 3 / 3 + nm * As * (d - kd) ** 2;
    const Ie = (Ma) => {
      if (Ma <= (2 / 3) * Mcr) return Ig;
      const r = (2 / 3) * Mcr / Ma;
      return Math.min(Icr / (1 - r * r * (1 - Icr / Ig)), Ig);
    };
    const wSus = D + s.sustainedLiveFraction * wL;
    const MaSus = wSus * Lmm * Lmm / 8;
    const MaTot = (D + wL) * Lmm * Lmm / 8;
    const k = 5 * Lmm ** 4 / (384 * Ec);
    const deflSus = k * wSus / Ie(MaSus);
    const deflTot = k * (D + wL) / Ie(MaTot);
    const deflLive = deflTot - deflSus;
    const lam = s.xi / (1 + 50 * s.rhoPrime);
    const deflLT = lam * deflSus + deflLive;
    const ratioLive = deflLive / (Lmm / s.limitLive);
    const ratioLT = s.limitLongterm > 0 ? deflLT / (Lmm / s.limitLongterm) : 0;
    const deflOk = ratioLive <= 1 && ratioLT <= 1;

    // quantities and cost
    const volC = b * h * Lmm / 1e9;
    const form = (2 * h + b) * Lmm / 1e6;
    const nSt = Math.floor(Lmm / Math.max(sUse, 1)) + 1;
    const stLen = 2 * (b - 2 * s.cover - s.stirrupDia) + 2 * (h - 2 * s.cover - s.stirrupDia) + 2 * Math.max(6 * s.stirrupDia, 75);
    const steelMass = (As * Lmm + 2 * barArea(s.hangerDia) * Lmm + nSt * stLen * barArea(s.stirrupDia)) / 1e9 * STEEL_DENSITY;
    const cost = s.priceConcrete * volC + s.priceSteel * steelMass + s.priceFormwork * form + s.priceBarFixing * c.n * L;

    const Rn = Mu / (0.9 * b * d * d);
    const disc = 1 - 2 * Rn / (0.85 * fc);
    const AsReq = disc > 0 ? 0.85 * fc / fy * (1 - Math.sqrt(disc)) * b * d : NaN;

    return {
      ...c, sw, D, wu, Mu: Mu / 1e6, Mn: Mn / 1e6, phiMn: phiMn / 1e6, epsT, phi, a, beta1: b1, AsMin, AsReq,
      Vu: Vu / 1e3, Vc: Vc / 1e3, VsReq: VsReq / 1e3, phiVn: phiVn / 1e3, s: sUse, sMax,
      Ec, Ig, Icr, Mcr: Mcr / 1e6, deflSus, deflLive, deflLT, lam, ratioLive, ratioLT,
      limitLiveMm: Lmm / s.limitLive, limitLTmm: s.limitLongterm > 0 ? Lmm / s.limitLongterm : Infinity,
      flexOk, shearOk, deflOk, ok: flexOk && shearOk && deflOk,
      volC, form, steelMass, cost, utilization: (Mu / 1e6) / (phiMn / 1e6),
    };
  }

  function failureReason(rs) {
    if (!rs.some(r => r.flexOk)) return "flexure";
    if (!rs.some(r => r.flexOk && r.shearOk)) return "shear";
    return "deflection";
  }

  function settings(over) { return Object.assign({}, DEFAULTS, over || {}); }

  // all evaluated reinforcement options for a given section, compliant ones first by cost
  function sectionOptions(b, h, L, wD, wL, fc, fy, s) {
    s = settings(s);
    const rs = buildCandidates(s, b, h).map(c => evaluate(c, L, wD, wL, fc, fy, s));
    rs.sort((x, y) => (y.ok - x.ok) || (x.cost - y.cost));
    return rs;
  }

  function designSection(b, h, L, wD, wL, fc, fy, s) {
    const rs = sectionOptions(b, h, L, wD, wL, fc, fy, s);
    if (!rs.length) return { design: null, reason: "no bar fits" };
    if (!rs[0].ok) return { design: null, reason: failureReason(rs), options: rs };
    return { design: rs[0], reason: "ok", options: rs };
  }

  let cache = null, cacheKey = "";
  function optimalDesign(L, wD, wL, fc, fy, s) {
    s = settings(s);
    const key = JSON.stringify([s.cover, s.stirrupDia, s.aggSize, s.maxHOverB]);
    if (key !== cacheKey) { cache = buildCandidates(s); cacheKey = key; }
    let best = null; const rs = [];
    for (const c of cache) {
      const r = evaluate(c, L, wD, wL, fc, fy, s);
      if (r.ok && (!best || r.cost < best.cost)) best = r;
      if (!best) rs.push(r);
    }
    return best ? { design: best, reason: "ok", nCandidates: cache.length } : { design: null, reason: failureReason(rs), nCandidates: cache.length };
  }

  // ML-proposes / ACI-checks: snap the proposal to the grid, then grow h (then b) until compliant
  function checkAndRepair(bProp, hProp, L, wD, wL, fc, fy, s, maxSteps = 20) {
    s = settings(s);
    const snap = (v, arr) => arr.reduce((p, q) => Math.abs(q - v) < Math.abs(p - v) ? q : p);
    let b = snap(bProp, s.bValues), h = Math.max(snap(hProp, s.hValues), b);
    const hMax = Math.max(...s.hValues), bMax = Math.max(...s.bValues);
    while (h > s.maxHOverB * b && b < bMax) b += 50;   // same proportion rule as the search
    for (let steps = 0; steps <= maxSteps; steps++) {
      const res = designSection(b, h, L, wD, wL, fc, fy, s);
      if (res.design) return { design: res.design, repairs: steps, b, h };
      if (h + 50 <= Math.min(hMax, s.maxHOverB * b)) h += 50;
      else if (b < bMax) b += 50;
      else if (h < hMax) h += 50;
      else return { design: null, repairs: steps, b, h };
    }
    return { design: null, repairs: maxSteps, b, h };
  }

  global.RCEngine = { DEFAULTS, settings, buildCandidates, evaluate, sectionOptions, designSection, optimalDesign, checkAndRepair, barArea };
})(typeof window !== "undefined" ? window : globalThis);
