"""Drive one isolated worker for each method, clip, seed and repetition."""
from pathlib import Path
import csv
import json
import re
import subprocess
import sys
import tempfile
from labs import BASE, OUT, LAB

CLI = BASE/'target/release/tracker-cli'
APP = Path('/Applications/Tracker.app/Contents')
JAVA = [APP/'runtime/Contents/Home/bin/java','-Xmx1350m',f'-Duser.home={OUT}/home',
        f'-Djava.util.prefs.userRoot={OUT}/home','-Dapple.awt.UIElement=true',
        '-cp', f'{OUT}:{APP}/app/tracker.jar:{APP}/app/*',
        'org.opensourcephysics.cabrillo.tracker.TrackerBench']

def call(*cmd):
    return json.loads(subprocess.check_output(list(map(str,cmd)),timeout=180))

def timed(prefix,cmd):
    with (OUT/(prefix+'.log')).open('w') as log:
        proc = subprocess.run(['/usr/bin/time','-l',*map(str,cmd)],stderr=log,stdout=subprocess.PIPE,
                              timeout=240,text=True)
    report = (OUT/(prefix+'.log')).read_text()
    if proc.returncode:
        raise RuntimeError(prefix+' '+report[:1100])
    return dict(seconds=float(re.search(r'([\d.]+) real\s',report)[1]),
                rss_mib=int(re.search(r'(\d+)\s+maximum resident set size',report)[1])/2**20), proc.stdout

def run(name, index, method, rep):
    truth = json.loads((OUT/(name+'.truth.json')).read_text())
    n = truth['n']
    video = OUT/('shake.mp4' if name=='shakeRef' else name+'.mp4')
    x,y = truth['seeds'][index]
    prefix = f'{name}_{index+1}_{method}_{rep}'
    print('START', prefix, flush=True)
    if method.startswith('java'):
        dest = OUT/(prefix+'.csv')
        extra = {'java':[], 'javaWide':[21], 'javaSkip':[9,'continue']}[method]
        r,_ = timed(prefix,[*JAVA,video,dest,n,x,y,*extra])
        with dest.open() as f:
            rows = list(csv.DictReader(f))
        marks = {int(t['frame']):[float(t['x']),float(t['y'])] for t in rows if t['accepted']=='true'}
        r['attempts'] = len(rows)-1
    else:
        with tempfile.TemporaryDirectory(dir=OUT) as d:
            seed,opt,dest = [Path(d)/s for s in ['seed.json','options.json','marked.json']]
            opening,_ = timed(prefix+'_open',[CLI,'start',video,seed])
            project = json.loads(seed.read_bytes())
            e = project['experiment']
            assert e['clip']['end']+1 == n
            t = e['tracks'][0]
            t['marks'] = [dict(frame=0,pixel=dict(x=x,y=y))]
            seed.write_text(json.dumps(project))
            opt.write_text(json.dumps(dict(track=t['id'],start=0,end=n-1,radius=7,search=48,minimum=0.6,
                                           max_gap={'rustStrict':0, 'rust':5, 'rustLong':15}[method])))
            r,result = timed(prefix,[CLI,'track',seed,video,opt,dest])
            r.update(start_s=opening['seconds'],start_mib=opening['rss_mib'])
            r['result'] = json.loads(result)
            if name=='shake':
                fixed = Path(d)/'corrected.json'
                r['registration'] = call(CLI,'stabilize',dest,video,'{}',fixed)
                r['poses'] = json.loads(fixed.read_bytes())['experiment']['camera_motion']['poses']
            track = json.loads(dest.read_bytes())['experiment']['tracks'][0]
            marks = {m['frame']:[m['pixel']['x'],m['pixel']['y']] for m in track['marks']}
    print('DONE',prefix,len(marks),r['seconds'],round(r['rss_mib']),flush=True)
    r.update(name=name, index=index, method=method, rep=rep, marks=marks)
    (OUT/(prefix+'.result.json')).write_text(json.dumps(r))

def timing(name,path):
    times = OUT/(name+'.times')
    timed(name+'_pts',[*JAVA,path,times,'times'])
    ts = [float(t)/1000 for t in times.read_text().splitlines()]
    r = call(CLI,'timing',path)
    r.update(java_frames=len(ts), java_span_s=ts[-1]-ts[0])
    print(name,r,flush=True)
    (OUT/(name+'.timing.json')).write_text(json.dumps(r))

if __name__=='__main__':
    (OUT/'home').mkdir(exist_ok=True,parents=True)
    for spec in sys.argv[1:]:
        name, methods, *rest = spec.split(':')
        if methods=='timing':
            timing(name,LAB/(name+'.MOV') if name.startswith('scen') else OUT/(name+'.mp4'))
            continue
        data = json.loads((OUT/(name+'.truth.json')).read_text())
        targets = [int(rest[0])-1] if rest and rest[0] else range(len(data['seeds']))
        for index in targets:
            for method in methods.split(','):
                run(name,index,method,int(rest[1]) if len(rest)>1 else 1)
