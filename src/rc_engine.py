"""
rc_engine.py - ACI 318-19 design engine for simply supported rectangular RC beams
under uniformly distributed load.

This single module is used by:
  * generate_dataset.py  (exhaustive cost-optimal search -> dataset)
  * validate_engine.py   (independent hand-calculation checks)
  * ml_study.py          (ML-proposes / ACI-checks hybrid pipeline)
The web tool (web/engine.js) is a line-by-line port of this file.

Units: mm, N, MPa internally; loads in kN/m (= N/mm); span in m; moments in kN.m.

ACI 318-19 provisions implemented
---------------------------------
Flexure   22.2  equivalent rectangular stress block, beta1 per Table 22.2.2.4.3
          21.2.2 strength reduction factor phi from net tensile strain (Table 21.2.2)
          9.3.3.1 net tensile strain eps_t >= 0.004 for beams
          9.6.1.2 minimum flexural reinforcement
          25.2.1/25.2.2 minimum clear spacing between bars / layers
Shear     22.5.5.1 Vc = 0.17*lambda*sqrt(f'c)*b*d (valid because Av >= Av,min is always provided)
          22.5.1.2 upper limit on Vs (0.66 sqrt(f'c) b d)
          9.6.3.4 minimum shear reinforcement, 9.7.6.2.2 maximum stirrup spacing
          9.4.3.2 critical section for shear at d from the face of support
Deflection 24.2.3.5 effective moment of inertia (Table 24.2.3.5, Bischoff-based form)
          24.2.4.1 long-term multiplier lambda_delta = xi / (1 + 50 rho'), xi = 2.0
          Table 24.2.2 limits: immediate live-load deflection <= L/360,
                       long-term (sustained) + live-load deflection <= L/240
Loads     5.3.1 U = max(1.4D, 1.2D + 1.6L); self-weight added automatically (gamma = 24 kN/m3)
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field, asdict

import numpy as np

# ---------------------------------------------------------------- constants
ES = 200_000.0          # MPa, steel modulus
GAMMA_C = 24.0          # kN/m3, normal-weight reinforced concrete
STEEL_DENSITY = 7850.0  # kg/m3


@dataclass
class DesignSettings:
    cover: float = 40.0            # clear cover to stirrups, mm
    stirrup_dia: float = 10.0      # mm
    stirrup_legs: int = 2
    fyt: float = 420.0             # stirrup yield strength, MPa
    agg_size: float = 20.0         # nominal max aggregate size, mm
    hanger_dia: float = 12.0       # two top hanger bars, mm
    lambda_conc: float = 1.0       # normal-weight concrete
    xi: float = 2.0                # time-dependent factor, 5 years or more
    sustained_live_fraction: float = 0.0
    limit_live: float = 360.0      # immediate live-load deflection limit L/360
    limit_longterm: float = 240.0  # long-term + live deflection limit L/240
    # unit prices (typical values; see sensitivity study in ml_study.py)
    price_concrete: float = 110.0  # $/m3, supplied and placed
    price_steel: float = 1.10      # $/kg, supplied, cut, bent and fixed
    price_formwork: float = 30.0   # $/m2 (soffit + two sides)
    price_bar_fixing: float = 0.5  # $/m per longitudinal bar (handling/placing; favours fewer, larger bars)
    # search space
    b_values: tuple = tuple(range(200, 501, 50))
    h_values: tuple = tuple(range(300, 1001, 50))
    bar_dias: tuple = (12, 14, 16, 18, 20, 22, 25, 28, 32)
    n_bars: tuple = tuple(range(2, 13))
    max_layers: int = 2
    max_h_over_b: float = 3.0      # practical proportion limit used in the optimisation search


DEFAULT = DesignSettings()


def bar_area(db):
    return math.pi * np.asarray(db, dtype=float) ** 2 / 4.0


def beta1(fc):
    """ACI 318-19 Table 22.2.2.4.3."""
    return float(np.clip(0.85 - 0.05 * (fc - 28.0) / 7.0, 0.65, 0.85))


def phi_flexure(eps_t, fy):
    """ACI 318-19 Table 21.2.2 (other transverse reinforcement)."""
    eps_ty = fy / ES
    phi = 0.65 + 0.25 * (eps_t - eps_ty) / 0.003
    return np.clip(phi, 0.65, 0.90)


# ---------------------------------------------------------------- candidate grid
def build_candidates(s: DesignSettings = DEFAULT, b=None, h=None):
    """Static geometry for every (b, h, bar diameter, number of bars) candidate.
    Returns a dict of equal-length numpy arrays. Load- and material-independent."""
    b_vals = s.b_values if b is None else (b,)
    h_vals = s.h_values if h is None else (h,)
    rows = []
    for bb in b_vals:
        for hh in h_vals:
            if b is None and not (bb <= hh <= s.max_h_over_b * bb):   # practical proportions
                continue
            for db in s.bar_dias:
                clear = max(25.0, db, 4.0 / 3.0 * s.agg_size)      # 25.2.1
                width = bb - 2 * s.cover - 2 * s.stirrup_dia
                per_layer = int((width + clear) // (db + clear))
                if per_layer < 2:
                    continue
                dt = hh - s.cover - s.stirrup_dia - db / 2.0
                for n in s.n_bars:
                    if n <= per_layer:
                        layers, d = 1, dt
                    elif n <= s.max_layers * per_layer and s.max_layers >= 2:
                        layers = 2
                        n1, n2 = per_layer, n - per_layer
                        y2 = dt - db - max(25.0, db)                 # 25.2.2
                        d = (n1 * dt + n2 * y2) / n
                    else:
                        continue
                    rows.append((bb, hh, db, n, layers, dt, d))
    arr = np.array(rows, dtype=float)
    cand = dict(b=arr[:, 0], h=arr[:, 1], db=arr[:, 2], n=arr[:, 3],
                layers=arr[:, 4], dt=arr[:, 5], d=arr[:, 6])
    cand["As"] = cand["n"] * bar_area(cand["db"])
    return cand


_CAND_CACHE: dict = {}


def candidates(s: DesignSettings = DEFAULT):
    key = id(s)
    if key not in _CAND_CACHE:
        _CAND_CACHE[key] = build_candidates(s)
    return _CAND_CACHE[key]


# ---------------------------------------------------------------- vectorised checks
def evaluate(c, L, wD, wL, fc, fy, s: DesignSettings = DEFAULT):
    """Evaluate all candidates in dict `c` for one load case.
    L in m, wD = superimposed dead load (kN/m, self-weight added here), wL in kN/m."""
    b, h, d, dt, As = c["b"], c["h"], c["d"], c["dt"], c["As"]
    Lmm = L * 1000.0
    sqfc = math.sqrt(fc)

    # loads
    sw = GAMMA_C * b * h / 1e6                              # kN/m
    D = wD + sw
    wu = np.maximum(1.4 * D, 1.2 * D + 1.6 * wL)            # kN/m = N/mm
    Mu = wu * Lmm ** 2 / 8.0                                # N.mm

    # flexure
    b1 = beta1(fc)
    a = As * fy / (0.85 * fc * b)
    cna = a / b1
    eps_t = 0.003 * (dt - cna) / cna
    phi = phi_flexure(eps_t, fy)
    Mn = As * fy * (d - a / 2.0)
    phiMn = phi * Mn
    As_min = max(0.25 * sqfc, 1.4) / fy * b * d
    flex_ok = (phiMn >= Mu) & (eps_t >= 0.004) & (As >= As_min)

    # shear (critical section at d from support)
    Vu = wu * (Lmm / 2.0 - d)                               # N
    Vc = 0.17 * s.lambda_conc * sqfc * b * d
    Vs_req = np.maximum(Vu / 0.75 - Vc, 0.0)
    Vs_lim = 0.66 * sqfc * b * d
    Av = s.stirrup_legs * bar_area(s.stirrup_dia)
    with np.errstate(divide="ignore"):
        s_strength = np.where(Vs_req > 0, Av * s.fyt * d / np.maximum(Vs_req, 1e-9), np.inf)
    s_max = np.where(Vs_req > 0.33 * sqfc * b * d, np.minimum(d / 4, 300.0), np.minimum(d / 2, 600.0))
    s_avmin = Av * s.fyt / (max(0.062 * sqfc, 0.35) * b)
    s_use = np.floor(np.minimum(np.minimum(s_strength, s_max), s_avmin) / 25.0) * 25.0
    shear_ok = (Vs_req <= Vs_lim) & (s_use >= 75.0)
    phiVn = 0.75 * (Vc + Av * s.fyt * d / np.maximum(s_use, 1.0))

    # deflection
    Ec = 4700.0 * sqfc
    Ig = b * h ** 3 / 12.0
    fr = 0.62 * s.lambda_conc * sqfc
    Mcr = fr * Ig / (h / 2.0)
    nm = ES / Ec
    kd = (np.sqrt((nm * As) ** 2 + 2.0 * b * nm * As * d) - nm * As) / b
    Icr = b * kd ** 3 / 3.0 + nm * As * (d - kd) ** 2

    def Ie(Ma):
        r = (2.0 / 3.0) * Mcr / Ma
        val = Icr / (1.0 - r ** 2 * (1.0 - Icr / Ig))
        return np.where(Ma <= (2.0 / 3.0) * Mcr, Ig, np.minimum(val, Ig))

    w_sus = D + s.sustained_live_fraction * wL
    Ma_sus = w_sus * Lmm ** 2 / 8.0
    Ma_tot = (D + wL) * Lmm ** 2 / 8.0
    k = 5.0 * Lmm ** 4 / (384.0 * Ec)
    defl_sus = k * w_sus / Ie(Ma_sus)
    defl_tot = k * (D + wL) / Ie(Ma_tot)
    defl_live = defl_tot - defl_sus
    lam = s.xi / (1.0 + 50.0 * 0.0)                          # rho' = 0
    defl_lt = lam * defl_sus + defl_live
    ratio_live = defl_live / (Lmm / s.limit_live)
    ratio_lt = defl_lt / (Lmm / s.limit_longterm)
    defl_ok = (ratio_live <= 1.0) & (ratio_lt <= 1.0)

    # quantities and cost
    vol_c = b * h * Lmm / 1e9                                         # m3
    form = (2 * h + b) * Lmm / 1e6                                    # m2
    n_st = np.floor(Lmm / np.maximum(s_use, 1.0)) + 1
    st_len = 2 * (b - 2 * s.cover - s.stirrup_dia) + 2 * (h - 2 * s.cover - s.stirrup_dia) + 2 * max(6 * s.stirrup_dia, 75.0)
    steel_mass = (As * Lmm + 2 * bar_area(s.hanger_dia) * Lmm
                  + n_st * st_len * bar_area(s.stirrup_dia)) / 1e9 * STEEL_DENSITY   # kg
    cost = (s.price_concrete * vol_c + s.price_steel * steel_mass + s.price_formwork * form
            + s.price_bar_fixing * c["n"] * L)

    # closed-form required As at the candidate's d (phi = 0.9 assumed), for information
    Rn = Mu / (0.9 * b * d ** 2)
    disc = 1.0 - 2.0 * Rn / (0.85 * fc)
    As_req = np.where(disc > 0, 0.85 * fc / fy * (1.0 - np.sqrt(np.clip(disc, 0, None))) * b * d, np.nan)

    return dict(sw=sw, wu=wu, Mu=Mu / 1e6, eps_t=eps_t, phi=phi, phiMn=phiMn / 1e6, As_min=As_min,
                As_req=As_req, Vu=Vu / 1e3, phiVn=phiVn / 1e3, s=s_use,
                ratio_live=ratio_live, ratio_lt=ratio_lt, defl_lt=defl_lt, defl_live=defl_live,
                flex_ok=flex_ok, shear_ok=shear_ok, defl_ok=defl_ok,
                ok=flex_ok & shear_ok & defl_ok,
                vol_c=vol_c, form=form, steel_mass=steel_mass, cost=cost)


OUTPUT_KEYS = ["b", "h", "d", "db", "n", "layers", "As", "As_req", "As_min", "Mu", "phiMn", "eps_t", "phi",
               "Vu", "phiVn", "s", "ratio_live", "ratio_lt", "sw", "wu",
               "vol_c", "form", "steel_mass", "cost"]


def _pick(c, r, i):
    out = {}
    for k in OUTPUT_KEYS:
        src = c if k in c else r
        out[k] = float(src[k][i])
    out["utilization"] = out["Mu"] / out["phiMn"]
    return out


def optimal_design(L, wD, wL, fc, fy, s: DesignSettings = DEFAULT):
    """Exhaustive search over all candidates; returns (best_design_dict or None, failure_reason)."""
    c = candidates(s)
    r = evaluate(c, L, wD, wL, fc, fy, s)
    ok = r["ok"]
    if not ok.any():
        if not r["flex_ok"].any():
            reason = "flexure"
        elif not (r["flex_ok"] & r["shear_ok"]).any():
            reason = "shear"
        else:
            reason = "deflection"
        return None, reason
    cost = np.where(ok, r["cost"], np.inf)
    i = int(np.argmin(cost))
    return _pick(c, r, i), "ok"


def design_section(b, h, L, wD, wL, fc, fy, s: DesignSettings = DEFAULT):
    """Cheapest compliant reinforcement for a GIVEN section b x h (used by the web tool
    'Design Beam' button, the validation script and the ML hybrid check)."""
    c = build_candidates(s, b=b, h=h)
    if len(c["b"]) == 0:
        return None, "no bar fits"
    r = evaluate(c, L, wD, wL, fc, fy, s)
    ok = r["ok"]
    if not ok.any():
        if not r["flex_ok"].any():
            return None, "flexure"
        if not (r["flex_ok"] & r["shear_ok"]).any():
            return None, "shear"
        return None, "deflection"
    i = int(np.argmin(np.where(ok, r["cost"], np.inf)))
    return _pick(c, r, i), "ok"


def check_and_repair(b, h, L, wD, wL, fc, fy, s: DesignSettings = DEFAULT, max_steps=20):
    """ML-proposes / ACI-checks step. Starting from a proposed section (snapped to the
    search grid), design the reinforcement; if no compliant reinforcement exists,
    increase h in 50 mm steps (then b) until the section passes every ACI check.
    Returns (design, n_repairs)."""
    bv, hv = np.array(s.b_values), np.array(s.h_values)
    b = float(bv[np.argmin(abs(bv - b))])
    h = float(hv[np.argmin(abs(hv - h))])
    h = max(h, b)
    while h > s.max_h_over_b * b and b < bv.max():     # same proportion rule as the search
        b += 50.0
    steps = 0
    while steps <= max_steps:
        des, _ = design_section(b, h, L, wD, wL, fc, fy, s)
        if des is not None:
            return des, steps
        steps += 1
        if h + 50.0 <= min(hv.max(), s.max_h_over_b * b):
            h += 50.0
        elif b < bv.max():
            b += 50.0
        elif h < hv.max():
            h += 50.0
        else:
            return None, steps
    return None, steps
