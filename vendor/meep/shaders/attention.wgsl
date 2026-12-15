// Self-attention, one thread per (query, head), single pass with a running softmax.
// qkv rows are [q heads | k heads | v heads], as nn.Linear(d, 3d) + view(T, 3, heads, hd).
struct P { rows: u32, heads: u32, hd: u32, _a: u32 }
@group(0) @binding(0) var<uniform> p: P;
@group(0) @binding(1) var<storage, read> qkv: array<f32>;
@group(0) @binding(2) var<storage, read_write> y: array<f32>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) g: vec3u) {
  let t = g.x;
  let h = g.y;
  if (t >= p.rows) { return; }
  let d = p.heads * p.hd;
  let q0 = t * 3u * d + h * p.hd;
  let scale = inverseSqrt(f32(p.hd));
  var acc: array<f32, 128>;
  var m = -1e30;
  var s = 0.0;
  for (var j = 0u; j < p.rows; j++) {
    let k0 = j * 3u * d + d + h * p.hd;
    var dot = 0.0;
    for (var i = 0u; i < p.hd; i++) { dot += qkv[q0 + i] * qkv[k0 + i]; }
    dot *= scale;
    let mn = max(m, dot);
    let c = exp(m - mn);
    let e = exp(dot - mn);
    s = s * c + e;
    let v0 = k0 + d;
    for (var i = 0u; i < p.hd; i++) { acc[i] = acc[i] * c + e * qkv[v0 + i]; }
    m = mn;
  }
  for (var i = 0u; i < p.hd; i++) { y[t * d + h * p.hd + i] = acc[i] / s; }
}
