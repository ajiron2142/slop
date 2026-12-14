// y[t, o] = b[o] + sum_i x[t, i] * w[o, i]
struct P { rows: u32, cin: u32, cout: u32, _p: u32 }
@group(0) @binding(0) var<uniform> p: P;
@group(0) @binding(1) var<storage, read> x: array<f32>;
@group(0) @binding(2) var<storage, read> w: array<f32>;
@group(0) @binding(3) var<storage, read> b: array<f32>;
@group(0) @binding(4) var<storage, read_write> y: array<f32>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) g: vec3u) {
  let o = g.x;
  let t = g.y;
  if (o >= p.cout) { return; }
  var s = b[o];
  for (var i = 0u; i < p.cin; i++) { s += x[t * p.cin + i] * w[o * p.cin + i]; }
  y[t * p.cout + o] = s;
}
