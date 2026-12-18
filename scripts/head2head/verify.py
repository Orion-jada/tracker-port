"""Independent frame-count check, on native inputs before any timing corrections."""
import json
import subprocess
import tempfile
from labs import LAB, OUT, checksum
from run import CLI
import numpy as np

def verify():
    info = {}
    for i in range(1,5):
        name = f'scen-{i}'
        source = LAB / (name+'.MOV')
        frames = int(subprocess.check_output(['ffprobe','-loglevel','error','-select_streams','v:0',
            '-count_frames','-show_entries','stream=nb_read_frames','-of','csv=p=0',source]).strip().split(b',')[0])
        assert checksum(source) == json.loads((OUT/(name+'.truth.json')).read_text())['source_sha']
        info[name] = frames
        print(name,frames, flush=True)
    with tempfile.TemporaryDirectory(dir=OUT) as temp:
        path = temp+'/vfr.json'
        subprocess.run([CLI,'start',OUT/'vfr.mp4',path],check=True,stdout=subprocess.DEVNULL)
        av = json.loads(open(path).read())['experiment']['media']['timestamps']
        rust = np.array([t['ticks']/t['scale'] for t in av])
        java = np.loadtxt(OUT/'vfr.times')/1000
        expected = np.array(json.loads((OUT/'vfr.truth.json').read_text())['ticks'])/120
        for label,t in [('rust',rust),('java',java)]:
            info[label+'_vfr_max_error_s'] = float(max(abs(t-expected)))
    (OUT/'probe.json').write_text(json.dumps(info))
    print(info)

if __name__=='__main__':
    verify()
