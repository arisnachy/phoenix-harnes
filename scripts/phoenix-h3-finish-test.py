import pathlib, numpy as np
body=pathlib.Path('packages/host/plugin-inventory/src/local-h3-assembly.ts').read_text(encoding='utf8').split(chr(96))[1]
ns={'np':np};exec(body[body.index('def planes('):body.index('def apply_tables(')],ns)
rng=np.random.default_rng(40)
frame=np.concatenate((rng.integers(36,144,5184,dtype=np.uint8),rng.integers(115,142,2592,dtype=np.uint8)))
def lift(data,n):
 d=data.copy();d[:5184]=(d[:5184].astype('int16')+n).astype('uint8');return d
# Static shot whose first two frames briefly dip in exposure.
base=lift(frame,-3)
inputs=[lift(base,-3),lift(base,-2),base,base,base,base,base]
table, transient=ns['opening_grade'](frame,inputs,True)
assert table is not None and 0 in transient and 1 in transient and 2 not in transient
assert 2 <= transient[0][0][80]-table[0][80] <= 4
other=frame.copy();rng.shuffle(other)
assert ns['opening_grade'](frame,[other]*7,True)==(None,{})
assert ns['opening_grade'](frame,[base]*7,True)[1]=={}
# Don't turn a longer exposure ramp into a 3-frame pulse.
assert ns['opening_grade'](frame,[lift(base,i) for i in (-6,-5,-4,-3,-2,-1,0)],True)[1]=={}
print('Automatic opening calibration: pulse, unrelated hard cut, steady scene and intentional gradient passed')