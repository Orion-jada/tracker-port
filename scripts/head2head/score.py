"""Summarize raw local results. Export numbers only, without the lab films or paths."""
import csv
import json
import numpy as np
from labs import BASE, OUT, LAB
from run import CLI, call
from synthetic import CASES
from streak import CASES as STREAKS

DEST = BASE/'research/collision'
LABS = [f'scen-{i}' for i in range(1,5)]
NAMES = {'rust':'Rust','java':'Tracker','rustStrict':'Rust (gap 0)','rustLong':'Rust (gap 15)',
         'javaSkip':'Tracker (skip)','javaWide':'Tracker (wide)'}

def save(name,rows):
    with (DEST/name).open('w') as f:
        w = csv.DictWriter(f,fieldnames=list(rows[0]))
        w.writeheader()
        for row in rows:
            w.writerow({k:round(v,7) if isinstance(v,float) else v for k,v in row.items()})

def read(name):
    return json.loads((OUT/name).read_text())

def points(result,n):
    return np.array([result['marks'].get(str(i),[np.nan,np.nan]) for i in range(n)])

def norm(a):
    return np.linalg.norm(a,axis=1)

def metrics(error):
    e = error[np.isfinite(error)]
    if not e.size:
        return dict(samples=0,median_px=None,p95_px=None,rmse_px=None,max_px=None)
    return dict(samples=len(e),median_px=float(np.median(e)),p95_px=float(np.percentile(e,95)),
                rmse_px=float(np.sqrt(np.mean(e*e))),max_px=float(max(e)))

def positions():
    trials,paired,camera = [],[],[]
    pooled = {'java':[], 'rust':[]}
    extra = {('scen-1',0):{'javaWide'}, ('scen-1',1):{'javaWide'},
             ('elastic',1):{'javaSkip'}, ('sticky',1):{'javaSkip'}, ('blur',0):{'javaSkip'},
             ('short',0):{'javaSkip','rustStrict'}, ('long',0):{'javaSkip','rustLong'}}
    extra.update({(name,0):{'javaSkip'} for name in STREAKS})
    streaks = []
    for name in LABS+list(CASES)+list(STREAKS):
        data = read(name+'.truth.json')
        n = data['n']
        for j in range(len(data['seeds'])):
            label = f'{name}-{j+1}'
            a = np.array([x[j] or [np.nan]*2 for x in data['reference']])
            if name in LABS:
                # A background patch at x~440 can resemble the right sticker
                # after it leaves. The carts never pass through one another.
                if j==1:
                    a[a[:,0]<1000]=np.nan
                a += np.array(data['seeds'][j])-a[0]
            eligible = np.isfinite(a[:,0])
            eligible[0] = False
            errors = {}
            for method,display in NAMES.items():
                p = f'{name}_{j+1}_{method}_1.result.json'
                if method not in ('java','rust') and method not in extra.get((name,j),set()):
                    continue
                r = read(p)
                m = points(r,n)
                assert np.allclose(m[0],data['seeds'][j])
                e = norm(m-a)
                e[~eligible] = np.nan
                errors[method] = e
                if name in STREAKS or name=='blur':
                    during = slice(26,65) if name=='blur' else slice(9,39)
                    streaks.append(dict(case=name,method=display,
                        visible_blurred=int(eligible[during].sum()),
                        within_3px=int(np.sum(e[during]<=3)),
                        false_hidden=sum(str(i) in r['marks'] for i in data.get('hidden',[])),
                        **metrics(e[during])))
                trials.append(dict(case=label,method=display,marks_after_seed=len(r['marks'])-1,
                    last_frame=max(map(int,r['marks'])),reference_frames=int(eligible.sum()),
                    within_3px=int(np.sum(e<=3)),false_hidden=sum(str(i) in r['marks'] for i in data.get('hidden',[])),
                    **metrics(e),seconds=r['seconds'],rss_mib=r['rss_mib']))
                if name=='shake':
                    stable = np.array(data['trajectory'])[:,0,:2]
                    bg = points(read(f'shakeRef_1_{method}_1.result.json'),n)
                    relative = m - (bg-bg[0])
                    for mode,coords in [('raw',m),('reference',relative)]:
                        camera.append(dict(method=display,mode=mode,**metrics(norm((coords-stable)[1:]))))
                    if method=='rust':
                        corrected = []
                        for (x,y),pose in zip(m,r['poses']):
                            if pose is None:
                                corrected.append([np.nan]*2)
                                continue
                            p = pose
                            c,s = np.cos(p['angle_rad']),np.sin(p['angle_rad'])
                            corrected.append(np.dot([[c,s],[-s,c]],[x-p['dx'],y-p['dy']])/p['scale'])
                        camera.append(dict(method=display,mode='stabilize',
                                           **metrics(norm((corrected-stable)[1:]))))
            if name in LABS:
                common = np.isfinite(errors['java']) & np.isfinite(errors['rust'])
                for key in pooled:
                    pair = errors[key][common]
                    paired.append(dict(case=label,method=NAMES[key],**metrics(pair)))
                    pooled[key].extend(pair)
    for key,values in pooled.items():
        paired.append(dict(case='all',method=NAMES[key],**metrics(np.array(values))))
    save('shake.csv',camera)
    save('streaks.csv',streaks)
    save('trials.csv',trials)
    save('paired.csv',paired)

def cart_peaks():
    # Separately replay the saved projects with their own timing and scale.
    # This checks whether the filter moved the dominant horizontal impulse.
    rows = []
    for name in LABS:
        project = next(LAB.glob(name+'-tracked*.json'))
        result = call(CLI, 'measurements', project, '{}', '1,2')
        for track in result['tracks']:
            def peak(field):
                marked = (r for r in track['samples'] if r[field] is not None)
                return max(marked, key=lambda r: abs(r[field]['x']))
            raw = peak('raw_acceleration')
            fitted = peak('acceleration')
            rows.append(dict(case=name+'-'+str(track['track']), raw_frame=raw['frame'],
                filtered_frame=fitted['frame'], same_value=raw['raw_acceleration']==fitted['acceleration'],
                peak_flagged=raw['frame'] in track['impact_frames'],
                candidates=len(track['impact_frames'])))
    save('cart_peaks.csv',rows)

def summarize():
    DEST.mkdir(exist_ok=True,parents=True)
    positions()
    cart_peaks()
    physics = read('physics.json')
    if not any(r['mode']=='video' for r in physics):
        raise ValueError('Run physics.py with both noise and video before exporting.')
    save('physics.csv',physics)
    save('challenge.csv',read('challenge.json'))
    probe = read('probe.json')
    save('timing.csv',[dict(case=name,**read(name+'.timing.json'),ffprobe_frames=probe.get(name,91))
                       for name in LABS+['vfr']])
    repeats = []
    for rep in [2,3,4]:
        for method in ('java','rust'):
            p = f'toss_1_{method}_{rep}.result.json'
            r = read(p)
            assert len(r['marks'])==91
            repeats.append(dict(run=rep-1,method=NAMES[method],seconds=r['seconds']+r.get('start_s',0),
                rss_mib=max(r['rss_mib'],r.get('start_mib',0))))
    save('speed.csv',repeats)

if __name__=='__main__':
    summarize()
