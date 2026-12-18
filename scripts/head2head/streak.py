"""Render sub-frame exposure of moving disks over a stationary textured plane."""
import json
import subprocess
import numpy as np
import cv2 as cv
from labs import OUT

CASES = ('diagonal', 'vertical', 'distractor')


def generate(name):
    # 60 fps, exposure equal to a frame interval, 21 midpoint samples.
    velocity = np.array([0., 12.]) if name == 'vertical' else np.array([9., 7.])
    origin = np.array([120., 66.])
    centers = origin + np.arange(48)[:, None]*velocity
    background = cv.GaussianBlur(np.random.default_rng(872).normal(68, 12, (720, 720)),
                                 (5, 5), 1.2)
    movie = subprocess.Popen(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'rawvideo',
        '-pix_fmt', 'gray', '-s', '720x720', '-r', '60', '-i', '-', '-c:v', 'libx264',
        '-crf', '14', '-pix_fmt', 'yuv420p', '-bf', '0', '-g', '30', '-threads', '3',
        OUT/(name+'.mp4')], stdin=subprocess.PIPE)
    ref, hidden = [], []
    for i, p in enumerate(centers):
        frame = background.copy()
        absent = name == 'distractor' and 19 <= i <= 22
        if absent:
            hidden.append(i)
        # For four missing frames the only moving target is an identical
        # blurred disk offset by 30 px, inside the 48 px search radius.
        ref.append([None if absent else p.tolist()])
        x, y = p + [30*absent, 0]
        xx = np.arange(int(x)-15, int(x)+16)
        yy = np.arange(int(y)-15, int(y)+16)
        samples = np.arange(-10, 11)/21 if 9 <= i < 39 else [0.]
        coverage = np.mean([np.clip(5.5 - np.hypot(xx-x-t*velocity[0],
                              yy[:, None]-y-t*velocity[1]), 0, 1) for t in samples], axis=0)
        patch = np.ix_(yy, xx)
        frame[patch] += coverage*(230-frame[patch])
        movie.stdin.write(np.rint(frame).astype(np.uint8).tobytes())
    movie.stdin.close()
    assert movie.wait() == 0
    (OUT/(name+'.truth.json')).write_text(json.dumps(dict(
        n=len(ref), seeds=ref[0], reference=ref, hidden=hidden)))


if __name__ == '__main__':
    for case in CASES:
        generate(case)
