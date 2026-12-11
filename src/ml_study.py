"""
ml_study.py - complete machine-learning study for the paper.

Problem (inverse / preliminary design):
    inputs  : span L, superimposed dead load wD, live load wL, f'c, fy
    outputs : cost-optimal section depth h, width b, provided steel area As, and cost
Every number and figure in the paper's results section is produced by this script.

Steps
  1. dataset description (figures 2-3, table of statistics, governing checks)
  2. hyperparameter tuning, 5-fold CV on the training set, for 7 algorithms x 4 targets
  3. hold-out test metrics (R2, MAE, RMSE, MAPE, max error, under-prediction share)
  4. corrected resampled t-test between the two best models
  5. physics-informed feature ablation
  6. SHAP interpretation
  7. extrapolation test (train L <= 8 m, test L > 8 m)
  8. (hybrid ML-proposes / ACI-checks evaluation is in hybrid_eval.py)
  9. unit-price sensitivity of the optimum
 10. (deployment-model export is done by export_web_model.py)
"""
import json
import os
import sys
import time
import warnings

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402
from scipy import stats  # noqa: E402
from scipy.stats import loguniform, randint, uniform  # noqa: E402
from sklearn.base import clone  # noqa: E402
from sklearn.ensemble import RandomForestRegressor  # noqa: E402
from sklearn.linear_model import LinearRegression  # noqa: E402
from sklearn.model_selection import KFold, RandomizedSearchCV, RepeatedKFold, train_test_split  # noqa: E402
from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score  # noqa: E402
from sklearn.neural_network import MLPRegressor  # noqa: E402
from sklearn.pipeline import make_pipeline  # noqa: E402
from sklearn.preprocessing import StandardScaler  # noqa: E402
from sklearn.svm import SVR  # noqa: E402
from sklearn.tree import DecisionTreeRegressor  # noqa: E402
import lightgbm as lgb  # noqa: E402
import shap  # noqa: E402
import xgboost as xgb  # noqa: E402

sys.path.insert(0, os.path.dirname(__file__))
import rc_engine as eng  # noqa: E402

warnings.filterwarnings("ignore")
ROOT = os.path.join(os.path.dirname(__file__), "..")
FIG = os.path.join(ROOT, "results", "figures")
TAB = os.path.join(ROOT, "results", "tables")
for p in (FIG, TAB):
    os.makedirs(p, exist_ok=True)

SEED = 42
QUICK = os.environ.get("QUICK") == "1"        # QUICK=1 for a fast smoke run
N_ITER_TREE = 4 if QUICK else 20
N_ITER_SLOW = 2 if QUICK else 6
FEATURES = ["L_m", "wD_kNm", "wL_kNm", "fc_MPa", "fy_MPa"]
FEATURE_LABELS = {"L_m": "Span L", "wD_kNm": "Dead load wD", "wL_kNm": "Live load wL",
                  "fc_MPa": "Concrete f'c", "fy_MPa": "Steel fy"}
TARGETS = {"h_mm": "Depth h (mm)", "b_mm": "Width b (mm)", "As_mm2": "Steel area As (mm²)",
           "cost_usd": "Cost ($)"}

# ---------------------------------------------------------------- figure style
C = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"]
INK, INK2, GRID = "#191919", "#666666", "#e6e6e6"
plt.rcParams.update({
    "font.family": "DejaVu Sans", "font.size": 9, "axes.edgecolor": INK2, "axes.labelcolor": INK,
    "xtick.color": INK2, "ytick.color": INK2, "axes.grid": True, "grid.color": GRID,
    "grid.linewidth": 0.6, "axes.spines.top": False, "axes.spines.right": False,
    "savefig.dpi": 300, "savefig.bbox": "tight", "legend.frameon": False,
})


def save(fig, name):
    fig.savefig(os.path.join(FIG, name))
    plt.close(fig)


def metrics(y, p):
    err = p - y
    return dict(R2=r2_score(y, p), MAE=mean_absolute_error(y, p), RMSE=mean_squared_error(y, p) ** 0.5,
                MAPE=float(np.mean(np.abs(err) / np.abs(y)) * 100), MaxAE=float(np.max(np.abs(err))),
                Under=float(np.mean(err < 0) * 100), MeanErr=float(np.mean(err)))


# ---------------------------------------------------------------- models and search spaces
def model_zoo():
    return {
        "LR": (LinearRegression(), {}, 1),
        "DT": (DecisionTreeRegressor(random_state=SEED),
               {"max_depth": randint(4, 25), "min_samples_leaf": randint(1, 20)}, N_ITER_TREE),
        "RF": (RandomForestRegressor(random_state=SEED, n_jobs=-1),
               {"n_estimators": randint(100, 400), "max_depth": [None, 10, 15, 20, 30],
                "min_samples_leaf": randint(1, 8), "max_features": [0.6, 0.8, 1.0]}, N_ITER_TREE),
        "XGBoost": (xgb.XGBRegressor(random_state=SEED, n_jobs=2, verbosity=0, tree_method="hist"),
                    {"n_estimators": randint(200, 1200), "max_depth": randint(3, 9),
                     "learning_rate": loguniform(0.01, 0.2), "subsample": uniform(0.6, 0.4),
                     "colsample_bytree": uniform(0.6, 0.4), "min_child_weight": randint(1, 10),
                     "reg_lambda": loguniform(0.1, 10)}, N_ITER_TREE),
        "LightGBM": (lgb.LGBMRegressor(random_state=SEED, n_jobs=2, verbose=-1),
                     {"n_estimators": randint(200, 1200), "num_leaves": randint(15, 127),
                      "learning_rate": loguniform(0.01, 0.2), "subsample": uniform(0.6, 0.4),
                      "subsample_freq": [1], "colsample_bytree": uniform(0.6, 0.4),
                      "min_child_samples": randint(5, 50)}, N_ITER_TREE),
        "SVR": (make_pipeline(StandardScaler(), SVR(cache_size=1000)),
                {"svr__C": loguniform(1, 300), "svr__gamma": loguniform(1e-3, 1),
                 "svr__epsilon": loguniform(1e-3, 1)}, N_ITER_SLOW),
        "ANN": (make_pipeline(StandardScaler(), MLPRegressor(max_iter=1500, early_stopping=True,
                                                             random_state=SEED)),
                {"mlpregressor__hidden_layer_sizes": [(64, 64), (128, 64), (64, 64, 32), (128, 128, 64)],
                 "mlpregressor__alpha": loguniform(1e-5, 1e-2),
                 "mlpregressor__learning_rate_init": loguniform(1e-4, 1e-2)}, N_ITER_SLOW),
    }


def needs_scaled_target(name):
    return name in ("SVR", "ANN")


class ScaledY:
    """Wrap a regressor so the target is standardised during fitting (SVR / ANN)."""
    def __init__(self, est):
        self.est = est

    def fit(self, X, y):
        self.mu, self.sd = y.mean(), y.std()
        self.est.fit(X, (y - self.mu) / self.sd)
        return self

    def predict(self, X):
        return self.est.predict(X) * self.sd + self.mu


def tune(name, X, y):
    base, space, n_iter = model_zoo()[name]
    yy = (y - y.mean()) / y.std() if needs_scaled_target(name) else y
    cv = KFold(5, shuffle=True, random_state=SEED)
    if not space:
        search_est = base
        scores = []
        for tr, va in cv.split(X):
            m = clone(base).fit(X[tr], yy[tr])
            scores.append(mean_squared_error(yy[va], m.predict(X[va])) ** 0.5)
        best_params, cv_rmse, cv_sd = {}, np.mean(scores), np.std(scores)
        est = clone(base)
    else:
        rs = RandomizedSearchCV(base, space, n_iter=n_iter, cv=cv, random_state=SEED,
                                scoring="neg_root_mean_squared_error", n_jobs=1 if name in ("RF", "XGBoost", "LightGBM") else 2)
        rs.fit(X, yy)
        i = rs.best_index_
        cv_rmse = -rs.cv_results_["mean_test_score"][i]
        cv_sd = rs.cv_results_["std_test_score"][i]
        best_params = rs.best_params_
        est = clone(base).set_params(**best_params)
    if needs_scaled_target(name):
        cv_rmse, cv_sd = cv_rmse * y.std(), cv_sd * y.std()
        est = ScaledY(est)
    return est, best_params, cv_rmse, cv_sd


def corrected_ttest(a, b, n_train, n_test):
    """Nadeau & Bengio (2003) corrected resampled t-test on paired fold scores."""
    d = np.asarray(a) - np.asarray(b)
    k = len(d)
    var = np.var(d, ddof=1) * (1 / k + n_test / n_train)
    t = d.mean() / np.sqrt(var)
    p = 2 * stats.t.sf(abs(t), df=k - 1)
    return t, p


def add_physics(df):
    X = df[FEATURES].copy()
    wu0 = 1.2 * X["wD_kNm"] + 1.6 * X["wL_kNm"]
    X["Mu0_kNm"] = wu0 * X["L_m"] ** 2 / 8          # factored moment without self-weight
    X["ws_L3"] = (X["wD_kNm"] + X["wL_kNm"]) * X["L_m"] ** 3   # deflection-type demand
    X["M_over_fy"] = X["Mu0_kNm"] / X["fy_MPa"]
    return X


def rule_of_thumb(L):
    """Common preliminary sizing: h = L/12 rounded up to 50 mm, b = h/2 (>= 200)."""
    h = np.ceil(L * 1000 / 12 / 50) * 50
    b = np.maximum(200, np.round(h / 2 / 50) * 50)
    return b, h


# ================================================================== main
def main():
    t_start = time.time()
    df = pd.read_csv(os.path.join(ROOT, "data", "beam_dataset.csv"))
    print(f"dataset: {len(df)} designs")
    log = {}

    # ------------------------------------------------ 1. dataset description
    desc = df[FEATURES + list(TARGETS)].describe().T[["min", "mean", "std", "max"]]
    desc.to_csv(os.path.join(TAB, "table_dataset_stats.csv"))
    defl_ratio = df[["ratio_lt", "ratio_live"]].max(axis=1)
    log["governing"] = {
        "deflection_governs_%": float((defl_ratio > df["utilization"]).mean() * 100),
        "flexure_governs_%": float((defl_ratio <= df["utilization"]).mean() * 100),
        "longterm_ratio_above_0.9_%": float((df["ratio_lt"] >= 0.9).mean() * 100),
        "utilization_above_0.9_%": float((df["utilization"] >= 0.9).mean() * 100),
        "two_layers_%": float((df["layers"] == 2).mean() * 100),
        "unique_As": int(df["As_mm2"].nunique()),
        "b_counts": df["b_mm"].value_counts().sort_index().to_dict(),
        "As_over_As_req_mean": float((df["As_mm2"] / df["As_req_mm2"]).mean()),
    }

    fig, axes = plt.subplots(2, 4, figsize=(9.5, 4.4))
    cols = FEATURES + ["h_mm", "b_mm", "As_mm2"]
    labels = ["L (m)", "wD (kN/m)", "wL (kN/m)", "f'c (MPa)", "fy (MPa)", "h (mm)", "b (mm)", "As (mm²)"]
    for ax, col, lab, k in zip(axes.flat, cols, labels, range(8)):
        color = C[0] if k < 5 else C[1]
        if col in ("h_mm", "b_mm"):
            vc = df[col].value_counts().sort_index()
            ax.bar(vc.index, vc.values, width=40 if col == "h_mm" else 40, color=color, edgecolor="white", linewidth=0.5)
        else:
            ax.hist(df[col], bins=25, color=color, edgecolor="white", linewidth=0.5)
        ax.set_xlabel(lab)
        ax.set_ylabel("Count" if k % 4 == 0 else "")
    fig.tight_layout()
    save(fig, "fig02_dataset_distributions.png")

    corr = df[FEATURES + ["h_mm", "b_mm", "As_mm2", "cost_usd"]].corr()
    fig, ax = plt.subplots(figsize=(5.6, 4.6))
    im = ax.imshow(corr.values, cmap="RdBu_r", vmin=-1, vmax=1)
    names = ["L", "wD", "wL", "f'c", "fy", "h", "b", "As", "Cost"]
    ax.set_xticks(range(len(names)), names)
    ax.set_yticks(range(len(names)), names)
    ax.grid(False)
    for i in range(len(names)):
        for j in range(len(names)):
            v = corr.values[i, j]
            ax.text(j, i, f"{v:.2f}", ha="center", va="center", fontsize=7,
                    color="white" if abs(v) > 0.6 else INK)
    fig.colorbar(im, ax=ax, fraction=0.046, pad=0.04, label="Pearson r")
    save(fig, "fig03_correlation.png")

    # ------------------------------------------------ 2-3. tuning + test metrics
    X = df[FEATURES].values
    idx_tr, idx_te = train_test_split(np.arange(len(df)), test_size=0.2, random_state=SEED)
    Xtr, Xte = X[idx_tr], X[idx_te]
    results, fitted, params_rows, cv_rows = [], {}, [], []
    for tgt in TARGETS:
        ytr, yte = df[tgt].values[idx_tr], df[tgt].values[idx_te]
        for name in model_zoo():
            t0 = time.time()
            est, bp, cv_rmse, cv_sd = tune(name, Xtr, ytr)
            est.fit(Xtr, ytr)
            t_fit = time.time() - t0
            p = est.predict(Xte)
            t1 = time.perf_counter()
            est.predict(Xte[:1])
            t_pred = (time.perf_counter() - t1) * 1000
            m = metrics(yte, p)
            results.append(dict(target=tgt, model=name, CV_RMSE=cv_rmse, CV_RMSE_sd=cv_sd, **m,
                                tune_fit_s=t_fit, predict_one_ms=t_pred))
            fitted[(tgt, name)] = (est, p)
            params_rows.append(dict(target=tgt, model=name, params=json.dumps(
                {k: (round(v, 5) if isinstance(v, float) else v) for k, v in bp.items()}, default=str)))
            print(f"  {tgt:9s} {name:8s} CV-RMSE={cv_rmse:8.2f}±{cv_sd:6.2f}  test R2={m['R2']:.4f} "
                  f"MAE={m['MAE']:.2f} ({t_fit:.0f}s)", flush=True)
    res = pd.DataFrame(results)
    res.to_csv(os.path.join(TAB, "table_model_performance.csv"), index=False)
    pd.DataFrame(params_rows).to_csv(os.path.join(TAB, "table_hyperparameters.csv"), index=False)

    best = {t: res[res.target == t].sort_values("RMSE").iloc[0]["model"] for t in TARGETS}
    log["best_model"] = best

    # predicted vs actual, all models, for h and As
    for tgt, fname in [("As_mm2", "fig04_pred_vs_actual_As.png"), ("h_mm", "fig05_pred_vs_actual_h.png")]:
        yte = df[tgt].values[idx_te]
        fig, axes = plt.subplots(2, 4, figsize=(9.5, 4.9), sharex=True, sharey=True)
        lo, hi = yte.min() * 0.9, yte.max() * 1.05
        for ax, name in zip(axes.flat, model_zoo()):
            p = fitted[(tgt, name)][1]
            ax.plot([lo, hi], [lo, hi], color=INK2, lw=1, ls="--")
            ax.scatter(yte, p, s=6, alpha=0.35, color=C[0], linewidths=0)
            r = res[(res.target == tgt) & (res.model == name)].iloc[0]
            ax.text(0.04, 0.96, f"{name}\nR² = {r.R2:.3f}\nMAE = {r.MAE:.1f}", transform=ax.transAxes,
                    va="top", fontsize=8, color=INK)
            ax.set_xlim(lo, hi)
            ax.set_ylim(lo, hi)
        axes.flat[-1].axis("off")
        for ax in axes[1]:
            ax.set_xlabel("Optimal (exhaustive search)")
        for ax in axes[:, 0]:
            ax.set_ylabel("Predicted")
        fig.tight_layout()
        save(fig, fname)

    # ------------------------------------------------ 4. significance test (two best models, As and h)
    sig_rows = []
    for tgt in ["As_mm2", "h_mm"]:
        order = res[res.target == tgt].sort_values("RMSE")["model"].tolist()[:2]
        ytr = df[tgt].values[idx_tr]
        rkf = RepeatedKFold(n_splits=5, n_repeats=2 if QUICK else 4, random_state=SEED)
        sc = {m: [] for m in order}
        for tr, va in rkf.split(Xtr):
            for m in order:
                est = fitted[(tgt, m)][0]
                e2 = ScaledY(clone(est.est)) if isinstance(est, ScaledY) else clone(est)
                e2.fit(Xtr[tr], ytr[tr])
                sc[m].append(mean_squared_error(ytr[va], e2.predict(Xtr[va])) ** 0.5)
        t, p = corrected_ttest(sc[order[0]], sc[order[1]], len(Xtr) * 0.8, len(Xtr) * 0.2)
        sig_rows.append(dict(target=tgt, model_A=order[0], model_B=order[1],
                             RMSE_A=np.mean(sc[order[0]]), RMSE_B=np.mean(sc[order[1]]), t=t, p_value=p,
                             folds=len(sc[order[0]])))
    pd.DataFrame(sig_rows).to_csv(os.path.join(TAB, "table_significance.csv"), index=False)

    # ------------------------------------------------ 5. physics-informed feature ablation (XGBoost)
    abl = []
    Xp = add_physics(df).values
    for tgt in ["As_mm2", "h_mm", "cost_usd"]:
        ytr, yte = df[tgt].values[idx_tr], df[tgt].values[idx_te]
        est = fitted[(tgt, "XGBoost")][0]
        for setname, XX in [("5 raw inputs", X), ("raw + physics features", Xp)]:
            e2 = clone(est).fit(XX[idx_tr], ytr)
            abl.append(dict(target=tgt, features=setname, **metrics(yte, e2.predict(XX[idx_te]))))
        lr = LinearRegression().fit(Xp[idx_tr], ytr)
        abl.append(dict(target=tgt, features="LR, raw + physics features", **metrics(yte, lr.predict(Xp[idx_te]))))
    pd.DataFrame(abl).to_csv(os.path.join(TAB, "table_feature_ablation.csv"), index=False)

    # ------------------------------------------------ 6. SHAP (XGBoost)
    shap_rows = []
    fig, axes = plt.subplots(1, 2, figsize=(9.5, 3.4))
    Xte_df = pd.DataFrame(Xte, columns=[FEATURE_LABELS[f] for f in FEATURES])
    for ax, tgt in zip(axes, ["As_mm2", "h_mm"]):
        est = fitted[(tgt, "XGBoost")][0]
        sv = shap.TreeExplainer(est).shap_values(Xte_df)
        mean_abs = np.abs(sv).mean(axis=0)
        share = mean_abs / mean_abs.sum() * 100
        for f, v, s_ in zip(FEATURES, mean_abs, share):
            shap_rows.append(dict(target=tgt, feature=f, mean_abs_shap=v, share_pct=s_))
        order = np.argsort(mean_abs)
        rng = np.random.default_rng(SEED)
        for row, j in enumerate(order):
            vals = Xte[:, j]
            cnorm = (vals - vals.min()) / (vals.max() - vals.min())
            jitter = rng.uniform(-0.25, 0.25, len(vals))
            ax.scatter(sv[:, j], row + jitter, c=cnorm, cmap="coolwarm", s=4, alpha=0.6, linewidths=0)
        ax.set_yticks(range(len(order)), [FEATURE_LABELS[FEATURES[j]] for j in order])
        ax.axvline(0, color=INK2, lw=0.8)
        ax.set_xlabel(f"SHAP value for {TARGETS[tgt]}")
        ax.grid(axis="y", visible=False)
    sm = plt.cm.ScalarMappable(cmap="coolwarm")
    cb = fig.colorbar(sm, ax=axes, fraction=0.02, pad=0.01, ticks=[0, 1])
    cb.ax.set_yticklabels(["low", "high"])
    cb.set_label("Feature value")
    save(fig, "fig06_shap_summary.png")
    pd.DataFrame(shap_rows).to_csv(os.path.join(TAB, "table_shap_importance.csv"), index=False)

    # SHAP dependence of As on L coloured by fy, and h on L
    fig, axes = plt.subplots(1, 2, figsize=(9.5, 3.3))
    for ax, tgt, col_f in zip(axes, ["As_mm2", "h_mm"], ["fy_MPa", "wD_kNm"]):
        est = fitted[(tgt, "XGBoost")][0]
        sv = shap.TreeExplainer(est).shap_values(Xte_df)
        j = FEATURES.index("L_m")
        k = FEATURES.index(col_f)
        sc_ = ax.scatter(Xte[:, j], sv[:, j], c=Xte[:, k], cmap="viridis", s=5, alpha=0.7, linewidths=0)
        ax.set_xlabel("Span L (m)")
        ax.set_ylabel(f"SHAP of L on {TARGETS[tgt].split(' (')[0]}")
        fig.colorbar(sc_, ax=ax, label=FEATURE_LABELS[col_f])
    fig.tight_layout()
    save(fig, "fig07_shap_dependence.png")

    # ------------------------------------------------ 7. extrapolation test
    ext = []
    m_in = df["L_m"] <= 8.0
    for tgt in ["As_mm2", "h_mm"]:
        for name in ["RF", "XGBoost", "LightGBM", "ANN"]:
            est = fitted[(tgt, name)][0]
            e2 = ScaledY(clone(est.est)) if isinstance(est, ScaledY) else clone(est)
            e2.fit(X[m_in.values], df[tgt].values[m_in.values])
            ext.append(dict(target=tgt, model=name, **metrics(df[tgt].values[~m_in.values], e2.predict(X[~m_in.values]))))
    pd.DataFrame(ext).to_csv(os.path.join(TAB, "table_extrapolation.csv"), index=False)

    # 8. hybrid ML-proposes / ACI-checks evaluation: see hybrid_eval.py (uses the deployed models)

    # ------------------------------------------------ 9. price sensitivity
    from scipy.stats import qmc
    Xs = qmc.scale(qmc.LatinHypercube(d=5, seed=7).random(300 if QUICK else 1500),
                   [3, 5, 5, 20, 400], [10, 30, 20, 50, 600])
    sens = []
    scen = {"Base prices": {}, "Steel +50%": {"price_steel": 1.65}, "Concrete +50%": {"price_concrete": 165.0},
            "Formwork +50%": {"price_formwork": 45.0}}
    for sname, kw in scen.items():
        s = eng.DesignSettings(**kw)
        out = [eng.optimal_design(*x, s=s)[0] for x in Xs]
        out = [o for o in out if o]
        sens.append(dict(scenario=sname, mean_h=np.mean([o["h"] for o in out]),
                         mean_b=np.mean([o["b"] for o in out]), mean_As=np.mean([o["As"] for o in out]),
                         mean_cost=np.mean([o["cost"] for o in out])))
    pd.DataFrame(sens).to_csv(os.path.join(TAB, "table_price_sensitivity.csv"), index=False)

    # 10. deployment models are exported by export_web_model.py (run after this script)

    log["runtime_min"] = (time.time() - t_start) / 60
    with open(os.path.join(TAB, "ml_log.json"), "w") as f:
        json.dump(log, f, indent=2, default=str)
    print(json.dumps(log, indent=2, default=str))


if __name__ == "__main__":
    main()
