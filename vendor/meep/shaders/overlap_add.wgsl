// Overlap-add the windowed frames, divide by the summed squared window, trim N/2 each side.
struct P { frames: u32, n: u32, hop: u32, len: u32 }
@group(0) @binding(0) var<uniform> p: P;
@group(0) @binding(1) var<storage, read> x: array<f32>;
@group(0) @binding(2) var<storage, read_write> y: array<f32>;

const TAU = 6.283185307179586;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) g: vec3u, @builtin(num_workgroups) nw: vec3u) {
  let s = g.x + g.y * nw.x * 64u;
  if (s >= p.len) { return; }
  let pos = s + p.n / 2u;
  var sum = 0.0;
  var env = 0.0;
  let last = min(p.frames - 1u, pos / p.hop);
  var f = select(0u, (pos - p.n) / p.hop + 1u, pos >= p.n);
  for (; f <= last; f++) {
    let i = pos - f * p.hop;
    let w = 0.5 - 0.5 * cos(TAU * f32(i) / f32(p.n));
    sum += x[f * p.n + i];
    env += w * w;
  }
  y[s] = select(sum, sum / env, env > 1e-11);
}
