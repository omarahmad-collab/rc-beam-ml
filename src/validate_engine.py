"""
validate_engine.py - independent verification of rc_engine.py

For a set of beams, the engine designs the reinforcement. The chosen section is then
re-checked by `hand_check`, a separate step-by-step scalar implementation written
directly from the ACI 318-19 clauses (no shared code with rc_engine). The script also
prints a fully worked example (Case 1) that is reproduced in the paper's appendix.

Output: results/tables/validation.csv
"""
import math
import os
import sys

import pandas as pd

sys.path.insert(0, os.path.dirname(__file__))
import rc_engine as eng  # noqa: E402

OUT = os.path.join(os.path.dirname(__file__), "..", "results", "tables")
os.makedirs(OUT, exist_ok=True)


def hand_check(b, h, db, n, L, wD, wL, fc, fy, verbose=False):
    cover, ds, fyt = 40.0, 10.0, 420.0
    p = print if verbose else (lambda *a, **k: None)
    # loads
    sw = 24.0 * (b / 1000) * (h / 1000)
    D = wD + sw
    wu = max(1.4 * D, 1.2 * D + 1.6 * wL)
    Mu = wu * L ** 2 / 8                        # kN.m
    p(f"Self-weight = 24 x {b/1000:.3f} x {h/1000:.3f} = {sw:.2f} kN/m;  D = {D:.2f} kN/m")
    p(f"wu = max(1.4D, 1.2D + 1.6L) = {wu:.2f} kN/m;  Mu = wu L^2/8 = {Mu:.1f} kN.m")
    # geometry
    Ab = math.pi * db ** 2 / 4
    As = n * Ab
    clear = max(25.0, db, 4 / 3 * 20.0)
    per_layer = int((b - 2 * cover - 2 * ds + clear) // (db + clear))
    dt = h - cover - ds - db / 2
    if n <= per_layer:
        d = dt
    else:
        d = (per_layer * dt + (n - per_layer) * (dt - db - max(25.0, db))) / n
    p(f"{n} bars of {db:.0f} mm, As = {As:.0f} mm2, bars per layer <= {per_layer}, dt = {dt:.1f} mm, d = {d:.1f} mm")
    # flexure
    b1 = 0.85 if fc <= 28 else max(0.65, 0.85 - 0.05 * (fc - 28) / 7)
    a = As * fy / (0.85 * fc * b)
    c = a / b1
    eps_t = 0.003 * (dt - c) / c
    eps_ty = fy / 200000
    if eps_t >= eps_ty + 0.003:
        phi = 0.90
    elif eps_t <= eps_ty:
        phi = 0.65
    else:
        phi = 0.65 + 0.25 * (eps_t - eps_ty) / 0.003
    Mn = As * fy * (d - a / 2) / 1e6
    As_min = max(0.25 * math.sqrt(fc), 1.4) / fy * b * d
    p(f"beta1 = {b1:.3f}, a = {a:.1f} mm, c = {c:.1f} mm, eps_t = {eps_t:.4f} -> phi = {phi:.3f}")
    p(f"phiMn = {phi:.3f} x {Mn:.1f} = {phi*Mn:.1f} kN.m  (Mu = {Mu:.1f});  As,min = {As_min:.0f} mm2")
    # shear
    Vu = wu * (L / 2 - d / 1000)
    Vc = 0.17 * math.sqrt(fc) * b * d / 1000
    Vs = max(Vu / 0.75 - Vc, 0.0)
    Av = 2 * math.pi * ds ** 2 / 4
    s_str = Av * fyt * d / (Vs * 1000) if Vs > 0 else float("inf")
    s_max = min(d / 4, 300) if Vs > 0.33 * math.sqrt(fc) * b * d / 1000 else min(d / 2, 600)
    s_min_av = Av * fyt / (max(0.062 * math.sqrt(fc), 0.35) * b)
    s = math.floor(min(s_str, s_max, s_min_av) / 25) * 25
    p(f"Vu(d) = {Vu:.1f} kN, Vc = {Vc:.1f} kN, Vs,req = {Vs:.1f} kN -> stirrups 2-leg 10 mm @ {s:.0f} mm")
    # deflection
    Ec = 4700 * math.sqrt(fc)
    Ig = b * h ** 3 / 12
    Mcr = 0.62 * math.sqrt(fc) * Ig / (h / 2)
    nm = 200000 / Ec
    kd = (math.sqrt((nm * As) ** 2 + 2 * b * nm * As * d) - nm * As) / b
    Icr = b * kd ** 3 / 3 + nm * As * (d - kd) ** 2

    def Ie(Ma):
        if Ma <= 2 / 3 * Mcr:
            return Ig
        return min(Ig, Icr / (1 - (2 / 3 * Mcr / Ma) ** 2 * (1 - Icr / Ig)))

    Lmm = L * 1000
    MaD, MaT = D * Lmm ** 2 / 8, (D + wL) * Lmm ** 2 / 8
    dD = 5 * D * Lmm ** 4 / (384 * Ec * Ie(MaD))
    dT = 5 * (D + wL) * Lmm ** 4 / (384 * Ec * Ie(MaT))
    dL = dT - dD
    dLT = 2.0 * dD + dL
    p(f"Ec = {Ec:.0f} MPa, Ig = {Ig:.3e}, Icr = {Icr:.3e} mm4, Mcr = {Mcr/1e6:.1f} kN.m")
    p(f"Delta_D = {dD:.2f} mm, Delta_L = {dL:.2f} mm (limit L/360 = {Lmm/360:.1f}), "
      f"long-term 2.0 Delta_D + Delta_L = {dLT:.2f} mm (limit L/240 = {Lmm/240:.1f})")
    return dict(phiMn=phi * Mn, Mu=Mu, eps_t=eps_t, phi=phi, s=s,
                ratio_live=dL / (Lmm / 360), ratio_lt=dLT / (Lmm / 240), As=As, As_min=As_min)


CASES = [  # b, h, L, wD, wL, fc, fy
    (300, 600, 6.0, 15.0, 10.0, 30.0, 420.0),
    (250, 500, 5.0, 10.0, 8.0, 25.0, 420.0),
    (350, 750, 8.0, 20.0, 15.0, 35.0, 500.0),
    (300, 700, 7.0, 25.0, 12.0, 40.0, 520.0),
    (400, 900, 10.0, 28.0, 18.0, 30.0, 420.0),
    (200, 400, 4.0, 8.0, 6.0, 20.0, 400.0),
    (350, 800, 9.0, 18.0, 20.0, 45.0, 550.0),
    (250, 600, 6.5, 12.0, 15.0, 28.0, 600.0),
]


def main():
    rows = []
    for k, (b, h, L, wD, wL, fc, fy) in enumerate(CASES, 1):
        des, status = eng.design_section(b, h, L, wD, wL, fc, fy)
        if des is None:
            print(f"Case {k}: engine found no compliant reinforcement ({status})")
            continue
        if k == 1:
            print("=" * 70 + "\nWORKED EXAMPLE (Case 1)\n" + "=" * 70)
        hc = hand_check(b, h, des["db"], int(des["n"]), L, wD, wL, fc, fy, verbose=(k == 1))
        row = dict(case=k, b=b, h=h, L=L, wD=wD, wL=wL, fc=fc, fy=fy,
                   bars=f"{int(des['n'])}D{int(des['db'])}", As=round(des["As"]))
        for key in ["Mu", "phiMn", "eps_t", "s", "ratio_live", "ratio_lt"]:
            row[f"{key}_engine"] = des[key]
            row[f"{key}_hand"] = hc[key]
        row["max_rel_diff_%"] = max(abs(des[q] - hc[q]) / max(abs(hc[q]), 1e-9) * 100
                                    for q in ["Mu", "phiMn", "eps_t", "s", "ratio_live", "ratio_lt"])
        rows.append(row)
    df = pd.DataFrame(rows)
    df.to_csv(os.path.join(OUT, "validation.csv"), index=False)
    pd.set_option("display.width", 200)
    print(df[["case", "b", "h", "L", "bars", "Mu_engine", "phiMn_engine", "phiMn_hand",
              "s_engine", "s_hand", "ratio_lt_engine", "ratio_lt_hand", "max_rel_diff_%"]].round(3).to_string(index=False))


if __name__ == "__main__":
    main()
