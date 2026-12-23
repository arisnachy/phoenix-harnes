import sys,runpy,pathlib,os
# Only trusted, verified host paths are forwarded by the worker.
if len(sys.argv)<3:raise ValueError('verified Comfy and dependency root required')
core=pathlib.Path(sys.argv[1]).resolve(strict=True)
deps=pathlib.Path(sys.argv[2]).resolve(strict=True)
if not core.is_dir() or not deps.is_dir():raise ValueError('invalid runtime paths')
sys.path.insert(0,str(deps))
sys.path.insert(0,str(core))
sys.argv=[str(core/'main.py'),*sys.argv[3:]]
os.chdir(core)
runpy.run_path(str(core/'main.py'),run_name='__main__')
