"""Check that web/engine.js and src/rc_engine.py give identical designs (needs node)."""
import json, os, subprocess, sys
import numpy as np
ROOT = os.path.join(os.path.dirname(__file__), "..")
sys.path.insert(0, os.path.join(ROOT, "src"))
import rc_engine as eng
rng = np.random.default_rng(1)
X = np.column_stack([rng.uniform(3, 10, 300), rng.uniform(5, 30, 300), rng.uniform(5, 20, 300),
                     rng.uniform(20, 50, 300), rng.uniform(400, 600, 300)]).round(2)
js = """
require('%s');
const X = %s; const out = X.map(x => { const r = RCEngine.optimalDesign(...x);
  return r.design ? [r.design.b, r.design.h, r.design.db, r.design.n, r.design.cost] : null; });
console.log(JSON.stringify(out));
""" % (os.path.abspath(os.path.join(ROOT, "web", "engine.js")), json.dumps(X.tolist()))
res = json.loads(subprocess.run(["node", "-e", js], capture_output=True, text=True, check=True).stdout)
bad = 0
for x, r in zip(X, res):
    d, _ = eng.optimal_design(*x)
    py = [d["b"], d["h"], d["db"], d["n"], d["cost"]]
    if r is None or any(abs(a - b) > 1e-6 * max(1, abs(b)) for a, b in zip(r, py)):
        bad += 1
print(f"{len(X)} random cases, mismatches between JS and Python engines: {bad}")
