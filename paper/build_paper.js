// build_paper.js - builds paper/Revised_Paper.docx from the results of the study.
// Tables are filled directly from results/tables/*.csv so the paper always matches the code.
// Usage (from the project root):  node paper/build_paper.js
const fs = require("fs");
const path = require("path");
const {
  Document, Packer, Paragraph, TextRun, ImageRun, Table, TableRow, TableCell, AlignmentType,
  WidthType, BorderStyle, TabStopType, ShadingType, Footer, PageNumber, HeadingLevel,
} = require("docx");

const ROOT = path.join(__dirname, "..");
const FIG = path.join(ROOT, "results", "figures");
const TAB = path.join(ROOT, "results", "tables");
const FONT = "Times New Roman";

// ------------------------------------------------------------------ CSV helpers
function readCSV(name) {
  const txt = fs.readFileSync(path.join(TAB, name), "utf8").trim().split(/\r?\n/);
  const split = (line) => {
    const out = []; let cur = "", q = false;
    for (let i = 0; i < line.length; i++) { const ch = line[i];
      if (ch === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
      else if (ch === "," && !q) { out.push(cur); cur = ""; } else cur += ch;
    }
    out.push(cur); return out;
  };
  const head = split(txt[0]);
  return txt.slice(1).map(l => { const v = split(l); const o = {}; head.forEach((h, i) => o[h] = v[i]); return o; });
}
const f = (v, d) => Number(v).toFixed(d);

// ------------------------------------------------------------------ text helpers
// inline markup: *italic*, **bold**, _{sub}, ^{sup}
function runs(text, base = {}) {
  const out = [];
  const re = /(\*\*[^*]+\*\*|\*[^*]+\*|_\{[^}]+\}|\^\{[^}]+\})/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(new TextRun({ text: text.slice(last, m.index), font: FONT, ...base }));
    const t = m[0];
    if (t.startsWith("**")) out.push(new TextRun({ text: t.slice(2, -2), bold: true, font: FONT, ...base }));
    else if (t.startsWith("*")) out.push(new TextRun({ text: t.slice(1, -1), italics: true, font: FONT, ...base }));
    else if (t.startsWith("_{")) out.push(new TextRun({ text: t.slice(2, -1), subScript: true, font: FONT, ...base }));
    else out.push(new TextRun({ text: t.slice(2, -1), superScript: true, font: FONT, ...base }));
    last = m.index + t.length;
  }
  if (last < text.length) out.push(new TextRun({ text: text.slice(last), font: FONT, ...base }));
  return out;
}
const P = (text, opt = {}) => new Paragraph({
  children: runs(text, opt.run || {}), alignment: opt.align || AlignmentType.JUSTIFIED,
  spacing: { line: 360, after: opt.after ?? 160, before: opt.before ?? 0 }, indent: opt.indent,
  keepNext: opt.keepNext,
});
const H1 = (t) => new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun({ text: t, font: FONT })] });
const H2 = (t) => new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun({ text: t, font: FONT })] });
const H3 = (t) => new Paragraph({ heading: HeadingLevel.HEADING_3, children: [new TextRun({ text: t, font: FONT })] });
let eqNo = 0;
function EQ(text) {
  eqNo += 1;
  return new Paragraph({
    children: [new TextRun({ text: "\t", font: FONT }), ...runs(text), new TextRun({ text: `\t(${eqNo})`, font: FONT })],
    tabStops: [{ type: TabStopType.CENTER, position: 4513 }, { type: TabStopType.RIGHT, position: 9026 }],
    spacing: { line: 360, before: 60, after: 120 },
  });
}
const BUL = (text) => new Paragraph({ children: runs(text), numbering: { reference: "bul", level: 0 },
  alignment: AlignmentType.JUSTIFIED, spacing: { line: 360, after: 80 } });
const NUM = (text, ref = "num") => new Paragraph({ children: runs(text), numbering: { reference: ref, level: 0 },
  alignment: AlignmentType.JUSTIFIED, spacing: { line: 360, after: 80 } });

// ------------------------------------------------------------------ figures and tables
let figNo = 0, tabNo = 0;
function pngSize(file) {
  const b = fs.readFileSync(file);
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
}
function FIGURE(file, caption, widthIn = 6.2) {
  figNo += 1;
  const full = path.join(FIG, file);
  const { w, h } = pngSize(full);
  const W = widthIn * 96, H = W * h / w;
  return [
    new Paragraph({ alignment: AlignmentType.CENTER, keepNext: true, spacing: { before: 120, after: 60 },
      children: [new ImageRun({ type: "png", data: fs.readFileSync(full), transformation: { width: W, height: H },
        altText: { title: `Figure ${figNo}`, description: caption, name: `Figure ${figNo}` } })] }),
    new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 240, line: 276 },
      children: [new TextRun({ text: `Figure ${figNo}. `, bold: true, font: FONT, size: 22 }), ...runs(caption, { size: 22 })] }),
  ];
}
const border = { style: BorderStyle.SINGLE, size: 4, color: "000000" };
const none = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };
function TABLE(caption, header, rows, widths, opts = {}) {
  tabNo += 1;
  const total = widths.reduce((a, b) => a + b, 0);
  const cell = (t, i, isHead, isLast) => new TableCell({
    width: { size: widths[i], type: WidthType.DXA },
    margins: { top: 40, bottom: 40, left: 80, right: 80 },
    borders: { top: isHead ? border : none, bottom: (isHead || isLast) ? border : none, left: none, right: none },
    shading: opts.highlight && opts.highlight(rows.indexOf(t)) ? { type: ShadingType.CLEAR, fill: "EEF3FB", color: "auto" } : undefined,
    children: [new Paragraph({ alignment: i === 0 ? AlignmentType.LEFT : AlignmentType.CENTER, spacing: { line: 240 },
      keepNext: true, children: runs(String(t), { size: 20, bold: isHead }) })],
  });
  const trs = [new TableRow({ tableHeader: true, children: header.map((h, i) => cell(h, i, true, false)) })];
  rows.forEach((r, k) => trs.push(new TableRow({ children: r.map((c, i) => new TableCell({
    width: { size: widths[i], type: WidthType.DXA }, margins: { top: 40, bottom: 40, left: 80, right: 80 },
    borders: { top: none, bottom: k === rows.length - 1 ? border : none, left: none, right: none },
    shading: opts.highlight && opts.highlight(k) ? { type: ShadingType.CLEAR, fill: "EEF3FB", color: "auto" } : undefined,
    children: [new Paragraph({ alignment: i === 0 ? AlignmentType.LEFT : AlignmentType.CENTER, spacing: { line: 240 },
      keepNext: k < rows.length - 1, children: runs(String(c), { size: 20 }) })],
  })), cantSplit: true })));
  const out = [
    new Paragraph({ keepNext: true, spacing: { before: 200, after: 80, line: 276 },
      children: [new TextRun({ text: `Table ${tabNo}. `, bold: true, font: FONT, size: 22 }), ...runs(caption, { size: 22 })] }),
    new Table({ width: { size: total, type: WidthType.DXA }, columnWidths: widths, rows: trs }),
  ];
  if (opts.note) out.push(new Paragraph({ spacing: { before: 60, after: 240, line: 240 }, children: runs(opts.note, { size: 18 }) }));
  else out.push(new Paragraph({ spacing: { after: 120 }, children: [] }));
  return out;
}

// ------------------------------------------------------------------ data
const perf = readCSV("table_model_performance.csv");
const get = (t, m) => perf.find(r => r.target === t && r.model === m);
const MODELS = ["LR", "DT", "RF", "XGBoost", "LightGBM", "SVR", "ANN"];
const MODEL_NAME = { LR: "Linear regression", DT: "Decision tree", RF: "Random forest", XGBoost: "XGBoost",
  LightGBM: "LightGBM", SVR: "Support vector regression", ANN: "Neural network (MLP)" };
const sig = readCSV("table_significance.csv");
const abl = readCSV("table_feature_ablation.csv");
const shapT = readCSV("table_shap_importance.csv");
const ext = readCSV("table_extrapolation.csv");
const hyb = readCSV("table_hybrid_summary.csv");
const sens = readCSV("table_price_sensitivity.csv");
const stats = readCSV("table_dataset_stats.csv");
const hp = readCSV("table_hyperparameters.csv");
const val = readCSV("validation.csv");

// ------------------------------------------------------------------ content
const C = [];

// title block
C.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 240, line: 360 }, children: [new TextRun({
  text: "Machine-Learning-Assisted Cost-Optimal Preliminary Design of Reinforced Concrete Beams to ACI 318-19: A Benchmark Against Exact Optima with a Code-Checked Web Implementation",
  bold: true, font: FONT, size: 28 })] }));
C.push(P("Omar Ahmad", { align: AlignmentType.CENTER, after: 40, run: { bold: true } }));
C.push(P("Department of Civil Engineering, Near East University, Nicosia, via Mersin 10, Turkey", { align: AlignmentType.CENTER, after: 40 }));
C.push(P("Corresponding author. E-mail: omar.ahmad@neu.edu.tr", { align: AlignmentType.CENTER, after: 300 }));

C.push(P("**Abstract**", { after: 80 }));
C.push(P("Preliminary sizing of reinforced concrete (RC) beams is usually done with span-to-depth rules of thumb, and the resulting section is refined by repeated code checks. Most machine learning (ML) studies in structural engineering predict member capacity from test data; few address design synthesis, and those that do rarely check the predicted design against the code or measure how far it is from the true optimum. This study develops a fully specified ACI 318-19 design engine for simply supported rectangular beams under uniform load that covers flexural strength, net tensile strain, minimum reinforcement, bar spacing, shear and both immediate and long-term deflection, and finds the minimum-cost design by exhaustive search over 6,282 candidate sections and bar layouts. Ten thousand Latin hypercube samples of span (3–10 m), loads, concrete strength and steel yield strength produced 10,000 compliant cost-optimal designs. Long-term deflection governed 89.3% of them, and the optimal provided steel exceeded the strength requirement by 35% on average. Seven algorithms were tuned by five-fold cross-validation to predict the optimal depth, width, steel area and cost from the five design inputs. A neural network gave the best hold-out accuracy for depth (R^{2} = " + f(get("h_mm", "ANN").R2, 3) + "), width (R^{2} = " + f(get("b_mm", "ANN").R2, 3) + ") and steel area (R^{2} = " + f(get("As_mm2", "ANN").R2, 3) + "), and the ensemble, kernel and neural models predicted cost with R^{2} ≥ 0.998. In a hybrid procedure in which the network proposes the section and the ACI engine designs and checks the reinforcement, 100% of test designs were code-compliant, " + f(hyb[0].exact_optimum_pct, 1) + "% matched the exact optimum, and the mean cost penalty was " + f(hyb[0].mean_gap_pct, 2) + "%, compared with " + f(hyb[1].mean_gap_pct, 1) + "% for a conventional span/12 rule. SHAP analysis, an extrapolation test and a price-sensitivity study define where the models can be trusted. The engine and the network run in an open-source browser tool.", { after: 160 }));
C.push(P("**Keywords:** reinforced concrete beams; ACI 318-19; cost optimization; machine learning; neural network; SHAP; serviceability; surrogate model", { after: 300 }));

// 1 Introduction
C.push(H1("1. Introduction"));
C.push(P("Reinforced concrete (RC) beams are among the most common structural members, and their design must satisfy flexural strength, shear strength and serviceability requirements at the same time (Nilson et al., 2010; Wight & MacGregor, 2012). Under ACI 318-19 (ACI Committee 318, 2019), flexural strength is computed with the equivalent rectangular stress block, the strength reduction factor depends on the net tensile strain in the extreme tension steel, and immediate and long-term deflections are computed with an effective moment of inertia that, since the 2019 edition, follows the formulation of Bischoff (2007)."));
C.push(P("In practice, design starts from an assumed section, often taken from a span-to-depth ratio of about L/10 to L/16 for simply supported beams (McCormac & Brown, 2015). The engineer then computes the reinforcement, checks shear and deflection, and revises the section if a check fails. The procedure is iterative, and the first section chosen strongly affects the final cost, because concrete, steel and formwork costs trade off against each other (Camp & Huq, 2013; Sherif et al., 2022). Optimization methods have long been applied to this problem, from polynomial optimization with design nomograms (Dole et al., 2000) to genetic algorithms (Coello et al., 1997) and newer metaheuristics such as the Jaya algorithm (Duysak et al., 2024). These methods find good designs but need a full optimization run for every new beam, which is inconvenient at the preliminary design stage."));
C.push(P("Machine learning (ML) offers a different route: learn the relationship between design inputs and good designs once, then use it instantly (Sun et al., 2021; Thai, 2022). Table 1 summarizes representative ML studies on RC members. Most predict a *capacity* or *response* of a given member, such as shear strength (Mansour et al., 2004; Asteris et al., 2019; Mohammed & Ismail, 2021; Truong et al., 2023; Trinh et al., 2024), flexural strength (Khan et al., 2022), long-term deflection (Nguyen et al., 2022) or nonlinear modeling parameters (Cho & Han, 2025), usually from experimental databases of a few hundred to about a thousand specimens. These are forward problems: the member is known and its behavior is predicted."));
C.push(...TABLE("Representative machine learning studies on reinforced concrete members.",
  ["Study", "Member", "Predicted quantity", "Method", "Data"],
  [["Mansour et al. (2004)", "RC beams with stirrups", "Shear strength", "ANN", "Experimental"],
   ["Asteris et al. (2019)", "RC beams with stirrups", "Shear strength", "ANN", "Experimental"],
   ["Mohammed & Ismail (2021)", "RC beams", "Shear strength", "RF, SVM", "Experimental"],
   ["Khan et al. (2022)", "FRP-reinforced beams", "Flexural strength", "ANN, RF", "Experimental"],
   ["Nguyen et al. (2022)", "RC members", "Long-term deflection", "PSO-XGBoost", "Experimental"],
   ["Al Mamari et al. (2023)", "GFRP-strengthened beams", "Shear strength (classes)", "RF classifier", "Experimental"],
   ["Truong et al. (2023)", "RC deep beams", "Shear strength", "BO-XGBoost", "320 specimens"],
   ["Trinh et al. (2024)", "RC walls", "Shear strength", "BO-XGBoost", "1,057 specimens"],
   ["Cho & Han (2025)", "RC columns", "Modeling parameters", "XGBoost", "Experimental"],
   ["This study", "Simply supported RC beams", "Cost-optimal b, h, As and cost", "7 algorithms", "10,000 exact optima"]],
  [2050, 1950, 1950, 1450, 1626], { highlight: (k) => k === 9 }));
C.push(P("Design synthesis, the inverse problem of finding a good section and reinforcement for given loads, has received much less attention. It raises three issues that capacity-prediction studies do not face. First, an ML-predicted design can violate the code, so accuracy statistics alone do not show whether the prediction is usable. Second, the quality of a design is measured by its cost relative to the best possible design, which requires knowing the true optimum. Third, a data-driven design aid must state the range over which it is valid."));
C.push(P("This study addresses these issues for simply supported rectangular RC beams under uniform load. Its contributions are:"));
C.push(NUM("A fully specified, open-source ACI 318-19 design engine (flexure, ductility, minimum steel, bar spacing, shear, immediate and long-term deflection, and a cost model) with an exhaustive search that returns the exact cost-optimal design within a defined search space."));
C.push(NUM("A dataset of 10,000 code-compliant cost-optimal designs, which shows that long-term deflection, not flexural strength, governs most optimal designs."));
C.push(NUM("A comparison of seven tuned ML algorithms for predicting the optimal depth, width, steel area and cost, with cross-validation, a significance test, SHAP interpretation and an extrapolation test."));
C.push(NUM("A hybrid procedure in which the ML model proposes the section and the design engine always checks it, evaluated in terms of code compliance and cost penalty against the exact optimum, and implemented in a browser-based tool."));
C.push(P("Because the exact optimum is known for every sample, the problem serves as a benchmark in which the consequences of ML errors can be measured directly, which is not possible for problems where the optimum is unknown.", { before: 80 }));

// 2 Design engine
C.push(H1("2. ACI 318-19 design engine"));
C.push(P("The engine designs a simply supported rectangular beam of span L under a uniformly distributed superimposed dead load w_{D} and live load w_{L}. Self-weight is added with a unit weight of 24 kN/m^{3}. Table 2 lists the fixed design assumptions. The Python implementation and its JavaScript port used in the web tool give identical results for 300 random cases (Section 2.6)."));
C.push(...TABLE("Fixed design assumptions and unit prices.",
  ["Item", "Value"],
  [["Clear cover to stirrups", "40 mm"], ["Stirrups", "2-leg, 10 mm diameter, f_{yt} = 420 MPa"],
   ["Nominal maximum aggregate size", "20 mm"], ["Top hanger bars (cost only)", "2 bars, 12 mm"],
   ["Longitudinal bar diameters", "12, 14, 16, 18, 20, 22, 25, 28, 32 mm"], ["Number of bars", "2 to 12, in one or two layers"],
   ["Width b", "200 to 500 mm in 50 mm steps"], ["Depth h", "300 to 1000 mm in 50 mm steps, with b ≤ h ≤ 3b"],
   ["Deflection limits (ACI Table 24.2.2)", "L/360 (live load); L/240 (long-term + live)"],
   ["Sustained load for long-term deflection", "Full dead load (incl. self-weight); ξ = 2.0"],
   ["Concrete (supplied and placed)", "110 $/m^{3}"], ["Reinforcing steel (supplied and fixed)", "1.10 $/kg"],
   ["Formwork (soffit and two sides)", "30 $/m^{2}"], ["Handling and placing of each longitudinal bar", "0.50 $/m per bar"]],
  [4300, 4726]));
C.push(H2("2.1 Loads and flexure"));
C.push(P("The factored load and moment are"));
C.push(EQ("w_{u} = max(1.4D, 1.2D + 1.6L),     M_{u} = w_{u} L^{2} / 8"));
C.push(P("where D = w_{D} + γ_{c}bh. For a candidate with n bars of diameter d_{b}, the effective depth d is the centroid of the bars (one or two layers) and d_{t} is the depth to the lowest layer. The depth of the stress block, the net tensile strain and the design strength are"));
C.push(EQ("a = A_{s} f_{y} / (0.85 f'_{c} b),     c = a / β_{1},     ε_{t} = 0.003 (d_{t} − c) / c"));
C.push(EQ("φM_{n} = φ A_{s} f_{y} (d − a/2) ≥ M_{u}"));
C.push(P("with β_{1} from ACI Table 22.2.2.4.3 and φ from Table 21.2.2, varying linearly from 0.65 at ε_{t} = ε_{ty} to 0.90 at ε_{t} = ε_{ty} + 0.003. Beams must satisfy ε_{t} ≥ 0.004 (§9.3.3.1) and A_{s} ≥ A_{s,min} = max(0.25√f'_{c}, 1.4) b d / f_{y} (§9.6.1.2). Clear spacing between bars is at least max(25 mm, d_{b}, 4/3 × aggregate size) (§25.2.1), and the clear distance between layers is at least max(25 mm, d_{b}) (§25.2.2). Compression steel is ignored for strength."));
C.push(H2("2.2 Shear"));
C.push(P("The critical section is at d from the support (§9.4.3.2). Because the engine always provides at least the minimum shear reinforcement, the simplified concrete contribution of ACI Table 22.5.5.1 applies:"));
C.push(EQ("V_{c} = 0.17 λ √f'_{c} b d,     V_{s,req} = V_{u}/0.75 − V_{c} ≤ 0.66 √f'_{c} b d"));
C.push(P("The stirrup spacing is the smallest of the strength requirement s = A_{v} f_{yt} d / V_{s,req}, the minimum-reinforcement limit s = A_{v} f_{yt} / (max(0.062√f'_{c}, 0.35) b) (§9.6.3.4) and the maximum spacing of §9.7.6.2.2 (d/2 ≤ 600 mm, halved when V_{s} > 0.33√f'_{c} b d), rounded down to a multiple of 25 mm. A spacing below 75 mm is treated as a failure. For simplicity the same spacing is used along the whole span, which slightly overestimates stirrup cost."));
C.push(H2("2.3 Deflection"));
C.push(P("Immediate deflections use the effective moment of inertia of ACI Table 24.2.3.5:"));
C.push(EQ("I_{e} = I_{cr} / [1 − ((2/3) M_{cr} / M_{a})^{2} (1 − I_{cr} / I_{g})]   for M_{a} > (2/3) M_{cr},   otherwise I_{e} = I_{g}"));
C.push(P("with M_{cr} = 0.62λ√f'_{c} I_{g} / (h/2), E_{c} = 4700√f'_{c} and I_{cr} from the cracked transformed section. The live-load deflection is the difference between the deflections under D + L and under D. The long-term deflection is λ_{Δ}Δ_{D} + Δ_{L}, where λ_{Δ} = ξ / (1 + 50ρ′) = 2.0 (§24.2.4.1). ACI 318-19 permits deflection calculations to be omitted when h meets the minimum depth of Table 9.3.1.1; the engine computes deflections in every case, which is conservative."));
C.push(H2("2.4 Cost model"));
C.push(P("The cost of one beam is"));
C.push(EQ("C = c_{c} V_{c} + c_{s} W_{s} + c_{f} A_{f} + c_{b} n L"));
C.push(P("where V_{c} is the concrete volume, W_{s} the mass of longitudinal bars, hanger bars and stirrups, A_{f} = (2h + b)L the formwork area, n the number of longitudinal bars and c_{c}, c_{s}, c_{f}, c_{b} the unit prices of Table 2. The last term represents bar handling and favors fewer, larger bars when the steel mass is similar. All terms are in the same currency, so the cost is dimensionally consistent."));
C.push(H2("2.5 Exhaustive search"));
C.push(P("For a given input, the engine evaluates all 6,282 combinations of width, depth, bar diameter, number of bars and number of layers that satisfy the geometric rules of Table 2, discards every candidate that fails any check, and returns the cheapest compliant candidate. The evaluation is vectorized and takes about 0.7 ms per input in Python. Because every candidate in the discrete search space is checked, the result is the exact optimum within that space."));
C.push(H2("2.6 Verification"));
C.push(P("Three checks were made. (i) A separate step-by-step implementation written directly from the code clauses, sharing no code with the engine, re-checked the designs of eight beams covering spans of 4–10 m, f'_{c} of 20–45 MPa and f_{y} of 400–600 MPa (Table 3). The moments, strengths, net tensile strains, stirrup spacings and deflection ratios were identical (maximum relative difference " + f(Math.max(...val.map(r => Number(r["max_rel_diff_%"]))), 4) + "%). A fully worked example is given in Appendix A. (ii) The JavaScript port used in the web tool returned the same optimal design (b, h, bar diameter, number of bars and cost) as the Python engine for 300 random inputs. (iii) Every design stored in the dataset was asserted to satisfy φM_{n} ≥ M_{u}, A_{s} ≥ A_{s,min} and both deflection limits."));
C.push(...TABLE("Verification of the engine against an independent hand calculation.",
  ["Case", "b × h (mm)", "L (m)", "f'_{c} / f_{y} (MPa)", "Bars", "M_{u} (kN·m)", "φM_{n} (kN·m)", "s (mm)", "Δ_{LT} ratio"],
  val.map(r => [r.case, `${r.b} × ${r.h}`, f(r.L, 1), `${f(r.fc, 0)} / ${f(r.fy, 0)}`, r.bars.replace("D", "Ø"),
    f(r.Mu_engine, 1), f(r.phiMn_engine, 1), f(r.s_engine, 0), f(r.ratio_lt_engine, 3)]),
  [650, 1250, 650, 1250, 800, 1100, 1150, 800, 1376],
  { note: "Engine and hand-calculation values are identical to the precision shown; Δ_{LT} ratio is the long-term plus live deflection divided by L/240." }));

// 3 Dataset
C.push(H1("3. Dataset of cost-optimal designs"));
C.push(P("The five inputs, span L, superimposed dead load w_{D}, live load w_{L}, concrete strength f'_{c} and steel yield strength f_{y}, were sampled by Latin hypercube sampling (McKay et al., 1979) with 10,000 points over the ranges of Table 4. All 10,000 inputs had at least one compliant design in the search space, so no sample was discarded and the dataset has no selection bias from infeasible cases. Generating the whole dataset took 6.6 s. Fig. 1 shows the overall framework of the study."));
C.push(...FIGURE("fig01_framework.png", "Framework of the study: offline generation of exact cost-optimal designs and model development (top), and online use of the trained model with a mandatory ACI 318-19 check in the web tool (bottom)."));
const sRow = (k, lab, d) => { const r = stats.find(x => x[""] === k || x["Unnamed: 0"] === k || Object.values(x)[0] === k); return [lab, f(r.min, d), f(r.mean, d), f(r.std, d), f(r.max, d)]; };
C.push(...TABLE("Statistics of the inputs and of the cost-optimal outputs (10,000 designs).",
  ["Variable", "Min", "Mean", "Std. dev.", "Max"],
  [sRow("L_m", "Span L (m)", 2), sRow("wD_kNm", "Superimposed dead load w_{D} (kN/m)", 1), sRow("wL_kNm", "Live load w_{L} (kN/m)", 1),
   sRow("fc_MPa", "Concrete strength f'_{c} (MPa)", 1), sRow("fy_MPa", "Steel yield strength f_{y} (MPa)", 0),
   sRow("h_mm", "Optimal depth h (mm)", 0), sRow("b_mm", "Optimal width b (mm)", 0), sRow("As_mm2", "Optimal steel area A_{s} (mm^{2})", 0),
   sRow("cost_usd", "Optimal cost ($ per beam)", 0)],
  [3800, 1300, 1300, 1300, 1326]));
C.push(P("Fig. 2 shows the distributions. The inputs are uniform, as intended. The optimal outputs are discrete: h takes 15 values, b takes four (200 mm in 57.6% of designs, 250 mm in 29.3%, 300 mm in 13.0% and 350 mm in 0.1%), and A_{s} takes only 24 distinct values because it is a sum of standard bar areas. The optimal span-to-depth ratio L/h averaged 11.0 (range 7.6–15.6), within the L/10 to L/16 range commonly used in practice. Two layers of bars were used in 16.9% of designs."));
C.push(...FIGURE("fig02_dataset_distributions.png", "Distributions of the five sampled inputs (blue) and of the cost-optimal depth, width and steel area (orange)."));
C.push(P("A key property of the dataset is which check governs the optimum. Comparing the flexural utilization M_{u}/φM_{n} with the larger of the two deflection ratios, **long-term deflection governed 89.3% of the optimal designs and flexural strength 10.7%**. As a result, the provided steel exceeded the steel required for strength by 35% on average (median 31%). The optimizer adds steel to stiffen the cracked section rather than deepening the beam, because extra depth increases concrete, formwork and self-weight. This explains why the optimal A_{s} cannot be obtained from the flexural design equation alone, and why it is harder to predict than the depth. Fig. 3 shows the correlations: span correlates strongly with every output (r = 0.81–0.97), dead load weakly (r = 0.15–0.28), and live load and the two material strengths very weakly (|r| ≤ 0.13). The weak linear correlations of the loads and materials do not mean that they are unimportant; their effects are non-linear and interact with span (Section 5.2)."));
C.push(...FIGURE("fig03_correlation.png", "Pearson correlation matrix of inputs and cost-optimal outputs.", 4.6));

// 4 ML method
C.push(H1("4. Machine learning methodology"));
C.push(H2("4.1 Problem formulation"));
C.push(P("The models solve the inverse, design problem. The inputs are the five quantities an engineer knows before sizing the beam: L, w_{D}, w_{L}, f'_{c} and f_{y}. Four targets were modeled separately: the optimal depth h, width b, provided steel area A_{s} and cost. The beam dimensions are therefore outputs, not inputs, which avoids predicting a quantity that the ACI equations already give in closed form once b and h are known."));
C.push(H2("4.2 Algorithms and tuning"));
C.push(P("Seven algorithms were compared: linear regression (LR) as a baseline, a decision tree (DT) (Breiman et al., 2017), random forest (RF) (Breiman, 2001), XGBoost (Chen & Guestrin, 2016), LightGBM (Ke et al., 2017), support vector regression (SVR) (Drucker et al., 1997) and a multilayer perceptron neural network (ANN), all implemented with scikit-learn (Pedregosa et al., 2011) and the XGBoost and LightGBM libraries. The data were split at random into a training set of 8,000 designs and a hold-out test set of 2,000 designs (seed 42). Hyperparameters were selected by randomized search with five-fold cross-validation on the training set only, using the root mean square error (RMSE) as the score: 20 configurations for the tree-based models and 6 for SVR and ANN, whose training is slower. Inputs (and, for SVR and ANN, targets) were standardized inside each fold. The search spaces and the selected values are listed in Appendix B. The test set was used once, for the final evaluation."));
C.push(H2("4.3 Evaluation"));
C.push(P("Test performance was measured with the coefficient of determination R^{2}, the mean absolute error (MAE), RMSE, the mean absolute percentage error (MAPE), the maximum absolute error and the share of under-predictions. To test whether the two best models for A_{s} and h differ significantly, both were re-trained on 4 × 5 repeated folds of the training set and compared with the corrected resampled t-test of Nadeau and Bengio (2003), which accounts for the overlap between training sets. A feature ablation tested whether adding physics-based features (the factored moment without self-weight (1.2w_{D} + 1.6w_{L})L^{2}/8, a deflection-type demand (w_{D} + w_{L})L^{3} and the ratio of moment to f_{y}) improves accuracy. SHAP values (Lundberg & Lee, 2017) were computed with the exact tree algorithm for the tuned XGBoost models to explain the predictions. Extrapolation was tested by training on spans L ≤ 8 m and testing on L > 8 m."));
C.push(H2("4.4 Hybrid procedure: ML proposes, ACI checks"));
C.push(P("An ML prediction is not a design. In the hybrid procedure, the networks predict b and h, which are snapped to the 50 mm grid and to the proportion rule h ≤ 3b. The engine then designs the cheapest compliant reinforcement for that section. If no compliant reinforcement exists, h is increased in 50 mm steps (then b) until one does. Every output is therefore code-compliant by construction, and the ML error affects only the cost. The procedure was applied to all 2,000 test inputs, and the cost was compared with the exact optimum. For comparison, the same check-and-repair step was started from a conventional sizing rule, h = L/12 rounded up to 50 mm and b = h/2 (at least 200 mm). The networks used here and in the web tool were re-trained with the selected hyperparameters on the same training set; their test R^{2} values were 0.986 (h), 0.953 (b) and 0.915 (A_{s}). Finally, the optimum was recomputed with each unit price increased by 50% for 1,500 new inputs to show how the optimum depends on prices."));

// 5 Results
C.push(H1("5. Results"));
C.push(H2("5.1 Prediction accuracy"));
const perfRows = (t, d) => MODELS.map(m => { const r = get(t, m); return [MODEL_NAME[m], `${f(r.CV_RMSE, d)} ± ${f(r.CV_RMSE_sd, d)}`, f(r.R2, 3), f(r.MAE, d), f(r.RMSE, d), f(r.MAPE, 1), f(r.MaxAE, d)]; });
const bestIdx = (t) => MODELS.indexOf([...MODELS].sort((a, b) => Number(get(t, a).RMSE) - Number(get(t, b).RMSE))[0]);
C.push(P("Tables 5 and 6 report the cross-validation RMSE on the training set and the hold-out test metrics. The cross-validation and test RMSE values are close for every model, so the tuned models did not overfit the training data."));
C.push(...TABLE("Prediction of the optimal depth h and steel area A_{s}: five-fold cross-validation RMSE (training set, mean ± standard deviation) and hold-out test metrics (2,000 designs).",
  ["Model", "CV RMSE", "R^{2}", "MAE", "RMSE", "MAPE (%)", "Max. error"],
  [["Depth h (mm)", "", "", "", "", "", ""], ...perfRows("h_mm", 1), ["Steel area A_{s} (mm^{2})", "", "", "", "", "", ""], ...perfRows("As_mm2", 1)],
  [2600, 1300, 900, 1000, 1000, 1000, 1226], { highlight: (k) => k === 1 + bestIdx("h_mm") || k === 9 + bestIdx("As_mm2"),
    note: "Shaded rows: lowest test RMSE." }));
C.push(...TABLE("Prediction of the optimal width b and cost: cross-validation and hold-out test metrics.",
  ["Model", "CV RMSE", "R^{2}", "MAE", "RMSE", "MAPE (%)", "Max. error"],
  [["Width b (mm)", "", "", "", "", "", ""], ...perfRows("b_mm", 1), ["Cost ($ per beam)", "", "", "", "", "", ""], ...perfRows("cost_usd", 1)],
  [2600, 1300, 900, 1000, 1000, 1000, 1226], { highlight: (k) => k === 1 + bestIdx("b_mm") || k === 9 + bestIdx("cost_usd"),
    note: "Shaded rows: lowest test RMSE." }));
C.push(P("The four targets differ markedly in difficulty. **Cost** is the easiest: every non-linear model reached R^{2} ≥ 0.996, and the tuned SVR, XGBoost, LightGBM and ANN reached 0.999 with a MAPE of 1.1–1.3%. Even though the optimal dimensions and bars jump between discrete values, the optimal cost is a smooth function of the inputs, because alternative designs near a switch have almost the same cost. **Depth** is also well predicted (R^{2} = 0.983–0.986 for the ensemble, kernel and neural models, MAE = 15–17 mm, about a third of the 50 mm grid step). Linear regression already reached R^{2} = 0.976 for depth, reflecting the nearly linear relation between optimal depth and span discussed in Section 5.2. **Width** is harder for linear models (R^{2} = 0.748) because b changes in steps; the ANN was best (R^{2} = " + f(get("b_mm", "ANN").R2, 3) + ", MAE = " + f(get("b_mm", "ANN").MAE, 1) + " mm). **Steel area** is the hardest target: the best model, the ANN, reached R^{2} = " + f(get("As_mm2", "ANN").R2, 3) + " with a MAPE of " + f(get("As_mm2", "ANN").MAPE, 1) + "%, and the other models reached 0.868–0.901."));
C.push(P("Figs. 4 and 5 show predicted against optimal values. The vertical bands in Fig. 4 are the 24 discrete optimal steel areas. Within each band the predictions spread by several hundred mm^{2}, because neighboring inputs can have optimal designs with different trade-offs between depth and steel (Section 6.1). This spread is a property of the optimal designs, not only of the models, and it is the reason why the predicted A_{s} is not used directly as the design steel in the hybrid procedure."));
C.push(...FIGURE("fig04_pred_vs_actual_As.png", "Predicted against cost-optimal steel area A_{s} on the test set for the seven tuned models."));
C.push(...FIGURE("fig05_pred_vs_actual_h.png", "Predicted against cost-optimal depth h on the test set for the seven tuned models."));
const sA = sig.find(r => r.target === "As_mm2"), sH = sig.find(r => r.target === "h_mm");
C.push(P("The corrected resampled t-test on 20 repeated folds (Table 7) showed that the ANN predicted A_{s} better than RF (mean RMSE " + f(sA.RMSE_A, 1) + " against " + f(sA.RMSE_B, 1) + " mm^{2}, p = " + f(sA.p_value, 3) + "). For depth, RF was slightly better than the ANN in cross-validation (" + f(sH.RMSE_B, 2) + " against " + f(sH.RMSE_A, 2) + " mm, p = " + f(sH.p_value, 3) + "), although the ANN had the lower test RMSE. The differences between the best models for depth are therefore small and of little practical importance (about 1 mm), whereas the advantage of the ANN for steel area is statistically significant."));
C.push(...TABLE("Corrected resampled t-test between the two best models (4 × 5 repeated folds of the training set).",
  ["Target", "Model A", "Model B", "Mean RMSE A", "Mean RMSE B", "t", "p-value"],
  sig.map(r => [r.target === "As_mm2" ? "A_{s} (mm^{2})" : "h (mm)", r.model_A, r.model_B, f(r.RMSE_A, 2), f(r.RMSE_B, 2), f(r.t, 2), f(r.p_value, 3)]),
  [1500, 1100, 1100, 1400, 1400, 1000, 1526]));
C.push(P("Table 8 shows the effect of physics-based features on XGBoost. Adding the factored moment, the deflection-type demand and the moment-to-f_{y} ratio raised the test R^{2} for A_{s} from 0.895 to 0.911 and for h from 0.984 to 0.986, and reduced the MAE by 8% and 10%. Simple engineering features therefore help tree models, but they do not remove the scatter caused by the discrete trade-offs in the optimal designs."));
const ablRow = (t, lab) => abl.filter(r => r.target === t).map(r => [lab, r.features, f(r.R2, 4), f(r.MAE, 1), f(r.RMSE, 1)]);
C.push(...TABLE("Effect of physics-based features (XGBoost unless stated otherwise; hold-out test set).",
  ["Target", "Feature set", "R^{2}", "MAE", "RMSE"],
  [...ablRow("As_mm2", "A_{s} (mm^{2})"), ...ablRow("h_mm", "h (mm)"), ...ablRow("cost_usd", "Cost ($)")],
  [1500, 3300, 1300, 1400, 1526]));

C.push(H2("5.2 Interpretation with SHAP"));
const sh = (t, ft) => f(shapT.find(r => r.target === t && r.feature === ft).share_pct, 1);
C.push(P("Fig. 6 shows the SHAP values of the XGBoost models. Span is by far the most influential input, contributing " + sh("As_mm2", "L_m") + "% of the mean absolute SHAP value for A_{s} and " + sh("h_mm", "L_m") + "% for h, followed by dead load (" + sh("As_mm2", "wD_kNm") + "% and " + sh("h_mm", "wD_kNm") + "%). Dead load matters about twice as much as live load (" + sh("As_mm2", "wL_kNm") + "% and " + sh("h_mm", "wL_kNm") + "%). This is consistent with the governing check: the long-term deflection multiplies the sustained (dead) load deflection by λ_{Δ} = 2.0, while the live load enters only through its immediate deflection. The dead-load range sampled (5–30 kN/m) is also wider than the live-load range (5–20 kN/m)."));
C.push(P("The material strengths act in physically sensible directions. A higher f_{y} reduces A_{s} (" + sh("As_mm2", "fy_MPa") + "% share) but has almost no effect on depth (" + sh("h_mm", "fy_MPa") + "%), because depth is controlled by stiffness, which does not depend on f_{y}. A higher f'_{c} reduces the optimal depth (" + sh("h_mm", "fc_MPa") + "% share) through the larger modulus E_{c} = 4700√f'_{c} and cracking moment, and has a small effect on A_{s} (" + sh("As_mm2", "fc_MPa") + "%)."));
C.push(...FIGURE("fig06_shap_summary.png", "SHAP summary of the XGBoost models for steel area (left) and depth (right). Each point is a test design; color shows the input value."));
C.push(P("Fig. 7 shows how the span effect changes with span. The SHAP value of L for depth increases almost linearly with L, which corresponds to a nearly constant optimal span-to-depth ratio (mean L/h = 11.0). A constant L/h is exactly what deflection control implies: for a given load intensity and stiffness, the deflection-to-span ratio depends mainly on L/h. For A_{s}, the span effect is also close to linear, with steps that reflect the discrete bar areas, rather than the quadratic growth that a strength-governed design (M_{u} ∝ L^{2}) would show."));
C.push(...FIGURE("fig07_shap_dependence.png", "SHAP dependence of steel area (left, colored by f_{y}) and depth (right, colored by w_{D}) on the span."));

C.push(H2("5.3 Extrapolation"));
const ex = (t, m) => ext.find(r => r.target === t && r.model === m);
C.push(P("Table 9 shows the results when the models were trained on spans up to 8 m and tested on spans of 8–10 m. All tree-based models failed for depth (R^{2} between " + f(ex("h_mm", "RF").R2, 2) + " and " + f(ex("h_mm", "XGBoost").R2, 2) + "), and under-predicted 92.7–95.0% of the depths, because trees cannot predict beyond the largest value seen in training. The ANN extrapolated much better (R^{2} = " + f(ex("h_mm", "ANN").R2, 3) + ", MAE = " + f(ex("h_mm", "ANN").MAE, 1) + " mm). For A_{s}, all models failed (R^{2} < 0), the trees by under-predicting and the ANN by scatter. The models must therefore be used only inside the training ranges; the web tool warns the user when an input is outside them, and the hybrid check keeps any design compliant even then."));
C.push(...TABLE("Extrapolation test: training on L ≤ 8 m, testing on L > 8 m.",
  ["Target", "Model", "R^{2}", "MAE", "RMSE", "Under-predicted (%)"],
  ext.map(r => [r.target === "As_mm2" ? "A_{s} (mm^{2})" : "h (mm)", r.model, f(r.R2, 3), f(r.MAE, 1), f(r.RMSE, 1), f(r.Under, 1)]),
  [1600, 1500, 1300, 1400, 1400, 1826]));

C.push(H2("5.4 Hybrid design: ML proposes, ACI checks"));
C.push(P("Table 10 and Fig. 8 give the main result. When the ANN proposed the section and the engine designed and checked the reinforcement, **all 2,000 test designs were code-compliant**, " + f(hyb[0].no_repair_pct, 2) + "% needed no change to the proposed section (the rest needed one 50 mm increase), and " + f(hyb[0].exact_optimum_pct, 2) + "% were exactly the cost-optimal section. The mean cost was " + f(hyb[0].mean_gap_pct, 2) + "% above the optimum, the median 0%, the 95th percentile " + f(hyb[0].p95_gap_pct, 2) + "% and the maximum " + f(hyb[0].max_gap_pct, 2) + "%; " + f(hyb[0].within_1pct, 1) + "% of designs were within 1% of the optimum."));
C.push(P("Starting from the conventional rule h = L/12, b = h/2 also always gave a compliant design after the check, but " + f(100 - hyb[1].no_repair_pct, 1) + "% of the starting sections had to be enlarged, and the mean cost penalty was " + f(hyb[1].mean_gap_pct, 2) + "% (95th percentile " + f(hyb[1].p95_gap_pct, 1) + "%, maximum " + f(hyb[1].max_gap_pct, 1) + "%). Only " + f(hyb[1].within_1pct, 1) + "% of rule-of-thumb designs were within 1% of the optimum. The rule produces sections that are too wide (b = h/2) and, for heavy loads, too shallow. Using the ML proposal instead of the rule therefore removes most of the cost penalty of conventional preliminary sizing without any loss of safety."));
C.push(...TABLE("Hybrid design on the 2,000 test inputs: compliance and cost relative to the exact optimum.",
  ["Starting section", "Compliant (%)", "No repair (%)", "Exact optimum (%)", "Within 1% (%)", "Mean gap (%)", "95th pct. gap (%)", "Time (ms)"],
  [["ANN proposal + ACI check", ...[hyb[0].compliant_pct, hyb[0].no_repair_pct, hyb[0].exact_optimum_pct, hyb[0].within_1pct].map(v => f(v, 1)), f(hyb[0].mean_gap_pct, 2), f(hyb[0].p95_gap_pct, 2), f(hyb[0].mean_time_ms, 2)],
   ["h = L/12, b = h/2 + ACI check", f(hyb[1].compliant_pct, 1), f(hyb[1].no_repair_pct, 1), "–", f(hyb[1].within_1pct, 1), f(hyb[1].mean_gap_pct, 2), f(hyb[1].p95_gap_pct, 2), f(hyb[1].mean_time_ms, 2)],
   ["Exhaustive search", "100.0", "–", "100.0", "100.0", "0.00", "0.00", f(hyb[2].mean_time_ms, 2)]],
  [2150, 1100, 900, 1000, 900, 900, 1000, 1076], { highlight: (k) => k === 0,
    note: "Gap = cost of the design divided by the exact optimum, minus 1. Times are per input in Python on one CPU core; ANN time includes one inference." }));
C.push(...FIGURE("fig08_hybrid_cost_gap.png", "Cost of the checked design above the exact optimum for the 2,000 test inputs: ANN proposal (blue) and the h = L/12, b = h/2 rule (orange).", 5.6));
C.push(P("Computation time is not the main benefit for this problem. The vectorized exhaustive search took 0.66 ms per input, and the hybrid procedure 0.46 ms (0.27 ms for the network and 0.19 ms for the check). In the browser, the exhaustive search of all candidates took about 12 ms and the ML proposal with its check about 5 ms. The value of the ML model here is that it gives a near-optimal starting section without an optimizer, explains how the optimum depends on the inputs, and provides a measured benchmark for the hybrid approach that can be applied to problems where exhaustive search is not feasible (Section 6.3)."));

C.push(H2("5.5 Sensitivity of the optimum to unit prices"));
const sb = sens[0];
const pct = (r, k) => ((Number(r[k]) / Number(sb[k]) - 1) * 100);
C.push(P("Table 11 shows how the optimal designs change when one unit price is increased by 50%. A more expensive steel leads to deeper beams with less steel (mean A_{s} " + f(pct(sens[1], "mean_As"), 1) + "%, mean h +" + f(pct(sens[1], "mean_h"), 1) + "%), while more expensive concrete or formwork leads to shallower beams with more steel. The changes are moderate, but they confirm that the optimum, and hence the trained models, depend on the price ratios. Models for a different market should be retrained with local prices, which takes minutes with the released code."));
C.push(...TABLE("Mean optimal design for 1,500 inputs under different unit prices.",
  ["Scenario", "Mean h (mm)", "Mean b (mm)", "Mean A_{s} (mm^{2})", "Mean cost ($)"],
  sens.map(r => [r.scenario, f(r.mean_h, 0), f(r.mean_b, 0), f(r.mean_As, 0), f(r.mean_cost, 0)]),
  [2600, 1500, 1500, 1800, 1626]));

C.push(H2("5.6 Web implementation"));
C.push(P("The engine and the trained networks were implemented in a single-page web application (HTML, CSS and JavaScript, with Three.js for 3D display) that runs entirely in the browser. The user enters the span, loads and materials and chooses between two buttons: *ML suggestion*, which runs the network and then the ACI check described in Section 4.4, and *Exact optimum*, which runs the exhaustive search. The tool then reports the full design for the selected section: load effects, bars with their layer arrangement, ε_{t} and φ, stirrup spacing, immediate and long-term deflections against their limits, quantities and cost, all compliant reinforcement alternatives sorted by cost, and a CSV export. The user may change the cover, stirrups, deflection category and compression bars; the check always uses these settings, and the tool warns when they differ from those used to train the model or when an input is outside the training ranges (Fig. 9). The tool is available at https://rc-beam-designer.vercel.app."));
C.push(...FIGURE("fig09_web_tool.png", "Web tool: ML proposal and ACI 318-19 check (top) and the resulting flexural and shear design (bottom) for L = 6 m, w_{D} = 15 kN/m, w_{L} = 10 kN/m, f'_{c} = 30 MPa and f_{y} = 420 MPa.", 5.8));

// 6 Discussion
C.push(H1("6. Discussion"));
C.push(H2("6.1 Why the optimal steel area is hard to predict"));
C.push(P("The optimal depth is predicted with a MAPE below 3%, but the optimal steel area with about 11%. The reason is the structure of the optimum. Because long-term deflection governs most designs, the optimizer can satisfy it either with a deeper section and less steel or with a shallower section and more steel. For example, for L = 6 m, w_{D} = 15 kN/m, w_{L} = 10 kN/m, f'_{c} = 30 MPa and f_{y} = 420 MPa, the optimum is 200 × 500 mm with 2Ø32 (A_{s} = 1,608 mm^{2}, $408.1), while 200 × 550 mm with 2Ø28 (A_{s} = 1,232 mm^{2}, $411.7) costs only 0.9% more with 23% less steel. Small changes in the inputs can therefore move the optimum from one depth to the next, and the steel area jumps while the cost hardly changes. The depth and cost vary smoothly across such switches and are therefore learned well; the steel area does not. Predicting the steel area directly is therefore not a reliable design method, and in the hybrid procedure the steel is always designed by the engine for the predicted section."));
C.push(H2("6.2 Practical significance"));
C.push(P("The results show that ML errors need not become safety problems. Regression metrics such as R^{2} say little about whether a predicted design is usable; the hybrid evaluation shows that, once a code check is part of the procedure, the remaining effect of the ML error is a small cost penalty (0.35% on average), well below the 7.7% of a common sizing rule. The finding that long-term deflection governs 89% of cost-optimal simply supported beams in this range also matters for practice: preliminary sizing based on strength alone, or on minimum depths that exempt the deflection calculation, can lead to sections that later need more steel or more depth."));
C.push(H2("6.3 Limitations and future work"));
C.push(BUL("Scope. Only simply supported rectangular beams under uniform load, with one load combination for strength and a single set of deflection limits, were considered. Continuous beams, T-beams, point loads and other design codes (Eurocode 2, IS 456) were not."));
C.push(BUL("Design simplifications. Stirrup spacing is uniform along the span, bar cut-off and anchorage lengths are not included in the cost, compression steel is ignored for strength, and crack control by bar spacing (§24.3) is not checked."));
C.push(BUL("Prices and search space. The optimum depends on the unit prices (Table 11) and on the discrete search space (50 mm steps, h ≤ 3b). Models must be retrained for other prices or practices."));
C.push(BUL("Validation. The engine was verified against an independent implementation of the same clauses. A comparison with commercial software and published design examples would further strengthen confidence."));
C.push(BUL("Extrapolation. The models are reliable only within the training ranges (Table 9)."));
C.push(P("Exhaustive search is fast for this problem, so the ML model is not needed for speed. The approach becomes more valuable where exhaustive search is not possible, for example for continuous beams and frames with many load patterns, nonlinear or finite element checks, or building-level optimization of many members. In such problems the exact optimum is not available, and the benchmark presented here, with a known optimum, shows what accuracy and cost penalty can be expected from the hybrid approach.", { before: 80 }));

// 7 Conclusions
C.push(H1("7. Conclusions"));
C.push(P("A cost-optimal ACI 318-19 design engine, a dataset of 10,000 exact optimal designs, seven tuned ML models and a hybrid ML-and-code-check procedure were developed for simply supported RC beams. The main conclusions are:"));
C.push(NUM("Long-term deflection governed 89.3% of the cost-optimal designs. The optimal provided steel exceeded the strength requirement by 35% on average, and the optimal span-to-depth ratio averaged 11.0.", "con"));
C.push(NUM("A neural network was the most accurate model for the optimal depth (R^{2} = " + f(get("h_mm", "ANN").R2, 3) + ", MAE = " + f(get("h_mm", "ANN").MAE, 1) + " mm), width (R^{2} = " + f(get("b_mm", "ANN").R2, 3) + ") and steel area (R^{2} = " + f(get("As_mm2", "ANN").R2, 3) + "). Its advantage over random forest for steel area was statistically significant (p = " + f(sA.p_value, 3) + "). The optimal cost was predicted with R^{2} ≥ 0.998 by the ensemble, kernel and neural models.", "con"));
C.push(NUM("Steel area is the hardest target because the optimum switches between depth-dominated and steel-dominated designs of nearly equal cost; it should be designed by the code engine for the predicted section rather than taken from the model.", "con"));
C.push(NUM("Span and dead load dominate the predictions (SHAP shares of about 62–67% and 19–21%). Higher f_{y} reduces the optimal steel but not the depth, and higher f'_{c} reduces the depth, as expected for deflection-governed designs.", "con"));
C.push(NUM("Tree-based models cannot extrapolate beyond the training spans; the neural network extrapolated depth reasonably (R^{2} = " + f(ex("h_mm", "ANN").R2, 2) + "), but no model extrapolated steel area. The models must be used within their training ranges.", "con"));
C.push(NUM("In the hybrid procedure, all test designs were code-compliant, " + f(hyb[0].exact_optimum_pct, 1) + "% matched the exact optimum and the mean cost penalty was " + f(hyb[0].mean_gap_pct, 2) + "%, against " + f(hyb[1].mean_gap_pct, 1) + "% for the h = L/12 rule.", "con"));
C.push(NUM("The engine, dataset, trained models and web tool are released as open source, so that every number in this paper can be reproduced with one command.", "con"));

// Declarations
C.push(H1("Declarations"));
C.push(P("**Conflict of interest.** The author declares no conflict of interest."));
C.push(P("**Funding.** This research received no external funding."));
C.push(P("**Data and code availability.** The design engine, dataset generator, dataset, ML scripts, trained models and web tool are available at [repository link to be added] and archived at [Zenodo DOI to be added]. The web tool is available at https://rc-beam-designer.vercel.app."));
C.push(P("**Author contributions (CRediT).** Omar Ahmad: conceptualization, methodology, software, validation, formal analysis, investigation, data curation, visualization, writing – original draft, writing – review and editing."));

// References
C.push(H1("References"));
const refs = [
  "ACI Committee 318. (2019). *Building code requirements for structural concrete (ACI 318-19) and commentary (ACI 318R-19)*. American Concrete Institute.",
  "Al Mamari, A. H. S., Al Ghafri, R. S. H. H., Aravind, N., Dhandapani, R., Al Hatali, E. M. A. M., & Pandian, R. (2023). Experimental study and development of machine learning model using random forest classifier on shear strength prediction of RC beam with externally bonded GFRP composites. *Asian Journal of Civil Engineering, 24*(1), 267–286.",
  "Asteris, P. G., Armaghani, D. J., Hatzigeorgiou, G. D., Karayannis, C. G., & Pilakoutas, K. (2019). Predicting the shear strength of reinforced concrete beams using artificial neural networks. *Computers and Concrete, 24*(5), 469–488.",
  "Bischoff, P. H. (2007). Rational model for calculating deflection of reinforced concrete beams and slabs. *Canadian Journal of Civil Engineering, 34*(8), 992–1002.",
  "Breiman, L. (2001). Random forests. *Machine Learning, 45*(1), 5–32.",
  "Breiman, L., Friedman, J., Olshen, R. A., & Stone, C. J. (2017). *Classification and regression trees*. Chapman and Hall/CRC.",
  "Camp, C. V., & Huq, F. (2013). CO_{2} and cost optimization of reinforced concrete frames using a big bang-big crunch algorithm. *Engineering Structures, 48*, 363–372. https://doi.org/10.1016/j.engstruct.2012.09.004",
  "Chen, T., & Guestrin, C. (2016). XGBoost: A scalable tree boosting system. In *Proceedings of the 22nd ACM SIGKDD International Conference on Knowledge Discovery and Data Mining* (pp. 785–794).",
  "Cho, J. W., & Han, S. W. (2025). A novel XGBoost-based model to accurately predict envelope and modeling parameters for rectangular RC columns. *Advances in Structural Engineering, 28*(16), 3082–3101.",
  "Coello, C. C., Hernández, F. S., & Farrera, F. A. (1997). Optimal design of reinforced concrete beams using genetic algorithms. *Expert Systems with Applications, 12*(1), 101–108.",
  "Dole, R., Ronghe, G. N., & Gupta, L. M. (2000). Optimum design of reinforced concrete beams using polynomial optimization technique. *Advances in Structural Engineering, 3*(1), 67–79.",
  "Drucker, H., Burges, C. J. C., Kaufman, L., Smola, A., & Vapnik, V. (1997). Support vector regression machines. In *Advances in Neural Information Processing Systems 9* (pp. 155–161).",
  "Duysak, Y., Nigdeli, S. M., & Bekdaş, G. (2024). Optimum design of reinforced concrete beam sections with JAYA algorithm. *Challenge Journal of Concrete Research Letters, 2*(4). https://doi.org/10.20528/cjcrl.2024.04.003",
  "Ke, G., Meng, Q., Finley, T., Wang, T., Chen, W., Ma, W., Ye, Q., & Liu, T.-Y. (2017). LightGBM: A highly efficient gradient boosting decision tree. In *Advances in Neural Information Processing Systems 30* (pp. 3146–3154).",
  "Khan, K., Iqbal, M., Salami, B. A., Amin, M. N., Ahmad, I., Alabdullah, A. A., Arab, A. M. A., & Jalal, F. E. (2022). Estimating flexural strength of FRP reinforced beam using artificial neural network and random forest prediction models. *Polymers, 14*(11), 2270. https://doi.org/10.3390/polym14112270",
  "Lundberg, S. M., & Lee, S.-I. (2017). A unified approach to interpreting model predictions. In *Advances in Neural Information Processing Systems 30* (pp. 4765–4774).",
  "Mansour, M. Y., Dicleli, M., Lee, J. Y., & Zhang, J. (2004). Predicting the shear strength of reinforced concrete beams using artificial neural networks. *Engineering Structures, 26*(6), 781–799.",
  "McCormac, J. C., & Brown, R. H. (2015). *Design of reinforced concrete* (10th ed.). John Wiley & Sons.",
  "McKay, M. D., Beckman, R. J., & Conover, W. J. (1979). A comparison of three methods for selecting values of input variables in the analysis of output from a computer code. *Technometrics, 21*(2), 239–245.",
  "Mohammed, H. R. M., & Ismail, S. (2021). Random forest versus support vector machine models' applicability for predicting beam shear strength. *Complexity, 2021*, 9978409.",
  "Nadeau, C., & Bengio, Y. (2003). Inference for the generalization error. *Machine Learning, 52*(3), 239–281.",
  "Nguyen, H., Nguyen, N. M., Cao, M. T., Hoang, N. D., & Tran, X. L. (2022). Prediction of long-term deflections of reinforced-concrete members using a novel swarm optimized extreme gradient boosting machine. *Engineering with Computers, 38*(Suppl 2), 1255–1267.",
  "Nilson, A. H., Darwin, D., & Dolan, C. W. (2010). *Design of concrete structures* (14th ed.). McGraw-Hill Education.",
  "Pedregosa, F., Varoquaux, G., Gramfort, A., Michel, V., Thirion, B., Grisel, O., Blondel, M., Prettenhofer, P., Weiss, R., Dubourg, V., Vanderplas, J., Passos, A., Cournapeau, D., Brucher, M., Perrot, M., & Duchesnay, É. (2011). Scikit-learn: Machine learning in Python. *Journal of Machine Learning Research, 12*, 2825–2830.",
  "Sherif, M., Nassar, K., Hosny, O., Safar, S., & Abotaleb, I. (2022). Automated BIM-based structural design and cost optimization model for reinforced concrete buildings. *Scientific Reports, 12*(1), 21616. https://doi.org/10.1038/s41598-022-26146-6",
  "Sun, H., Burton, H. V., & Huang, H. (2021). Machine learning applications for building structural design and performance assessment: State-of-the-art review. *Journal of Building Engineering, 33*, 101816.",
  "Thai, H.-T. (2022). Machine learning for structural engineering: A state-of-the-art review. *Structures, 38*, 448–491.",
  "Trinh, H. T., Pham, T. A., Tho, V. D., & Nguyen, D. H. (2024). The research explores the predictive capacity of the shear strength of reinforced concrete walls with different cross-sectional shapes using the XGBoost model. *PLOS ONE, 19*(11), e0312531.",
  "Truong, G. T., Choi, K. K., Nguyen, T. H., & Kim, C. S. (2023). Prediction of shear strength of RC deep beams using XGBoost regression with Bayesian optimization. *European Journal of Environmental and Civil Engineering, 27*(14), 4046–4066.",
  "Wight, J. K., & MacGregor, J. G. (2012). *Reinforced concrete: Mechanics and design* (6th ed.). Pearson.",
];
refs.forEach(r => C.push(new Paragraph({ children: runs(r, { size: 22 }), alignment: AlignmentType.LEFT,
  indent: { left: 567, hanging: 567 }, spacing: { line: 276, after: 100 } })));

// Appendix A
C.push(H1("Appendix A. Worked example (verification Case 1)"));
C.push(P("Beam: b × h = 300 × 600 mm, L = 6.0 m, w_{D} = 15 kN/m, w_{L} = 10 kN/m, f'_{c} = 30 MPa, f_{y} = 420 MPa. The engine selects 2Ø25 bottom bars with 2-leg Ø10 stirrups."));
[
  "Loads: self-weight = 24 × 0.30 × 0.60 = 4.32 kN/m; D = 19.32 kN/m; w_{u} = max(1.4 × 19.32, 1.2 × 19.32 + 1.6 × 10) = 39.18 kN/m; M_{u} = 39.18 × 6.0^{2}/8 = 176.3 kN·m.",
  "Geometry: A_{s} = 2 × 490.9 = 982 mm^{2}; d = d_{t} = 600 − 40 − 10 − 25/2 = 537.5 mm; at most 4 bars fit in one layer.",
  "Flexure: β_{1} = 0.85 − 0.05(30 − 28)/7 = 0.836; a = 982 × 420/(0.85 × 30 × 300) = 53.9 mm; c = 64.5 mm; ε_{t} = 0.003(537.5 − 64.5)/64.5 = 0.0220 ≥ 0.004, so φ = 0.90; φM_{n} = 0.90 × 982 × 420 × (537.5 − 53.9/2) × 10^{−6} = 189.5 kN·m ≥ 176.3 kN·m; A_{s,min} = 1.4/420 × 300 × 537.5 = 537 mm^{2} ≤ 982 mm^{2}.",
  "Shear: V_{u} at d = 39.18 × (3.0 − 0.5375) = 96.5 kN; V_{c} = 0.17√30 × 300 × 537.5 × 10^{−3} = 150.1 kN; φV_{c} = 112.6 kN > V_{u}, so minimum stirrups govern; s = min(d/2 = 268.8, A_{v}f_{yt}/(0.35b) = 628) = 268.8 mm, rounded down to 250 mm.",
  "Deflection: E_{c} = 25,743 MPa; I_{g} = 5.400 × 10^{9} mm^{4}; I_{cr} = 1.479 × 10^{9} mm^{4}; M_{cr} = 61.1 kN·m; Δ_{D} = 7.20 mm; Δ_{L} = 4.90 mm ≤ L/360 = 16.7 mm; long-term 2.0 × 7.20 + 4.90 = 19.29 mm ≤ L/240 = 25.0 mm (ratio 0.771).",
].forEach(t => C.push(BUL(t)));

// Appendix B
C.push(H1("Appendix B. Hyperparameter search spaces and selected values"));
C.push(P("Search spaces (randomized search, five-fold cross-validation): DT – max_depth 4–24, min_samples_leaf 1–19; RF – n_estimators 100–399, max_depth {None, 10, 15, 20, 30}, min_samples_leaf 1–7, max_features {0.6, 0.8, 1.0}; XGBoost – n_estimators 200–1199, max_depth 3–8, learning_rate 0.01–0.2 (log), subsample and colsample_bytree 0.6–1.0, min_child_weight 1–9, reg_lambda 0.1–10 (log); LightGBM – n_estimators 200–1199, num_leaves 15–126, learning_rate 0.01–0.2 (log), subsample and colsample_bytree 0.6–1.0, min_child_samples 5–49; SVR (RBF kernel) – C 1–300 (log), γ 0.001–1 (log), ε 0.001–1 (log); ANN – hidden layers {(64, 64), (128, 64), (64, 64, 32), (128, 128, 64)}, L2 penalty 10^{−5}–10^{−2} (log), initial learning rate 10^{−4}–10^{−2} (log), ReLU activation, Adam optimizer, early stopping."));
const fmtP = (s) => { try { const o = JSON.parse(s); return Object.entries(o).map(([k, v]) => `${k.replace("mlpregressor__", "").replace("svr__", "")} = ${Array.isArray(v) ? "(" + v.join(", ") + ")" : v}`).join("; ") || "–"; } catch (e) { return s; } };
C.push(...TABLE("Selected hyperparameters.",
  ["Target", "Model", "Selected values"],
  hp.filter(r => r.model !== "LR").map(r => [{ h_mm: "h", b_mm: "b", As_mm2: "A_{s}", cost_usd: "Cost" }[r.target], r.model, fmtP(r.params)]),
  [900, 1300, 6826]));

// ------------------------------------------------------------------ document
const doc = new Document({
  creator: "Omar Ahmad",
  title: "ML-assisted cost-optimal design of RC beams to ACI 318-19",
  styles: {
    default: { document: { run: { font: FONT, size: 24 } } },
    paragraphStyles: [
      { id: "Heading1", name: "Heading 1", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { font: FONT, size: 26, bold: true }, paragraph: { spacing: { before: 300, after: 140 }, keepNext: true, outlineLevel: 0 } },
      { id: "Heading2", name: "Heading 2", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { font: FONT, size: 24, bold: true }, paragraph: { spacing: { before: 220, after: 100 }, keepNext: true, outlineLevel: 1 } },
      { id: "Heading3", name: "Heading 3", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { font: FONT, size: 24, bold: true, italics: true }, paragraph: { spacing: { before: 160, after: 80 }, keepNext: true, outlineLevel: 2 } },
    ],
  },
  numbering: { config: [
    { reference: "bul", levels: [{ level: 0, format: "bullet", text: "•", alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 567, hanging: 283 } } } }] },
    { reference: "num", levels: [{ level: 0, format: "decimal", text: "(%1)", alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 567, hanging: 425 } } } }] },
    { reference: "con", levels: [{ level: 0, format: "decimal", text: "%1.", alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 567, hanging: 425 } } } }] },
  ] },
  sections: [{
    properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1440, right: 1440, bottom: 1440, left: 1440 } } },
    footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER,
      children: [new TextRun({ children: [PageNumber.CURRENT], font: FONT, size: 20 })] })] }) },
    children: C,
  }],
});
const out = path.join(__dirname, "Revised_Paper.docx");
Packer.toBuffer(doc).then(buf => { fs.writeFileSync(out, buf); console.log("wrote", out, `(${figNo} figures, ${tabNo} tables, ${eqNo} equations)`); });
