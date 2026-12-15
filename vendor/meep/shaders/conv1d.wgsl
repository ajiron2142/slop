// 1-D convolution over time, "same" padding, (T, C) layout, PyTorch weight (cout, cin/groups, k).
struct P { rows: u32, cin: u32, cout: u32, k: u32, groups: u32, _a: u32, _b: u32, _c: u32 }
@group(0) @binding(0) var<uniform> p: P;
@group(0) @binding(1) var<storage, read> x: array<f32>;
@group(0) @binding(2) var<storage, read> w: array<f32>;
@group(0) @binding(3) var<storage, read> b: array<f32>;
@group(0) @binding(4) var<storage, read_write> y: array<f32>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) g: vec3u) {
  let o = g.x;
  let t = i32(g.y);
  if (o >= p.cout) { return; }
  let per = p.cin / p.groups;
  let i0 = (o / (p.cout / p.groups)) * per;
  let pad = i32(p.k / 2u);
  var s = b[o];
  for (var k = 0u; k < p.k; k++) {
    let src = t + i32(k) - pad;
    if (src < 0 || src >= i32(p.rows)) { continue; }
    for (var i = 0u; i < per; i++) {
      s += x[u32(src) * p.cin + i0 + i] * w[(o * per + i) * p.k + k];
    }
  }
  y[u32(t) * p.cout + o] = s;
}
