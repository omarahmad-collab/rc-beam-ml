"""make_framework_figure.py - Figure 1 of the paper (study framework)."""
import os

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
from matplotlib.patches import FancyBboxPatch  # noqa: E402

ROOT = os.path.join(os.path.dirname(__file__), "..")
INK, INK2 = "#191919", "#666666"
BLUE, ORANGE, AQUA = "#257de0", "#f47230", "#00b894"


def box(ax, x, y, w, h, title, body, color):
    ax.add_patch(FancyBboxPatch((x, y), w, h, boxstyle="round,pad=0.01,rounding_size=0.02",
                                fc="white", ec=color, lw=1.6))
    ax.add_patch(FancyBboxPatch((x, y + h - 0.075), w, 0.075, boxstyle="round,pad=0.01,rounding_size=0.02",
                                fc=color, ec=color, lw=1.6))
    ax.text(x + w / 2, y + h - 0.037, title, ha="center", va="center", color="white", fontsize=7.8, weight="bold")
    ax.text(x + w / 2, y + (h - 0.075) / 2, body, ha="center", va="center", color=INK, fontsize=6.5, linespacing=1.35)


def arrow(ax, x0, y0, x1, y1):
    ax.annotate("", xy=(x1, y1), xytext=(x0, y0),
                arrowprops=dict(arrowstyle="-|>", color=INK2, lw=1.3, shrinkA=0, shrinkB=0))


def main():
    fig, ax = plt.subplots(figsize=(10, 4.6))
    ax.set_xlim(0, 1.6)
    ax.set_ylim(0, 1)
    ax.axis("off")
    w, h = 0.27, 0.34
    ax.text(0.01, 0.965, "Offline: data generation and model development", fontsize=9, weight="bold", color=INK)
    ax.text(0.01, 0.455, "Online: preliminary design in the web tool", fontsize=9, weight="bold", color=INK)
    top = [("1. Input sampling", "Latin hypercube\n10,000 points\nL 3–10 m, wD 5–30 kN/m\nwL 5–20 kN/m, f'c 20–50 MPa\nfy 400–600 MPa", BLUE),
           ("2. ACI 318-19 engine", "6,282 candidates per input\n(b, h, bar size, number,\nlayers); checks: flexure,\nductility, shear, immediate\nand long-term deflection", BLUE),
           ("3. Cost-optimal dataset", "minimum total cost:\nconcrete, steel, formwork,\nbar fixing\n10,000 compliant designs", BLUE),
           ("4. Machine learning", "7 algorithms × 4 targets\n(h, b, As, cost)\n5-fold CV tuning\nhold-out test, SHAP,\nextrapolation test", BLUE),
           ("5. Deployed model", "neural network\n(h, b, As) exported\nto JavaScript; runs\nin the browser", BLUE)]
    xs = [0.01 + i * 0.32 for i in range(5)]
    for x, (t, b_, c) in zip(xs, top):
        box(ax, x, 0.55, w, h, t, b_, c)
    for i in range(4):
        arrow(ax, xs[i] + w, 0.55 + h / 2 - 0.035, xs[i + 1], 0.55 + h / 2 - 0.035)
    bottom = [("User input", "span, loads, f'c, fy\n(+ cover, stirrups,\ndeflection category)", ORANGE),
              ("ML proposal", "network predicts\nb and h (snapped to\n50 mm grid, h ≤ 3b)", ORANGE),
              ("ACI 318-19 check", "same engine designs the\ncheapest compliant bars;\nif none exist, h (then b)\ngrows in 50 mm steps", AQUA),
              ("Compliant design", "bars, stirrups, deflections,\nquantities and cost;\noptional exact optimum;\nCSV export", AQUA)]
    xb = [0.01 + i * 0.4 for i in range(4)]
    for x, (t, b_, c) in zip(xb, bottom):
        box(ax, x, 0.04, 0.3, 0.34, t, b_, c)
    for i in range(3):
        arrow(ax, xb[i] + 0.3, 0.175, xb[i + 1], 0.175)
    xm, xt = xs[4] + w / 2, xb[1] + 0.15
    ax.plot([xm, xm, xt], [0.55, 0.47, 0.47], color=INK2, lw=1.3)
    arrow(ax, xt, 0.47, xt, 0.38)
    ax.text(xm - 0.01, 0.485, "trained model", fontsize=7, color=INK2, ha="right")
    fig.savefig(os.path.join(ROOT, "results", "figures", "fig01_framework.png"), dpi=300, bbox_inches="tight")


if __name__ == "__main__":
    main()
