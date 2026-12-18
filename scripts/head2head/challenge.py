"""Separate randomized impacts. Neither program receives the contact time or noise."""
import json
import numpy as np
from physics import N, OUT, java, port, rms

TRIALS = 64


def trial(rng, group):
    while True:
        center = rng.integers(27, 64)
        phase = 0. if group == 'on_sample' else rng.uniform(-.5, .5)
        angle = rng.uniform(-np.pi, np.pi)
        magnitude = rng.uniform(.75, 2) if group == 'weak' else rng.uniform(3, 6)
        delta = magnitude * np.array([np.cos(angle), np.sin(angle)])
        drift = rng.uniform(-.7, .7, size=2)
        gravity = rng.uniform(-.08, .08, size=2)
        time = (np.arange(N) - center - phase)[:, None]
        xy = [320, 180] + time*drift + np.abs(time)*delta/2 + time**2*gravity/2
        if (xy.min(axis=0) > 10).all() and (xy.max(axis=0) < [630, 350]).all():
            break
    sigma = rng.uniform(.25, .45)
    observed = xy + rng.normal(0, sigma, xy.shape)
    velocity = (drift + np.sign(time)*delta/2 + time*gravity)*[.6, -.6]
    acceleration = np.broadcast_to(gravity * [36, -36], xy.shape)
    return observed, np.hstack([velocity, acceleration]), int(center)


def run():
    rng = np.random.default_rng(871509)
    results = []
    for group in ('on_sample', 'between_samples', 'weak'):
        obs, truth, centers = zip(*(trial(rng, group) for _ in range(TRIALS)))
        tracker = java(obs)[:, :, 4:]
        rust = np.array([port(pix)[:, 4:] for pix in obs])
        distance = abs(np.arange(N)[None, :] - np.asarray(centers)[:, None])
        select = (distance > 0) & (distance <= 5)
        # Always score the same ten samples, including mistimed detections.
        for method, values in [('Bounce', tracker), ('RustFit', rust)]:
            residual = (values - truth)[select]
            assert residual.shape == (10*TRIALS, 4) and np.isfinite(residual).all()
            results.append(dict(group=group, method=method, trials=TRIALS, samples=len(residual),
                                v_rmse=rms(residual[:, :2]), a_rmse=rms(residual[:, 2:])))
    (OUT/'challenge.json').write_text(json.dumps(results, indent=2))
    for r in results:
        print(r)


if __name__ == '__main__':
    run()
