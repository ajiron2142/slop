// Vocoder head rows [log magnitude (N/2+1) | phase (N/2+1)] -> windowed inverse DFT per frame.
// Matches torch.istft: imaginary parts of the DC and Nyquist bins are ignored.
// rot = 1 (a phase-fix vocoder, model.py): bin k of frame f is first turned by j^(k f), that is
// k * f quarter turns = k * f * n/4 steps of the cosine table. DC and Nyquist are not turned.
struct P { frames: u32, n: u32, rot: u32, _b: u32 }
@group(0) @binding(0) var<uniform> p: P;
@group(0) @binding(1) var<storage, read> spec: array<f32>;
@group(0) @binding(2) var<storage, read_write> y: array<f32>;

const TAU = 6.283185307179586;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) g: vec3u) {
  let n = g.x;
  let f = g.y;
  if (n >= p.n) { return; }
  let bins = p.n / 2u + 1u;
  let r = f * 2u * bins;
  let m = (n + p.rot * f * (p.n / 4u)) % p.n;
  var s = min(exp(spec[r]), 100.0) * cos(spec[r + bins]);
  let ny = min(exp(spec[r + bins - 1u]), 100.0) * cos(spec[r + 2u * bins - 1u]);
  s += select(ny, -ny, (n & 1u) == 1u);
  for (var k = 1u; k < bins - 1u; k++) {
    let mag = min(exp(spec[r + k]), 100.0);
    let ph = spec[r + bins + k] + TAU * f32((k * m) % p.n) / f32(p.n);
    s += 2.0 * mag * cos(ph);  // Re(mag e^{i phase} e^{i 2 pi k n / N}), times j^(k f) if rot
  }
  let win = 0.5 - 0.5 * cos(TAU * f32(n) / f32(p.n));
  y[f * p.n + n] = s / f32(p.n) * win;
}
