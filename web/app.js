// app.js - user interface of the RC Beam Designer (ACI 318-19).
// All structural calculations live in engine.js (a port of src/rc_engine.py);
// all ML inference lives in ml.js. This file only reads inputs and draws results.
"use strict";

const barInfo = {
  12: "USA (#4≈13), Europe, Asia, Middle East", 14: "Europe, Asia, Middle East", 16: "USA (#5), Europe, Asia, Middle East",
  18: "Europe, Asia, Middle East", 20: "USA (#6≈19), Europe, Asia, Middle East", 22: "USA (#7), Europe, Asia",
  25: "USA (#8), Europe, Asia, Middle East", 28: "USA (#9≈29), Europe, Asia", 32: "USA (#10), Europe, Asia, Middle East",
};

const MEMBER_TYPES = {
  // ACI 318-19 Table 24.2.2: [immediate live-load limit, long-term + live limit (0 = not checked)]
  floor_not_damaged: [360, 240],
  floor_damaged: [360, 480],
  floor_no_nonstructural: [360, 0],
  roof_no_nonstructural: [180, 0],
};

let scene, camera, renderer, controls, currentBeamGroup;
let wireframeMode = false;
let lastResult = null;       // last design shown (for CSV export)
let lastML = null;           // last ML suggestion (for comparison with the exact optimum)

const $ = (id) => document.getElementById(id);
const num = (id) => parseFloat($(id).value);

// ------------------------------------------------------------------ inputs
function readInputs() {
  const topOn = $("includeTopBars").checked;
  return {
    L: num("span"), wD: num("wD"), wL: num("wL"), b: num("b"), h: num("h"), cover: num("cover"),
    fc: num("fc"), fy: num("fy"), includeSelfWeight: $("includeSelfWeight").checked,
    stirrupDia: num("stirrupDia"), stirrupLegs: num("stirrupLegs"), fyt: num("fyStirrup"),
    userSpacing: num("stirrupSpacing"), memberType: $("memberType").value,
    topOn, topDia: topOn ? num("topBarDia") : 0, topN: topOn ? num("topBarsCount") : 0,
  };
}

function engineSettings(inp, d) {
  const [limLive, limLT] = MEMBER_TYPES[inp.memberType];
  const AsTop = inp.topOn ? inp.topN * RCEngine.barArea(inp.topDia) : 0;
  // rho' uses d of the section (approximate with h - 70 mm before d is known)
  const dEff = d || (inp.h ? inp.h - 70 : 500);
  return RCEngine.settings({
    cover: inp.cover, stirrupDia: inp.stirrupDia, stirrupLegs: inp.stirrupLegs, fyt: inp.fyt,
    includeSelfWeight: inp.includeSelfWeight, limitLive: limLive, limitLongterm: limLT,
    rhoPrime: inp.b ? AsTop / (inp.b * dEff) : 0,
  });
}

function settingsDifferFromTraining(inp) {
  const diffs = [];
  if (inp.cover !== 40) diffs.push("cover");
  if (inp.stirrupDia !== 10) diffs.push("stirrup diameter");
  if (inp.stirrupLegs !== 2) diffs.push("stirrup legs");
  if (inp.fyt !== 420) diffs.push("stirrup fy");
  if (!inp.includeSelfWeight) diffs.push("self-weight off");
  if (inp.memberType !== "floor_not_damaged") diffs.push("deflection limits");
  if (inp.topOn) diffs.push("top bars");
  return diffs;
}

function toggleTopBars() {
  $("topBarsInputs").style.display = $("includeTopBars").checked ? "block" : "none";
}

function setError(msg) { $("error").textContent = msg || ""; }

// ------------------------------------------------------------------ main design
function runDesign() {
  const inp = readInputs();
  const need = ["L", "wD", "wL", "b", "h", "cover", "fc", "fy", "fyt"];
  if (need.some(k => isNaN(inp[k]) || inp[k] <= 0)) {
    setError("❌ Please fill all basic fields with positive numbers.");
    drawEmptyState();
    return;
  }
  setError("");
  const s0 = engineSettings(inp);
  const res = RCEngine.designSection(inp.b, inp.h, inp.L, inp.wD, inp.wL, inp.fc, inp.fy, s0);
  let best = res.design;
  if (best && inp.topOn) {   // refine rho' with the real d
    const s1 = engineSettings(inp, best.d);
    best = RCEngine.designSection(inp.b, inp.h, inp.L, inp.wD, inp.wL, inp.fc, inp.fy, s1).design || best;
  }

  // self-weight info
  const sw = 24 * inp.b * inp.h / 1e6;
  $("selfWeightInfo").style.display = inp.includeSelfWeight ? "block" : "none";
  $("selfWeightInfo").innerHTML = `📐 Self-weight = ${sw.toFixed(2)} kN/m<br>Total dead load = ${(inp.wD + sw).toFixed(2)} kN/m`;

  if (!best) {
    const why = { flexure: "flexural strength / ductility (εt ≥ 0.004)", shear: "shear (Vs > 0.66√f'c·b·d or spacing < 75 mm)",
                  deflection: "deflection limits", "no bar fits": "bar spacing (section too narrow)" }[res.reason] || res.reason;
    setError(`❌ No compliant reinforcement for ${inp.b}×${inp.h} mm — governed by ${why}. Increase b or h, or use the suggestion buttons.`);
    const any = res.options && res.options[0];
    if (any) drawShearMoment(inp.L, any.wu, any.Vc * 0.75);
    lastResult = null;
    return;
  }

  drawShearMoment(inp.L, best.wu, 0.75 * best.Vc);
  drawDeflectionDiagram(inp.L, best);
  drawSection(inp, best);
  writeFlexure(inp, best);
  const sUsed = writeShear(inp, best);
  displayAlternatives(inp, res.options.filter(o => o.ok), best);
  displayAllDiameters(res.options);
  update3DBeam(inp, best, sUsed);
  $("bestOptionLabel").innerHTML = `🏆 CHEAPEST COMPLIANT: ${best.n} × Ø${best.db} mm${best.layers === 2 ? " (2 layers)" : ""} | As = ${best.As.toFixed(0)} mm² | φMn = ${best.phiMn.toFixed(1)} kN·m | cost ≈ $${best.cost.toFixed(0)}`;
  $("bestOptionLabel").classList.add("active");
  lastResult = { inp, best };
}

function writeFlexure(inp, r) {
  $("outputFlexure").innerHTML =
`═══════════════════════════════════════════
📊 LOADS (ACI 318-19 §5.3.1)
═══════════════════════════════════════════
Span L = ${inp.L.toFixed(2)} m,  b × h = ${inp.b} × ${inp.h} mm
Dead load D = ${r.D.toFixed(2)} kN/m (incl. self-weight ${r.sw.toFixed(2)})
Live load L = ${inp.wL.toFixed(2)} kN/m
wu = max(1.4D, 1.2D + 1.6L) = ${r.wu.toFixed(2)} kN/m
Mu = wu L²/8 = ${r.Mu.toFixed(1)} kN·m

═══════════════════════════════════════════
🏆 FLEXURE (§22.2, §21.2.2, §9.6.1)
═══════════════════════════════════════════
Bars: ${r.n} × Ø${r.db} mm in ${r.layers} layer(s)
As = ${r.As.toFixed(0)} mm²  (required for strength ${isNaN(r.AsReq) ? "–" : r.AsReq.toFixed(0)}, As,min ${r.AsMin.toFixed(0)})
d = ${r.d.toFixed(1)} mm,  dt = ${r.dt.toFixed(1)} mm,  β1 = ${r.beta1.toFixed(3)}
a = ${r.a.toFixed(1)} mm,  εt = ${r.epsT.toFixed(4)}  → φ = ${r.phi.toFixed(3)}  ${r.epsT >= 0.004 ? "✓ εt ≥ 0.004" : "✗"}
φMn = ${r.phiMn.toFixed(1)} kN·m ≥ Mu = ${r.Mu.toFixed(1)}  → utilization ${(r.utilization * 100).toFixed(1)}%
${inp.topOn ? `Top bars ${inp.topN} × Ø${inp.topDia} mm: used for long-term deflection (λΔ = ${r.lam.toFixed(2)});\nconservatively ignored for flexural strength.` : "No compression steel."}

═══════════════════════════════════════════
💰 QUANTITIES (one beam)
═══════════════════════════════════════════
Concrete ${r.volC.toFixed(2)} m³ | Steel ${r.steelMass.toFixed(0)} kg | Formwork ${r.form.toFixed(1)} m²
Cost ≈ $${r.cost.toFixed(0)}  (unit prices: concrete $110/m³, steel $1.10/kg, formwork $30/m²)`;
}

function writeShear(inp, r) {
  const user = inp.userSpacing;
  let txt =
`═══════════════════════════════════════════
📐 SHEAR (§22.5, §9.6.3, §9.7.6)
═══════════════════════════════════════════
Vu at d from support = ${r.Vu.toFixed(1)} kN
Vc = 0.17√f'c·b·d = ${r.Vc.toFixed(1)} kN,  φVc = ${(0.75 * r.Vc).toFixed(1)} kN
Vs required = ${r.VsReq.toFixed(1)} kN
Stirrups: ${inp.stirrupLegs}-leg Ø${inp.stirrupDia} mm @ ${r.s.toFixed(0)} mm
(min of strength, Av,min and s,max = ${r.sMax.toFixed(0)} mm; rounded down to 25 mm)
φVn = ${r.phiVn.toFixed(1)} kN ≥ Vu ✓\n`;
  let sUsed = r.s;
  if (!isNaN(user) && user > 0) {
    if (user <= r.s) { txt += `\n✅ Your spacing ${user} mm is ACCEPTABLE`; sUsed = user; }
    else txt += `\n❌ Your spacing ${user} mm is NOT acceptable (max ${r.s.toFixed(0)} mm)`;
  }
  txt += `\n\n📊 STATUS: <span class="success">✓ SAFE</span>`;
  $("shearResults").innerHTML = txt;
  return sUsed;
}

// ------------------------------------------------------------------ suggestion buttons
function readSizingInputs() {
  const inp = readInputs();
  if (["L", "wD", "wL", "fc", "fy"].some(k => isNaN(inp[k]) || inp[k] <= 0)) {
    showToast("❌ Enter span, loads, f'c and fy first.", "error");
    return null;
  }
  if (isNaN(inp.cover) || inp.cover <= 0) { inp.cover = 40; $("cover").value = 40; }
  return inp;
}

function mlSuggest() {
  const inp = readSizingInputs();
  if (!inp) return;
  if (!RCML.available()) { showToast("⚠️ ML model file not loaded.", "error"); return; }
  const t0 = performance.now();
  const p = RCML.suggest(inp.L, inp.wD, inp.wL, inp.fc, inp.fy);
  const t1 = performance.now();
  const rep = RCEngine.checkAndRepair(p.b, p.h, inp.L, inp.wD, inp.wL, inp.fc, inp.fy, engineSettings({ ...inp, b: 0 }));
  const t2 = performance.now();
  if (!rep.design) { showToast("⚠️ No compliant section found near the ML proposal.", "error"); return; }
  $("b").value = rep.b; $("h").value = rep.h;
  lastML = { b: rep.b, h: rep.h, cost: rep.design.cost };
  const warn = [];
  const oor = RCML.outOfRange(inp);
  if (oor.length) warn.push(`⚠️ Outside training range: ${oor.join(", ")} — prediction is an extrapolation.`);
  const diff = settingsDifferFromTraining(inp);
  if (diff.length) warn.push(`ℹ️ Model trained with default settings; yours differ (${diff.join(", ")}). The ACI check below still uses your settings.`);
  $("mlPanel").innerHTML =
    `<strong>⚡ ML proposal</strong> (neural network, ${(t1 - t0).toFixed(2)} ms): b ≈ ${p.b.toFixed(0)}, h ≈ ${p.h.toFixed(0)} mm, As ≈ ${p.As.toFixed(0)} mm²<br>` +
    `<strong>✔ ACI 318-19 check</strong> (${(t2 - t1).toFixed(1)} ms): ${rep.repairs === 0 ? "passed as proposed" : `passed after ${rep.repairs} size increase(s)`} → <strong>${rep.b} × ${rep.h} mm</strong>, ${rep.design.n}Ø${rep.design.db}, cost ≈ $${rep.design.cost.toFixed(0)}` +
    (warn.length ? `<br>${warn.join("<br>")}` : "");
  $("mlPanel").style.display = "block";
  runDesign();
}

function exactOptimum() {
  const inp = readSizingInputs();
  if (!inp) return;
  const t0 = performance.now();
  const res = RCEngine.optimalDesign(inp.L, inp.wD, inp.wL, inp.fc, inp.fy, engineSettings({ ...inp, b: 0 }));
  const dt = performance.now() - t0;
  if (!res.design) { showToast(`⚠️ No compliant design in the search space (${res.reason}).`, "error"); return; }
  const d = res.design;
  $("b").value = d.b; $("h").value = d.h;
  let cmp = "";
  if (lastML) {
    const gap = (lastML.cost / d.cost - 1) * 100;
    cmp = `<br>ML + check gave ${lastML.b} × ${lastML.h} mm at $${lastML.cost.toFixed(0)} → ${gap < 0.05 ? "same as the optimum" : `${gap.toFixed(1)}% above the optimum`}.`;
  }
  $("mlPanel").innerHTML = `<strong>🔍 Exact optimum</strong> (exhaustive search of ${res.nCandidates.toLocaleString()} candidates, ${dt.toFixed(0)} ms): <strong>${d.b} × ${d.h} mm</strong>, ${d.n}Ø${d.db}, cost ≈ $${d.cost.toFixed(0)}${cmp}`;
  $("mlPanel").style.display = "block";
  runDesign();
}

// ------------------------------------------------------------------ export
function exportCSV() {
  if (!lastResult) { showToast("Run a design first.", "error"); return; }
  const { inp, best: r } = lastResult;
  const rows = [
    ["Quantity", "Value", "Unit"],
    ["Span L", inp.L, "m"], ["Width b", inp.b, "mm"], ["Depth h", inp.h, "mm"], ["Cover", inp.cover, "mm"],
    ["Superimposed dead load", inp.wD, "kN/m"], ["Live load", inp.wL, "kN/m"], ["Self-weight", r.sw.toFixed(3), "kN/m"],
    ["f'c", inp.fc, "MPa"], ["fy", inp.fy, "MPa"], ["wu", r.wu.toFixed(3), "kN/m"], ["Mu", r.Mu.toFixed(2), "kN.m"],
    ["Bottom bars", `${r.n} x D${r.db} (${r.layers} layer)`, ""], ["As provided", r.As.toFixed(0), "mm2"],
    ["As required (strength)", isNaN(r.AsReq) ? "" : r.AsReq.toFixed(0), "mm2"], ["As,min", r.AsMin.toFixed(0), "mm2"],
    ["d", r.d.toFixed(1), "mm"], ["eps_t", r.epsT.toFixed(5), ""], ["phi", r.phi.toFixed(3), ""],
    ["phiMn", r.phiMn.toFixed(2), "kN.m"], ["Utilization Mu/phiMn", r.utilization.toFixed(3), ""],
    ["Vu at d", r.Vu.toFixed(2), "kN"], ["Vc", r.Vc.toFixed(2), "kN"], ["Stirrups", `${inp.stirrupLegs}-leg D${inp.stirrupDia} @ ${r.s}`, "mm"],
    ["phiVn", r.phiVn.toFixed(2), "kN"], ["Immediate live-load deflection", r.deflLive.toFixed(2), "mm"],
    ["Live-load limit", r.limitLiveMm.toFixed(2), "mm"], ["Long-term + live deflection", r.deflLT.toFixed(2), "mm"],
    ["Long-term limit", isFinite(r.limitLTmm) ? r.limitLTmm.toFixed(2) : "not checked", "mm"],
    ["Concrete", r.volC.toFixed(3), "m3"], ["Steel", r.steelMass.toFixed(1), "kg"], ["Formwork", r.form.toFixed(2), "m2"],
    ["Cost estimate", r.cost.toFixed(0), "USD"], ["Design code", "ACI 318-19", ""],
  ];
  const csv = rows.map(row => row.map(v => `"${String(v).replace(/"/g, '""')}"`).join(",")).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  a.download = `rc_beam_${inp.b}x${inp.h}_L${inp.L}.csv`;
  a.click();
}

// ------------------------------------------------------------------ drawing
function drawShearMoment(L, wu, phiVc) {
  const s = $("shearCanvas").getContext("2d");
  const m = $("momentCanvas").getContext("2d");
  s.clearRect(0, 0, s.canvas.width, s.canvas.height);
  m.clearRect(0, 0, m.canvas.width, m.canvas.height);
  const R = wu * L / 2, pts = 60, xs = [], Vs = [], Ms = [];
  let Vmax = 0, Mmax = 0;
  for (let i = 0; i <= pts; i++) {
    const x = L * i / pts, V = R - wu * x, M = R * x - wu * x * x / 2;
    xs.push(x); Vs.push(V); Ms.push(M);
    Vmax = Math.max(Vmax, Math.abs(V)); Mmax = Math.max(Mmax, Math.abs(M));
  }
  function diag(ctx, ys, ymax, label, color) {
    const w = ctx.canvas.width, h = ctx.canvas.height;
    if (!ymax) return;
    ctx.strokeStyle = color; ctx.lineWidth = 2.5; ctx.beginPath();
    xs.forEach((x, i) => {
      const xp = (x / L) * (w - 60) + 30, yp = h / 2 - (ys[i] / ymax) * (h / 2 - 25);
      i ? ctx.lineTo(xp, yp) : ctx.moveTo(xp, yp);
    });
    ctx.stroke();
    ctx.strokeStyle = "#6b7280"; ctx.lineWidth = 1; ctx.beginPath();
    ctx.moveTo(30, h / 2); ctx.lineTo(w - 30, h / 2); ctx.stroke();
    ctx.fillStyle = "#e5e7eb"; ctx.font = "10px system-ui";
    ctx.fillText(label, 10, 15); ctx.fillText(`max = ${ymax.toFixed(1)}`, w - 80, 15);
  }
  diag(s, Vs, Vmax, "Shear V (kN)", "#f97316");
  diag(m, Ms, Mmax, "Moment M (kN·m)", "#4ade80");
  if (phiVc > 0 && Vmax > 0) {
    const y = s.canvas.height / 2 - (phiVc / Vmax) * (s.canvas.height / 2 - 25);
    if (y > 10 && y < s.canvas.height - 10) {
      s.beginPath(); s.strokeStyle = "#fbbf24"; s.lineWidth = 2; s.setLineDash([8, 6]);
      s.moveTo(30, y); s.lineTo(s.canvas.width - 30, y); s.stroke(); s.setLineDash([]);
      s.fillStyle = "#fbbf24"; s.font = "9px system-ui"; s.fillText(`φVc = ${phiVc.toFixed(1)} kN`, s.canvas.width - 110, y - 3);
    }
  }
}

function drawDeflectionDiagram(L, r) {
  const ctx = $("deflectionCanvas").getContext("2d");
  const w = ctx.canvas.width, h = ctx.canvas.height;
  ctx.clearRect(0, 0, w, h);
  const mg = { l: 40, r: 30, t: 20, b: 30 }, pw = w - mg.l - mg.r, ph = h - mg.t - mg.b, base = mg.t + ph;
  const worst = Math.max(r.ratioLive, r.ratioLT);
  const show = r.ratioLT >= r.ratioLive ? r.deflLT : r.deflLive;
  const amp = ph * 0.8 * Math.min(worst, 1.2) / 1.2;
  ctx.fillStyle = "#e5e7eb"; ctx.font = "9px system-ui";
  ctx.fillText("Deflected shape (exaggerated)", mg.l, mg.t - 5);
  ctx.strokeStyle = "#6b7280"; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(mg.l, mg.t + 10); ctx.lineTo(w - mg.r, mg.t + 10); ctx.stroke();
  ctx.strokeStyle = "#fbbf24"; ctx.lineWidth = 2.5; ctx.beginPath();
  for (let i = 0; i <= 40; i++) {
    const xn = i / 40, xp = mg.l + xn * pw, yp = mg.t + 10 + amp * 4 * xn * (1 - xn);
    i ? ctx.lineTo(xp, yp) : ctx.moveTo(xp, yp);
  }
  ctx.stroke();
  ctx.fillStyle = "#e5e7eb"; ctx.font = "9px system-ui";
  ctx.fillText(`Δ = ${show.toFixed(1)} mm`, mg.l + pw / 2 - 25, Math.min(base, mg.t + 10 + amp) + 14);

  const ok = r.ratioLive <= 1 && r.ratioLT <= 1;
  $("deflectionStatus").className = `deflection-status ${ok ? "pass" : "fail"}`;
  $("deflectionStatus").innerHTML =
    `${ok ? "✅" : "❌"} Live load: Δ = ${r.deflLive.toFixed(1)} ≤ ${r.limitLiveMm.toFixed(1)} mm` +
    (isFinite(r.limitLTmm) ? `<br>Long-term (λΔ = ${r.lam.toFixed(2)}) + live: Δ = ${r.deflLT.toFixed(1)} ≤ ${r.limitLTmm.toFixed(1)} mm` : "");
  const pct = Math.min(100, worst * 100);
  $("deflectionBar").style.width = `${pct}%`;
  $("deflectionRatio").innerHTML = `${pct.toFixed(0)}%`;
}

function barPositions(inp, r, scale, x0, bw) {
  // returns [{x, layer}] in canvas units for the bottom bars
  const coverPx = (inp.cover + inp.stirrupDia) * scale, dbPx = r.db * scale;
  const layer1 = Math.min(r.n, r.perLayer), layer2 = r.n - layer1;
  const pos = [];
  const place = (k, layer) => {
    const usable = bw - 2 * coverPx - dbPx;
    for (let i = 0; i < k; i++) pos.push({ x: x0 + coverPx + dbPx / 2 + (k > 1 ? usable * i / (k - 1) : usable / 2), layer });
  };
  place(layer1, 1);
  if (layer2 > 0) place(layer2, 2);
  return pos;
}

function drawSection(inp, r) {
  const canvas = $("sectionCanvas"), ctx = canvas.getContext("2d");
  const W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  const scale = Math.min((W - 40) / inp.b, (H - 40) / inp.h);
  const bw = inp.b * scale, bh = inp.h * scale, x0 = (W - bw) / 2, y0 = (H - bh) / 2;
  ctx.strokeStyle = "#e5e7eb"; ctx.lineWidth = 2; ctx.strokeRect(x0, y0, bw, bh);
  const c = inp.cover * scale, st = inp.stirrupDia * scale;
  ctx.strokeStyle = "#fbbf24"; ctx.lineWidth = Math.max(1, st); ctx.strokeRect(x0 + c + st / 2, y0 + c + st / 2, bw - 2 * c - st, bh - 2 * c - st);
  const dbPx = r.db * scale;
  const yRow1 = y0 + bh - c - st - dbPx / 2;
  const yRow2 = yRow1 - dbPx - Math.max(25, r.db) * scale;
  for (const p of barPositions(inp, r, scale, x0, bw)) {
    ctx.beginPath(); ctx.arc(p.x, p.layer === 1 ? yRow1 : yRow2, dbPx / 2, 0, 2 * Math.PI);
    ctx.fillStyle = "#f97316"; ctx.fill();
  }
  const topDia = inp.topOn ? inp.topDia : 12, topN = inp.topOn ? inp.topN : 2;
  const tPx = topDia * scale, yTop = y0 + c + st + tPx / 2, usable = bw - 2 * (c + st) - tPx;
  for (let i = 0; i < topN; i++) {
    ctx.beginPath(); ctx.arc(x0 + c + st + tPx / 2 + (topN > 1 ? usable * i / (topN - 1) : usable / 2), yTop, tPx / 2, 0, 2 * Math.PI);
    ctx.fillStyle = inp.topOn ? "#60a5fa" : "#64748b"; ctx.fill();
  }
  ctx.fillStyle = "#fbbf24"; ctx.font = "bold 9px system-ui";
  ctx.fillText(`${r.n} Ø${r.db} bottom${r.layers === 2 ? " (2 layers)" : ""}`, 6, 14);
  ctx.fillStyle = inp.topOn ? "#60a5fa" : "#94a3b8";
  ctx.fillText(inp.topOn ? `${topN} Ø${topDia} top (compression)` : "2 Ø12 top (hangers)", 6, 28);
}

function displayAlternatives(inp, opts, best) {
  const box = $("alternativesList");
  box.innerHTML = "";
  opts.slice(0, 15).forEach(o => {
    const card = document.createElement("div");
    card.className = "alternative-card" + (o === best ? " selected" : "");
    card.innerHTML = `<h3>${o.n} × Ø${o.db} mm${o.layers === 2 ? " (2 layers)" : ""}</h3>
      <p><strong>As</strong> = ${o.As.toFixed(0)} mm² | <strong>φMₙ</strong> = ${o.phiMn.toFixed(1)} kN·m</p>
      <p><strong>Utilization</strong> = ${(o.utilization * 100).toFixed(1)}% | <strong>Cost</strong> ≈ $${o.cost.toFixed(0)}</p>
      <p><strong>Available:</strong> ${barInfo[o.db] || ""}</p>
      <p class="efficiency">${o === best ? "🏆 CHEAPEST" : `+$${(o.cost - best.cost).toFixed(0)} vs cheapest`}</p>`;
    card.onclick = () => {
      drawSection(inp, o);
      update3DBeam(inp, o, o.s);
      $("bestOptionLabel").innerHTML = `📌 Selected: ${o.n} × Ø${o.db} mm | As = ${o.As.toFixed(0)} mm² | φMn = ${o.phiMn.toFixed(1)} kN·m`;
      document.querySelectorAll(".alternative-card").forEach(c => c.classList.remove("selected"));
      card.classList.add("selected");
    };
    box.appendChild(card);
  });
  if (!opts.length) box.innerHTML = '<div class="placeholder-full">No compliant option</div>';
}

function displayAllDiameters(all) {
  const box = $("allDiametersList");
  box.innerHTML = "";
  for (const db of RCEngine.DEFAULTS.barDias) {
    const ok = all.filter(o => o.db === db && o.ok).sort((a, b) => a.n - b.n)[0];
    const any = all.some(o => o.db === db);
    const card = document.createElement("div");
    card.className = "diameter-card";
    card.innerHTML = `<h3>Ø${db} mm</h3><p><strong>Area:</strong> ${RCEngine.barArea(db).toFixed(1)} mm² | ${barInfo[db] || ""}</p>` +
      (ok ? `<p class="available">✓ WORKS</p><p>Minimum: ${ok.n} bars → As = ${ok.As.toFixed(0)} mm²${ok.layers === 2 ? " (2 layers)" : ""}</p>`
          : `<p class="not-available">✗ ${any ? "No compliant number of bars" : "Does not fit"}</p>`);
    box.appendChild(card);
  }
}

// ------------------------------------------------------------------ 3D view (Three.js)
function init3D() {
  const box = $("viewer3d");
  if (!box || typeof THREE === "undefined") return;
  box.innerHTML = "";
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0a0f1c);
  camera = new THREE.PerspectiveCamera(45, box.clientWidth / box.clientHeight, 0.1, 1000);
  camera.position.set(4, 3, 5); camera.lookAt(0, 0, 0);
  renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setSize(box.clientWidth, box.clientHeight);
  box.appendChild(renderer.domElement);
  controls = new THREE.OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  scene.add(new THREE.AmbientLight(0x606080));
  const light = new THREE.DirectionalLight(0xffffff, 1); light.position.set(5, 10, 7); scene.add(light);
  const grid = new THREE.GridHelper(12, 24, 0x335588, 0x224466); grid.position.y = -0.7; scene.add(grid);
  (function loop() { requestAnimationFrame(loop); controls.update(); renderer.render(scene, camera); })();
}

function update3DBeam(inp, r, spacing) {
  if (typeof THREE === "undefined") return;
  if (!scene) init3D();
  if (currentBeamGroup) scene.remove(currentBeamGroup);
  const g = new THREE.Group();
  const L = inp.L, b = inp.b / 1000, h = inp.h / 1000, c = (inp.cover + inp.stirrupDia) / 1000;
  const geo = new THREE.BoxGeometry(L, h, b);
  g.add(new THREE.Mesh(geo, new THREE.MeshPhongMaterial({ color: 0x88aaff, transparent: true, opacity: 0.22, side: THREE.DoubleSide })));
  g.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: 0x88aaff })));
  const bar = (dia, y, z, color) => {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(dia / 2000, dia / 2000, L, 16), new THREE.MeshPhongMaterial({ color }));
    m.rotation.z = Math.PI / 2; m.position.set(0, y, z); g.add(m);
  };
  const zs = (k, dia) => Array.from({ length: k }, (_, i) => {
    const usable = b - 2 * c - dia / 1000;
    return -b / 2 + c + dia / 2000 + (k > 1 ? usable * i / (k - 1) : usable / 2);
  });
  const n1 = Math.min(r.n, r.perLayer), n2 = r.n - n1;
  const y1 = -h / 2 + c + r.db / 2000, y2 = y1 + (r.db + Math.max(25, r.db)) / 1000;
  zs(n1, r.db).forEach(z => bar(r.db, y1, z, 0xff6600));
  zs(n2, r.db).forEach(z => bar(r.db, y2, z, 0xff6600));
  const tDia = inp.topOn ? inp.topDia : 12, tN = inp.topOn ? inp.topN : 2;
  zs(tN, tDia).forEach(z => bar(tDia, h / 2 - c - tDia / 2000, z, inp.topOn ? 0x44aaff : 0x94a3b8));
  const sp = (spacing || 200) / 1000, cs = inp.cover / 1000;
  for (let x = -L / 2 + 0.05; x <= L / 2; x += sp) {
    const pts = [[-h / 2 + cs, -b / 2 + cs], [-h / 2 + cs, b / 2 - cs], [h / 2 - cs, b / 2 - cs], [h / 2 - cs, -b / 2 + cs], [-h / 2 + cs, -b / 2 + cs]]
      .map(([y, z]) => new THREE.Vector3(x, y, z));
    g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0xffaa44 })));
  }
  scene.add(g);
  currentBeamGroup = g;
}

function reset3DView() { if (camera) { camera.position.set(4, 3, 5); controls.target.set(0, 0, 0); controls.update(); } }
function toggleWireframe3D() {
  if (!currentBeamGroup) return;
  wireframeMode = !wireframeMode;
  currentBeamGroup.children.forEach(ch => { if (ch.isMesh) ch.material.wireframe = wireframeMode; });
}
function screenshot3D() {
  if (!renderer) return;
  const a = document.createElement("a"); a.download = "beam_3d_view.png"; a.href = renderer.domElement.toDataURL("image/png"); a.click();
}

// ------------------------------------------------------------------ misc UI
function showToast(message, type = "success") {
  document.querySelectorAll(".toast-suggestion").forEach(t => t.remove());
  const t = document.createElement("div");
  t.className = "toast-suggestion" + (type === "error" ? " toast-error" : "");
  t.innerHTML = `<span>${message}</span><button onclick="this.parentNode.remove()">✕</button>`;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 7000);
}

function drawEmptyState() {
  const ctx = $("sectionCanvas").getContext("2d");
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.fillStyle = "#6b7280"; ctx.fillText("No data", ctx.canvas.width / 2 - 20, ctx.canvas.height / 2);
  $("alternativesList").innerHTML = '<div class="placeholder-full">Enter values to see compliant reinforcement options</div>';
  $("allDiametersList").innerHTML = '<div class="placeholder-full">Enter values to see which bar diameters work</div>';
  $("shearResults").innerHTML = '<div class="placeholder-full">Enter values to see shear design results</div>';
  $("bestOptionLabel").innerHTML = "Waiting for input..."; $("bestOptionLabel").classList.remove("active");
  $("outputFlexure").innerHTML = 'Enter values and click "Design Beam".';
  $("deflectionStatus").className = "deflection-status waiting"; $("deflectionStatus").innerHTML = "Waiting for input...";
  $("deflectionBar").style.width = "0%"; $("deflectionRatio").innerHTML = "0%";
}

function resetForm() {
  ["span", "wD", "wL", "b", "h", "fc", "fy", "stirrupSpacing"].forEach(id => $(id).value = "");
  $("cover").value = "40"; $("fyStirrup").value = "420"; $("stirrupDia").value = "10"; $("stirrupLegs").value = "2";
  $("memberType").value = "floor_not_damaged"; $("includeSelfWeight").checked = true; $("includeTopBars").checked = false;
  toggleTopBars(); setError(""); $("mlPanel").style.display = "none"; lastML = null; lastResult = null;
  drawEmptyState();
  ["shearCanvas", "momentCanvas", "deflectionCanvas"].forEach(id => { const c = $(id); c.getContext("2d").clearRect(0, 0, c.width, c.height); });
  if (currentBeamGroup) { scene.remove(currentBeamGroup); currentBeamGroup = null; }
}

window.addEventListener("DOMContentLoaded", () => {
  $("includeTopBars").addEventListener("change", toggleTopBars);
  toggleTopBars();
  drawEmptyState();
  init3D();
});
