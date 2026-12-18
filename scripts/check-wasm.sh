#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
cargo build --locked --release --target wasm32-unknown-unknown -p tracker-engine --example parity
node --input-type=module - "${CARGO_TARGET_DIR:-target}/wasm32-unknown-unknown/release/examples/parity.wasm" <<'JS'
import { readFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';
const { instance } = await WebAssembly.instantiate(readFileSync(process.argv[2]), {});
const ay = instance.exports.check_ball_toss();
assert.ok(Math.abs(ay + 10.26901634292) < 1e-8);
console.log("Wasm matched Tracker's ball-toss CSV and fitted ay =", ay, "m/s²");
JS
