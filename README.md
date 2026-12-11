# RC Beam ML: cost-optimal ACI 318-19 beam design with machine learning

Code, data and web tool for the paper *"Machine-Learning-Assisted Cost-Optimal Preliminary Design of
Reinforced Concrete Beams to ACI 318-19: A Benchmark Against Exact Optima with a Code-Checked Web
Implementation"* (O. Ahmad).

Simply supported rectangular RC beams under uniform load. A full ACI 318-19 design engine finds the exact
minimum-cost design by exhaustive search. Machine learning models learn the optimal depth, width, steel area
and cost from 10,000 such designs. In the web tool, a neural network proposes the section and the same ACI
engine always checks it.

## Main results (hold-out test set, 2,000 designs)

| Target | Best model | R² | MAE |
|---|---|---|---|
| Optimal depth h | Neural network | 0.986 | 15.4 mm |
| Optimal width b | Neural network | 0.954 | 2.9 mm |
| Optimal steel area As | Neural network | 0.917 | 143 mm² |
| Optimal cost | SVR, XGBoost, LightGBM, ANN | 0.999 | $6.2–6.5 |

ML proposal + ACI check: 100% compliant, 80.8% exactly optimal, mean cost 0.35% above the optimum
(the rule of thumb h = L/12, b = h/2 gives 7.7%). Long-term deflection governs 89.3% of the optimal designs.

## Project structure

```
src/
  rc_engine.py              ACI 318-19 engine: flexure, ductility, As,min, spacing, shear, deflection, cost
  validate_engine.py        independent hand-calculation check + worked example (paper Table 3, Appendix A)
  generate_dataset.py       Latin hypercube sampling + exhaustive cost optimisation -> data/beam_dataset.csv
  make_framework_figure.py  paper Figure 1
  ml_study.py               7 algorithms x 4 targets, 5-fold CV tuning, test metrics, t-test,
                            feature ablation, SHAP, extrapolation, price sensitivity
  export_web_model.py       exports the neural networks to web/model/ann_models.js
  hybrid_eval.py            "ML proposes, ACI checks" evaluation vs exact optimum and rule of thumb
tests/
  compare_js_py.py          checks that web/engine.js and src/rc_engine.py give identical designs (needs Node.js)
data/                       generated dataset (and inputs without a feasible design, if any)
models/                     trained networks used by hybrid_eval.py (pickle)
results/figures, results/tables   every figure and table in the paper
web/                        the browser tool (index.html, style.css, engine.js, ml.js, app.js, model/)
paper/
  build_paper.js            builds paper/Revised_Paper.docx from results/ (node paper/build_paper.js)
  Revised_Paper.docx
```

## How to run (VS Code)

1. Open the folder in VS Code and create a virtual environment:
   ```
   python -m venv .venv
   .venv\Scripts\activate          (Windows)   |   source .venv/bin/activate   (macOS/Linux)
   pip install -r requirements.txt
   ```
2. Reproduce everything:
   ```
   python run_all.py            # full study, about 30-50 minutes on a laptop
   python run_all.py --quick    # fast check, about 5-10 minutes (fewer tuning iterations)
   ```
   The quick run overwrites `results/` with less-tuned numbers; use the full run for the paper.
3. Rebuild the paper (needs Node.js and `npm install docx`): `node paper/build_paper.js`
4. Web tool: open `web/index.html` in a browser, or use the VS Code "Live Server" extension.
   For deployment, publish the `web/` folder (for example on Vercel, as before).

## Design assumptions (change them in `DesignSettings` in `src/rc_engine.py`)

Clear cover 40 mm; 2-leg Ø10 stirrups, fyt = 420 MPa; aggregate 20 mm; bars Ø12–Ø32, 2–12 bars in one or two
layers; b = 200–500 mm, h = 300–1000 mm (50 mm steps, b ≤ h ≤ 3b); deflection limits L/360 (live) and
L/240 (long-term + live), full dead load sustained, ξ = 2.0; prices: concrete $110/m³, steel $1.10/kg,
formwork $30/m², bar handling $0.50/m per bar. If you change any of these, re-run `run_all.py`.
The web tool's `web/engine.js` mirrors these defaults; keep the two files in sync and run `tests/compare_js_py.py`.

## Notes on the previous version

The earlier scripts (`1_generate_dataset.py`, `final_paper_ml.py`, etc.) accepted bars with only 85% of the
required steel and utilisation up to 1.05, so about 64% of their "optimal" designs had φMn < Mu. They also chose
the design closest to 100% utilisation, not the cheapest. They are replaced by the scripts above and should not
be used.

## Disclaimer

For research and preliminary design. Final designs must be checked by a qualified engineer.
