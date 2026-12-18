"""Deterministic video and analytic trajectories. Units are px, px/s and px/s², y down."""
import json
import subprocess
import cv2 as cv
import numpy as np
from labs import OUT

N = 91
W, H = 640, 360
CASES = ('toss','elastic','sticky','spring','orbit','shake','short','long','blur','dim','vfr')

def motion(name,t):
    s = t-.75
    if name in ('elastic','sticky'):
        # Equal masses with contact at distance 12 px. Velocity at impact is undefined.
        result = []
        for j,(x,u) in enumerate([(314,240),(326,-120)]):
            v = 60 if name=='sticky' else (360*(j==1)-120)
            result.append([x+s*(u if s<0 else v),180,u if s<0 else v,0,0,0])
        return result
    if name in ('spring','orbit'):
        w = 2*np.pi/1.5
        x = 116*np.cos(w*t)
        y = 116*np.sin(w*t) if name=='orbit' else 0
        return [[320+x,180+y,-116*w*np.sin(w*t),w*x if name=='orbit' else 0,-w*w*x,-w*w*y]]
    if name=='toss':
        return [[80+300*t,310+490.5*t*(t-1.5),300,981*s,0,981]]
    return [[80+300*t,180,300,0,0,0]]

def draw(im,x,y,c):
    # Analytic edge coverage approximation at integer pixel centers.
    x0,y0 = round(x)-8,round(y)-8
    region = im[y0:y0+17,x0:x0+17]
    d = np.hypot(np.arange(17)+x0-x,np.arange(17)[:,None]+y0-y)
    region += np.clip(6.5-d,0,1)*(c-region)

def make(name):
    rng = np.random.default_rng(271828)
    pts = np.arange(N)*2
    if name=='vfr':
        pts[1::2] -= 1
    texture = cv.GaussianBlur(rng.normal(68,36,(H,W)).astype(np.float32),(5,5),1.0)
    extra = []
    if name=='vfr':
        extra = ['-vf',r'settb=1/120,setpts=2*N-mod(N\,2)','-enc_time_base','1/120',
                 '-fps_mode','passthrough','-video_track_timescale','12000']
    dest = OUT/(name+'.mp4')
    proc = subprocess.Popen(['ffmpeg','-y','-loglevel','error','-f','rawvideo',
        '-pix_fmt','gray','-s',f'{W}x{H}','-r','60','-i','-',*extra,'-c:v','libx264',
        '-crf','12','-pix_fmt','yuv420p','-bf','0','-g','30','-threads','3',dest],stdin=subprocess.PIPE)
    trajectory,reference,hidden = [],[],[]
    for i,tick in enumerate(pts):
        objects = motion(name,tick/120.)
        trajectory.append(objects)
        dx,dy = (0,0)
        im = np.full((H,W),68,dtype=np.float32)
        if name=='shake':
            # Static, textured reference plane with modest integer camera translation.
            dx = round(6*np.sin(i*.39)+2*np.sin(i*1.12))
            dy = round(4*np.sin(i*.63))
            im = np.roll(texture,(dy,dx),axis=(0,1))
        if name=='dim':
            im += rng.normal(0,3,im.shape)
        ref = []
        for j,(x,y,*_) in enumerate(objects):
            x,y = x+dx,y+dy
            if 41<=i<41+{'short':4,'long':12}.get(name,0):
                hidden.append(i)
                ref.append(None)
            else:
                draw(im,x,y,92 if name=='dim' else (239 if j==0 else 172))
                ref.append([x,y])
        reference.append(ref)
        if name=='blur' and 26<=i<65:
            im = cv.blur(im,(13,1))
        proc.stdin.write(np.uint8(np.clip(np.rint(im),0,255)).tobytes())
    proc.stdin.close()
    assert proc.wait()==0
    times = subprocess.check_output(['ffprobe','-loglevel','error','-select_streams','v:0',
        '-show_entries','frame=pts_time','-of','json',dest])
    observed = [float(f['pts_time']) for f in json.loads(times)['frames']]
    assert np.allclose(observed,pts/120.,rtol=0,atol=1e-6)
    (OUT/(name+'.truth.json')).write_text(json.dumps(dict(n=N, ticks=pts.tolist(),seeds=reference[0],
        reference=reference, trajectory=trajectory, hidden=hidden)))

def reference():
    # Extra stationary reference point in exactly the same textured video.
    s = json.loads((OUT/'shake.truth.json').read_text())
    for row,trajectory in zip(s['reference'],s['trajectory']):
        dx,dy = np.array(row[0])-trajectory[0][:2]
        row[0] = [150+dx,80+dy]
        trajectory[0] = [150,80,0,0,0,0]
    s['seeds'] = s['reference'][0]
    (OUT/'shakeRef.truth.json').write_text(json.dumps(s))

if __name__=='__main__':
    OUT.mkdir(parents=True,exist_ok=True)
    for name in CASES:
        make(name)
    reference()
