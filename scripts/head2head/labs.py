"""Make frame-aligned comparison copies without touching the original videos."""
from pathlib import Path
import hashlib
import json
import subprocess
import cv2 as cv
import numpy as np

BASE = Path(__file__).resolve().parents[2]
OUT = BASE / 'target/head2head'
LAB = Path.home() / 'Downloads/physics-lab'

def checksum(p):
    with p.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()

def centers(f):
    # Identify the two stickers independently of either tracker's output.
    # Left cart has a short, wide sticker with a hole. Right is a tall rhombus.
    band = cv.cvtColor(f[1100:1400], cv.COLOR_BGR2HSV)
    mask = cv.inRange(band, (62, 23, 92), (92, 150, 234))
    mask = cv.morphologyEx(mask, cv.MORPH_CLOSE, np.ones((3,3),np.uint8))
    _, labels, boxes, points = cv.connectedComponentsWithStats(mask)
    groups = [[], []]
    for label, (x,y,w,h,area) in enumerate(boxes[1:],1):
        if x == 0 or x+w >= f.shape[1] or not (320 <= area <= 1580 and 42 <= y <= 210):
            continue
        if 37 <= w <= 65 and 22 <= h <= 34 and w/h > 1.4:
            cart = 0
        elif 31 <= w <= 51 and 35 <= h <= 48 and w/h < 1.35:
            cart = 1
        else:
            continue
        # Use center of outer contour to avoid bias from the dark hole.
        region = np.uint8(labels[y:y+h, x:x+w] == label)
        contour = max(cv.findContours(region, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE)[0],
                      key=cv.contourArea)
        m = cv.moments(contour)
        if m['m00'] > 0:
            groups[cart].append([x + m['m10']/m['m00'], 1100+y + m['m01']/m['m00']])
    return [g[0] if len(g)==1 else None for g in groups]

def main(reuse=False):
    OUT.mkdir(exist_ok=True, parents=True)
    for i in range(1,5):
        name = f'scen-{i}'
        video = LAB / (name+'.MOV')
        saved = next(LAB.glob(name+'-tracked*.json'))
        e = json.loads(saved.read_bytes())['experiment']
        seeds = [t['marks'][0]['pixel'] for t in e['tracks']]
        dest = OUT / (name+'.mp4')
        if not (reuse and dest.exists()):
            subprocess.run(['ffmpeg','-loglevel','error','-y','-i',video,'-an','-map_metadata','-1',
            '-vf','setpts=N/(30*TB)','-r','30','-fps_mode','cfr','-c:v','libx264',
            '-pix_fmt','yuv420p','-preset','veryfast','-crf','13','-bf','0','-g','30','-threads','6',dest],check=True)
        cap = cv.VideoCapture(str(dest), cv.CAP_FFMPEG)
        refs = []
        while True:
            ok, im = cap.read()
            if not ok:
                break
            refs.append(centers(im))
        cap.release()
        assert len(refs) == e['clip']['end']+1 and all(refs[0])
        print(name,len(refs),refs[0],flush=True)
        (OUT / (name+'.truth.json')).write_text(json.dumps(dict(
            n=len(refs), seeds=[[p['x'],p['y']] for p in seeds], reference=refs,
            source_sha=checksum(video), copy_sha=checksum(dest))))
if __name__ == '__main__':
    main()
