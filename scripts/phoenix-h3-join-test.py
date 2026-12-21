import pathlib, numpy as np
body=pathlib.Path('packages/host/plugin-inventory/src/local-h3-assembly.ts').read_text(encoding='utf-8').split(chr(96))[1]
ns={'np':np}
exec(body[body.index('def delta('):body.index('def anchor_prefix(')],ns)
choose=ns['choose_join_offset']
rng=np.random.default_rng(654)
world=rng.integers(60,149,(72,128,3)).astype(np.float32)
def frame(i):
 out=world.copy()
 x=43+i
 out[16:57,x:x+18]+=60
 return out
# The next take repeats 15 frames of matched movement before it reaches the cut.
before=[frame(i) for i in (10,11,12,13,14)]
incoming=[frame(i) for i in range(32)]
assert 14<=choose(before,incoming,24)<=16
# No speculative trim when the camera changes, the incoming pose is already right,
# or the required trim is forbidden by the available picture/audio budget.
unrelated=[np.roll(x,50,axis=1) for x in incoming]
assert choose(before,unrelated,24)==0
assert choose(before,incoming[15:],12)==0
assert choose(before,incoming,0)==0
assert choose([before[-1]]*4,[before[-1]]*20,12)==0
print('Automatic continuity trim: overlap, hard cut, already aligned, no margin, hold passed')
