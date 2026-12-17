"""Run the same reviewed feature interpreter as the workbench on local parts.
The worker receives only resolved JSON. No user-provided Python is loaded.
"""
import json
import os
import runpy
import sys

# mechanical.py exposes the kernel functions before its board-only main().
# Run it with this package's absolute path and an isolated Python sys.path.
kernel = runpy.run_path(os.path.join(os.path.dirname(__file__), "mechanical.py"))
results = []
for rec in kernel["inputs"]["parts"]:
    try:
        bodies = kernel["machine"](rec, {}, set())
        if len(bodies) != 1:
            raise ValueError("应仅有一个独立实体")
        body = bodies[0]
        solids = body.Solids() if kernel["cq_mode"] else body.Solids
        if not body.isValid() or len(solids) != 1:
            raise ValueError("实体断开或拓扑无效")
        box = kernel["bb6"](body)
        dims = [box[i + 3] - box[i] for i in range(3)]
        results.append(dict(id=rec["id"], volumeMm3=kernel["volume"](body), sizeMm=dims))
    except Exception as exc:
        raise ValueError(rec["id"] + " 重建失败 · " + str(exc)[:180]) from exc

with open(sys.argv[1] + ".json", "w", encoding="utf-8") as f:
    json.dump(dict(version=kernel["version"], parts=results), f, allow_nan=False)
