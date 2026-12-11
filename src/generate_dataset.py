"""
generate_dataset.py - cost-optimal ACI 318-19 beam designs for ML training

Inputs are drawn by Latin hypercube sampling (LHS). For every input combination the
engine evaluates every candidate section (b, h) and reinforcement layout (bar size,
number of bars, 1 or 2 layers) and keeps the minimum-cost design that satisfies ALL
strength, ductility, detailing and serviceability checks. Combinations with no compliant
design inside the search space are logged with the governing reason.

Outputs:
  data/beam_dataset.csv          compliant optimal designs
  data/infeasible_inputs.csv     inputs without a compliant design (+ reason)
  results/tables/dataset_summary.csv
"""
import os
import sys
import time

import numpy as np
import pandas as pd
from scipy.stats import qmc

sys.path.insert(0, os.path.dirname(__file__))
import rc_engine as eng  # noqa: E402

ROOT = os.path.join(os.path.dirname(__file__), "..")
N_SAMPLES = 10_000
SEED = 42
RANGES = {                      # name: (low, high, unit)
    "L_m": (3.0, 10.0),
    "wD_kNm": (5.0, 30.0),      # superimposed dead load (self-weight added by the engine)
    "wL_kNm": (5.0, 20.0),
    "fc_MPa": (20.0, 50.0),
    "fy_MPa": (400.0, 600.0),
}


def main():
    os.makedirs(os.path.join(ROOT, "data"), exist_ok=True)
    os.makedirs(os.path.join(ROOT, "results", "tables"), exist_ok=True)
    sampler = qmc.LatinHypercube(d=len(RANGES), seed=SEED)
    lo = np.array([v[0] for v in RANGES.values()])
    hi = np.array([v[1] for v in RANGES.values()])
    X = qmc.scale(sampler.random(N_SAMPLES), lo, hi)
    X = np.round(X, 2)

    rows, bad = [], []
    t0 = time.perf_counter()
    for i, (L, wD, wL, fc, fy) in enumerate(X):
        des, reason = eng.optimal_design(L, wD, wL, fc, fy)
        base = dict(L_m=L, wD_kNm=wD, wL_kNm=wL, fc_MPa=fc, fy_MPa=fy)
        if des is None:
            bad.append({**base, "reason": reason})
        else:
            rows.append({**base, **{k: des[k] for k in eng.OUTPUT_KEYS}, "utilization": des["utilization"]})
        if (i + 1) % 2000 == 0:
            print(f"  {i+1}/{N_SAMPLES}  valid={len(rows)}  infeasible={len(bad)}")
    elapsed = time.perf_counter() - t0

    df = pd.DataFrame(rows).rename(columns={
        "b": "b_mm", "h": "h_mm", "d": "d_mm", "db": "bar_dia_mm", "n": "n_bars", "As": "As_mm2",
        "As_req": "As_req_mm2", "As_min": "As_min_mm2", "Mu": "Mu_kNm", "phiMn": "phiMn_kNm",
        "Vu": "Vu_kN", "phiVn": "phiVn_kN", "s": "stirrup_s_mm", "sw": "self_weight_kNm",
        "wu": "wu_kNm", "vol_c": "concrete_m3", "form": "formwork_m2", "steel_mass": "steel_kg",
        "cost": "cost_usd"})
    df.to_csv(os.path.join(ROOT, "data", "beam_dataset.csv"), index=False)
    pd.DataFrame(bad).to_csv(os.path.join(ROOT, "data", "infeasible_inputs.csv"), index=False)

    # sanity: every stored design must satisfy the strength check
    assert (df["phiMn_kNm"] >= df["Mu_kNm"] - 1e-6).all()
    assert (df["As_mm2"] >= df["As_min_mm2"] - 1e-6).all()
    assert (df["ratio_live"] <= 1 + 1e-9).all() and (df["ratio_lt"] <= 1 + 1e-9).all()

    summ = df.describe().T[["min", "mean", "std", "max"]]
    summ.to_csv(os.path.join(ROOT, "results", "tables", "dataset_summary.csv"))
    reasons = pd.Series([b["reason"] for b in bad]).value_counts().to_dict() if bad else {}
    with open(os.path.join(ROOT, "results", "tables", "generation_log.txt"), "w") as f:
        f.write(f"samples={N_SAMPLES}\nvalid={len(df)}\ninfeasible={len(bad)}\nreasons={reasons}\n"
                f"time_total_s={elapsed:.2f}\ntime_per_design_ms={elapsed/N_SAMPLES*1000:.3f}\n"
                f"candidates_per_input={len(eng.candidates()['b'])}\n")
    print(f"done: {len(df)} valid, {len(bad)} infeasible {reasons}, {elapsed:.1f} s "
          f"({elapsed/N_SAMPLES*1000:.2f} ms per exhaustive search)")


if __name__ == "__main__":
    main()
