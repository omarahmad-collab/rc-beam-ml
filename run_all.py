"""
Reproduce every dataset, table, figure and web model in one command:

    python run_all.py            # full study (~30-40 min on a laptop)
    python run_all.py --quick    # fast smoke run (~5 min, fewer tuning iterations)
"""
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
env = dict(os.environ)
if "--quick" in sys.argv:
    env["QUICK"] = "1"

for script in ["validate_engine.py", "generate_dataset.py", "make_framework_figure.py", "ml_study.py", "export_web_model.py", "hybrid_eval.py"]:
    print(f"\n=== {script} ===", flush=True)
    subprocess.run([sys.executable, os.path.join(HERE, "src", script)], check=True, env=env)

print("\nDone. See results/figures, results/tables and web/model.")
