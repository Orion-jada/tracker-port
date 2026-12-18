"""Compare installed derivatives and the port at common timestamps in SI units."""
import json
import subprocess
import numpy as np
from labs import OUT
from run import CLI, JAVA, call
from synthetic import N

SMOOTH = ('toss','spring','orbit')
IMPACTS = ('elastic','sticky')

def port(pix):
    p = dict(version=1,media=dict(width=640,height=360,timestamps=[dict(ticks=i,scale=60) for i in range(N)]),
        clip=dict(start=0,end=N-1,stride=1,t0_s=0,capture_fps=None),
        calibration=dict(origin_px=dict(x=0,y=360),angle_rad=0,pixels_per_meter=100),
        marks=[dict(frame=i,pixel=dict(x=x,y=y)) for i,(x,y) in enumerate(pix) if np.isfinite(x+y)])
    path = OUT/'physics-project.json'
    path.write_text(json.dumps(p))
    rows = call(CLI,'measurements',path,'{}','1')['tracks'][0]['samples']
    def get(field):
        return np.array([[r[field]['x'],r[field]['y']] if r[field] else [np.nan]*2 for r in rows])
    return np.hstack([get(f) for f in ['raw_velocity','raw_acceleration','velocity','acceleration']])

def java(batch):
    source,target = OUT/'observations.csv',OUT/'java-derivatives.csv'
    with source.open('w') as f:
        for i,pix in enumerate(batch):
            xy = (pix-[0,360])*[.01,-.01]
            print(i,60,*[str(x) if np.isfinite(x) else 'NaN' for x in xy.ravel()],sep=',',file=f)
    subprocess.run([*JAVA[:-1],JAVA[-1].replace('TrackerBench','Derivatives'),source,target],
                   timeout=60,check=True)
    return np.loadtxt(target,delimiter=',')[:,2:].reshape(len(batch),N,8)

def rms(x):
    return float(np.sqrt(np.mean(np.sum(x*x,axis=-1))))

def report(end_to_end=True):
    rng = np.random.default_rng(94832)
    batch,groups = [],{}
    for case in SMOOTH+IMPACTS:
        data = json.loads((OUT/(case+'.truth.json')).read_text())
        trajectory = np.array(data['trajectory'])
        for j in range(trajectory.shape[1]):
            label = f'{case}-{j+1}'
            # 20 independent draws for each path. No prescribed error or break points.
            draws = [trajectory[:,j,:2]+rng.normal(0,.35,(N,2)) for _ in range(20)]
            if end_to_end:
                for method in ['java','rust']:
                    marks = json.loads((OUT/f'{case}_{j+1}_{method}_1.result.json').read_text())['marks']
                    draws.append(np.array([marks.get(str(i),[np.nan]*2) for i in range(N)]))
            start = len(batch)
            batch.extend(draws)
            groups[label] = (case,trajectory[:,j,2:]*[.01,-.01,.01,-.01],start)
    legacy = java(batch)
    rust = np.array([port(p) for p in batch])
    answer = []
    for label,(case,truth,start) in groups.items():
        for mode in (['noise','video'] if end_to_end else ['noise']):
            if mode=='noise':
                a,b=legacy[start:start+20],rust[start:start+20]
            else:
                a,b=legacy[start+20:start+21],rust[start+21:start+22]
            methods={'Tracker':a[:,:,:4], 'Bounce':a[:,:,4:],'RustRaw':b[:,:,:4], 'RustFit':b[:,:,4:]}
            common = np.logical_and.reduce([np.isfinite(m).all(axis=2) for m in methods.values()])
            distance = abs(np.arange(N)-45)
            regions={'smooth':np.ones(N,bool)} if case in SMOOTH else {
                'coast':distance>5, 'near':(distance>0)&(distance<=5)}
            for region,selected in regions.items():
                mask = common & selected
                if not mask.any():
                    continue
                for engine,m in methods.items():
                    residual = (m-truth)[mask]
                    answer.append(dict(case=label,mode=mode,region=region,method=engine,count=int(mask.sum()),
                        v_rmse=rms(residual[:,:2]),a_rmse=rms(residual[:,2:]),
                        mean_ay=float(m[mask][:,3].mean())))
    return answer

if __name__=='__main__':
    import sys
    results = report('--noise-only' not in sys.argv)
    (OUT/'physics.json').write_text(json.dumps(results,indent=2))
    for row in results[:8]:
        print(row)
