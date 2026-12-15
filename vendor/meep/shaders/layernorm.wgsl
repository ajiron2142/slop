// Normalize each row over its C channels, then scale and shift.
struct P { rows: u32, c: u32, _a: u32, _b: u32 }
@group(0) @binding(0) var<uniform> p: P;
@group(0) @binding(1) var<storage, read> x: array<f32>;
@group(0) @binding(2) var<storage, read> gamma: array<f32>;
@group(0) @binding(3) var<storage, read> beta: array<f32>;
@group(0) @binding(4) var<storage, read_write> y: array<f32>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) g: vec3u) {
  let t = g.x;
  if (t >= p.rows) { return; }
  let r = t * p.c;
  var mean = 0.0;
  for (var i = 0u; i < p.c; i++) { mean += x[r + i]; }
  mean /= f32(p.c);
  var v = 0.0;
  for (var i = 0u; i < p.c; i++) { let d = x[r + i] - mean; v += d * d; }
  let inv = inverseSqrt(v / f32(p.c) + 1e-5);
  for (var i = 0u; i < p.c; i++) { y[r + i] = (x[r + i] - mean) * inv * gamma[i] + beta[i]; }
}
