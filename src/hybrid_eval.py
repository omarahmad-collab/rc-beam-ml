"""
hybrid_eval.py - "ML proposes, ACI 318-19 checks" evaluation on the hold-out test set.

Uses the deployed neural networks (models/ann_models.pkl, written by export_web_model.py,
identical to the web tool's model). For every test input:
  1. ML proposal: the networks predict b and h,
  2. ACI check/repair: rc_engine.check_and_repair designs the cheapest compliant
     reinforcement for that section, enlarging h (then b) only if no compliant layout exists,
  3. the cost is compared with the exhaustive-search optimum.
The same check/repair is applied to a common rule-of-thumb starting section for comparison.

Outputs: results/tables/table_hybrid_summary.csv, hybrid_pipeline_per_case.csv,
         results/figures/fig08_hybrid_cost_gap.png
"""
import os
import pickle
import sys
import time

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402
from sklearn.model_selection import train_test_split  # noqa: E402

sys.path.insert(0, os.path.dirname(__file__))
import rc_engine as eng  # noqa: E402

ROOT = os.path.join(os.path.dirname(__file__), "..")
FIG = os.path.join(ROOT, "results", "figures")
TAB = os.path.join(ROOT, "results", "tables")
FEATURES = ["L_m", "wD_kNm", "wL_kNm", "fc_MPa", "fy_MPa"]
SEED = 42
C = ["#257de0", "#f47230"]
plt.rcParams.update({"font.family": "DejaVu Sans", "font.size": 9, "axes.grid": True, "grid.color": "#e6e6e6",
                     "axes.spines.top": False, "axes.spines.right": False, "savefig.dpi": 300,
                     "savefig.bbox": "tight", "legend.frameon": False, "axes.edgecolor": "#666666"})


def rule_of_thumb(L):
    """Common preliminary sizing: h = L/12 rounded up to 50 mm, b = h/2 rounded to 50 mm (>= 200)."""
    h = np.ceil(L * 1000 / 12 / 50) * 50
    b = np.maximum(200, np.round(h / 2 / 50) * 50)
    return b, h


def main():
    df = pd.read_csv(os.path.join(ROOT, "data", "beam_dataset.csv"))
    with open(os.path.join(ROOT, "models", "ann_models.pkl"), "rb") as f:
        nets = pickle.load(f)

    def predict(tgt, X):
        m = nets[tgt]
        return m["net"].predict(m["scaler"].transform(X)) * m["y_std"] + m["y_mean"]

    _, idx_te = train_test_split(np.arange(len(df)), test_size=0.2, random_state=SEED)
    te = df.iloc[idx_te].reset_index(drop=True)
    Xte = te[FEATURES].values
    t0 = time.perf_counter()
    pb, ph = predict("b_mm", Xte), predict("h_mm", Xte)
    t_inf_batch = (time.perf_counter() - t0) / len(Xte)
    t0 = time.perf_counter()
    for _ in range(200):
        predict("b_mm", Xte[:1]), predict("h_mm", Xte[:1])
    t_inf_one = (time.perf_counter() - t0) / 200

    rows, t_ml, t_rt, t_ex = [], [], [], []
    for i, r in te.iterrows():
        args = (r.L_m, r.wD_kNm, r.wL_kNm, r.fc_MPa, r.fy_MPa)
        t0 = time.perf_counter()
        d_ml, n_ml = eng.check_and_repair(pb[i], ph[i], *args)
        t_ml.append(time.perf_counter() - t0)
        b_rt, h_rt = rule_of_thumb(r.L_m)
        t0 = time.perf_counter()
        d_rt, n_rt = eng.check_and_repair(b_rt, h_rt, *args)
        t_rt.append(time.perf_counter() - t0)
        t0 = time.perf_counter()
        opt, _ = eng.optimal_design(*args)
        t_ex.append(time.perf_counter() - t0)
        rows.append(dict(L_m=r.L_m, cost_opt=opt["cost"], b_opt=opt["b"], h_opt=opt["h"],
                         b_pred=pb[i], h_pred=ph[i],
                         ml_ok=d_ml is not None, ml_repairs=n_ml, ml_cost=d_ml["cost"] if d_ml else np.nan,
                         ml_b=d_ml["b"] if d_ml else np.nan, ml_h=d_ml["h"] if d_ml else np.nan,
                         rt_ok=d_rt is not None, rt_repairs=n_rt, rt_cost=d_rt["cost"] if d_rt else np.nan))
    hyb = pd.DataFrame(rows)
    hyb["ml_exact"] = (hyb.ml_b == hyb.b_opt) & (hyb.ml_h == hyb.h_opt)
    hyb["ml_gap_%"] = (hyb.ml_cost / hyb.cost_opt - 1) * 100
    hyb["rt_gap_%"] = (hyb.rt_cost / hyb.cost_opt - 1) * 100
    assert (hyb["ml_gap_%"] > -1e-6).all() and (hyb["rt_gap_%"] > -1e-6).all(), "cheaper than optimum?"
    hyb.to_csv(os.path.join(TAB, "hybrid_pipeline_per_case.csv"), index=False)

    summ = pd.DataFrame([
        dict(method="ML proposal (ANN) + ACI check/repair", compliant_pct=hyb.ml_ok.mean() * 100,
             no_repair_pct=(hyb.ml_repairs == 0).mean() * 100, exact_optimum_pct=hyb.ml_exact.mean() * 100,
             within_1pct=(hyb["ml_gap_%"] <= 1).mean() * 100,
             mean_gap_pct=hyb["ml_gap_%"].mean(), median_gap_pct=hyb["ml_gap_%"].median(),
             p95_gap_pct=hyb["ml_gap_%"].quantile(0.95), max_gap_pct=hyb["ml_gap_%"].max(),
             mean_time_ms=(np.mean(t_ml) + t_inf_one) * 1000),
        dict(method="Rule of thumb (h = L/12, b = h/2) + ACI check/repair", compliant_pct=hyb.rt_ok.mean() * 100,
             no_repair_pct=(hyb.rt_repairs == 0).mean() * 100, exact_optimum_pct=np.nan,
             within_1pct=(hyb["rt_gap_%"] <= 1).mean() * 100,
             mean_gap_pct=hyb["rt_gap_%"].mean(), median_gap_pct=hyb["rt_gap_%"].median(),
             p95_gap_pct=hyb["rt_gap_%"].quantile(0.95), max_gap_pct=hyb["rt_gap_%"].max(),
             mean_time_ms=np.mean(t_rt) * 1000),
        dict(method="Exhaustive search (reference optimum)", compliant_pct=100.0, no_repair_pct=np.nan,
             exact_optimum_pct=100.0, within_1pct=100.0, mean_gap_pct=0.0, median_gap_pct=0.0, p95_gap_pct=0.0,
             max_gap_pct=0.0, mean_time_ms=np.mean(t_ex) * 1000),
    ])
    summ.to_csv(os.path.join(TAB, "table_hybrid_summary.csv"), index=False)
    with open(os.path.join(TAB, "hybrid_timing.txt"), "w") as f:
        f.write(f"ann_inference_one_input_ms={t_inf_one*1000:.3f}\nann_inference_batch_per_input_ms={t_inf_batch*1000:.4f}\n"
                f"check_repair_mean_ms={np.mean(t_ml)*1000:.3f}\nexhaustive_mean_ms={np.mean(t_ex)*1000:.3f}\n")

    fig, ax = plt.subplots(figsize=(6.2, 3.2))
    bins = np.linspace(0, np.nanpercentile(hyb["rt_gap_%"], 99), 40)
    ax.hist(hyb["rt_gap_%"], bins=bins, color=C[1], alpha=0.85, label="Rule of thumb + ACI check",
            edgecolor="white", linewidth=0.4)
    ax.hist(hyb["ml_gap_%"], bins=bins, color=C[0], alpha=0.85, label="ML proposal + ACI check",
            edgecolor="white", linewidth=0.4)
    ax.set_xlabel("Cost above the exhaustive-search optimum (%)")
    ax.set_ylabel("Test designs")
    ax.legend()
    fig.savefig(os.path.join(FIG, "fig08_hybrid_cost_gap.png"))
    print(summ.round(3).to_string(index=False))
    print("repairs (ML):", hyb.ml_repairs.value_counts().to_dict())


if __name__ == "__main__":
    main()
