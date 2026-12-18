#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
cargo build --locked --release --target wasm32-unknown-unknown -p tracker-simulation --example wasm_check
node --input-type=module - "${CARGO_TARGET_DIR:-target}/wasm32-unknown-unknown/release/examples/wasm_check.wasm" <<'JS'
import { readFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';
const { instance } = await WebAssembly.instantiate(readFileSync(process.argv[2]), {});
const x = instance.exports.check_phase1_projectile();
const drift = instance.exports.check_phase2_duffing_drift();
const speed = instance.exports.check_phase3_boris_speed();
assert.ok(Math.abs(x - 20 * Math.SQRT2) < 1e-10, `unexpected projectile x=${x}`);
assert.ok(drift >= 0 && drift < 1e-4, `unexpected duffing energy drift=${drift}`);
assert.ok(Math.abs(speed - 12.0) < 1e-11, `unexpected boris cyclotron speed=${speed}`);
console.log("Wasm tracker-simulation parity verified:", { x, duffing_rel_drift: drift, boris_speed: speed });
JS
