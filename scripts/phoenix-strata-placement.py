"""Read-only adapter to the installed Strata v0.2.23 placement planner."""
import argparse
import json
import math
from pathlib import Path
import sys

BUILDS = ("SQ-20", "SQ-15", "SQ-10", "GSQ-RCO-IQ3_S", "UD-Q4_K_XL")

def plan(fit, vram, ram, free_ram, context, model, preference, allow_disk, sm=None):
    if not all(math.isfinite(x) and x >= 0 for x in (vram, ram, free_ram)):
        raise ValueError("Invalid memory measurements")
    if free_ram > ram or ram <= 0 or not 1024 <= context <= 262144:
        raise ValueError("Invalid RAM or context")
    if model != "Auto" and model not in BUILDS:
        raise ValueError("Unknown offered build")
    if vram < 3.5 or free_ram < 4:
        return dict(eligible=False, reason="insufficient-free-memory", context=context)
    kw = dict(ctx=context, vision=True, parallel=1, backend="cuda",
              desktop=True, ram_free_gib=free_ram, sm=sm)
    rec = fit.recommend(vram, ram, preference=preference, **kw)["build"]
    candidates = [model] if model != "Auto" else [rec] + [
        b for b in BUILDS[:3] if b != rec]
    rows = []
    for build in candidates:
        p = fit.place(build, vram, ram, **kw)
        rows.append(dict(model=build, mode=fit.mode(p), expertVramGB=p["vram_gb"],
                         expertRamGB=p["ram_gb"], expertSsdGB=p["ssd_gb"],
                         hostKvGB=p.get("host_kv_gb", 0), kvDtype=p.get("kv_dtype"),
                         kvFits=p.get("kv_fits", True)))
    eligible = [x for x in rows if x["kvFits"] and x["expertSsdGB"] <= 0.05]
    if allow_disk and not eligible:
        eligible = sorted((x for x in rows if x["kvFits"]), key=lambda x: x["expertSsdGB"])
    if model == "Auto" and preference == "speed":
        eligible.sort(key=lambda x: x["mode"] != "full_vram")
    return dict(eligible=bool(eligible), context=context, preference=preference,
                diskTierAllowed=allow_disk, recommended=rec,
                selected=eligible[0] if eligible else None, candidates=rows,
                reason=None if eligible else "no-safe-placement-at-requested-context",
                source="strata-v0.2.23-inkling-fit-estimate")

def self_test():
    class FakeFit:
        def recommend(self, *args, **kwargs):
            return {"build": "SQ-15"}
        def place(self, build, *args, **kwargs):
            return dict(vram_gb=7, ram_gb=5 if build=="SQ-15" else 0,
                        ssd_gb=2 if build=="SQ-20" else 0,
                        full_vram=build=="SQ-10", kv_fits=True)
        def mode(self, p):
            return "full_vram" if p["full_vram"] else "ram_vram_zero_ssd"
    f=FakeFit()
    assert plan(f,11,32,20,32768,"Auto","quality",False)["selected"]["model"]=="SQ-15"
    assert plan(f,11,32,20,32768,"Auto","speed",False)["selected"]["model"]=="SQ-10"
    assert not plan(f,11,32,20,32768,"SQ-20","quality",False)["eligible"]
    assert plan(f,11,32,20,32768,"SQ-20","quality",True)["selected"]["expertSsdGB"]==2
    assert not plan(f,1.5,32,20,32768,"Auto","quality",False)["eligible"]
    assert not plan(f,11,32,2,32768,"Auto","quality",False)["eligible"]
    print("PHOENIX hybrid placement policy self-test passed")

def main():
    p=argparse.ArgumentParser()
    p.add_argument("--self-test", action="store_true")
    p.add_argument("--terminal-root", type=Path)
    p.add_argument("--vram-mib", type=float)
    p.add_argument("--ram-mib", type=float)
    p.add_argument("--free-ram-mib", type=float)
    p.add_argument("--context", type=int, default=8192)
    p.add_argument("--model", default="Auto")
    p.add_argument("--preference", choices=("quality","speed"), default="quality")
    p.add_argument("--allow-disk", action="store_true")
    p.add_argument("--sm", type=int)
    a=p.parse_args()
    if a.self_test:
        self_test()
        return
    if a.terminal_root is None or not (a.terminal_root/"strata_control"/"inkling_fit.py").is_file():
        p.error("Pinned Strata planner is missing")
    if any(x is None for x in (a.vram_mib,a.ram_mib,a.free_ram_mib)):
        p.error("Measured RAM and VRAM are required")
    sys.path.insert(0,str(a.terminal_root.resolve()))
    from strata_control import inkling_fit
    print(json.dumps(plan(inkling_fit,a.vram_mib/1024,a.ram_mib/1024,
                          a.free_ram_mib/1024,a.context,a.model,a.preference,a.allow_disk,a.sm),
                     allow_nan=False))

if __name__=="__main__":
    main()
