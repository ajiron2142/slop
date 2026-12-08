// 3D models (optional add-on): a small viewer for a binary STL on a <canvas>. Drag to turn it.
// Plain 2D canvas: each triangle facing you is filled with a shade from its angle to the light, far
// ones first, so no WebGL and no library. Colours come from the theme's --surface and --ink.

// Where the camera starts, in radians: a little from the front-left, a little from above.
const START_TURN = -0.6;
const START_TILT = 1.05;

// Each triangle as 9 numbers (x, y, z of its three corners), plus the model's size in mm.
export function readStl(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(80, true);
  const points = new Float32Array(count * 9);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let t = 0; t < count; t += 1) {
    // 50 bytes a triangle: its normal (skipped: worked out again after turning), 3 corners, 2 spare bytes.
    const at = 84 + t * 50 + 12;
    for (let k = 0; k < 9; k += 1) {
      const v = view.getFloat32(at + k * 4, true);
      points[t * 9 + k] = v;
      min[k % 3] = Math.min(min[k % 3], v);
      max[k % 3] = Math.max(max[k % 3], v);
    }
  }
  const size = max.map((m, i) => m - min[i]);
  const middle = max.map((m, i) => (m + min[i]) / 2);
  return { points, count, size, middle };
}

// A CSS colour as [r, g, b], read back through a canvas so any form a theme uses works.
function rgbOf(color) {
  const ctx = document.createElement('canvas').getContext('2d');
  ctx.fillStyle = color;
  const hex = ctx.fillStyle;
  if (hex.startsWith('#')) return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return hex.match(/\d+/g).slice(0, 3).map(Number);
}

export function showModel(canvas, model) {
  const style = getComputedStyle(canvas);
  const light = rgbOf(style.getPropertyValue('--surface') || '#f5f5f4');
  const dark = rgbOf(style.getPropertyValue('--ink') || '#18181b');
  const { points, count, size, middle } = model;
  const reach = Math.hypot(...size) / 2 || 1;
  let turn = START_TURN;
  let tilt = START_TILT;
  let queued = false;

  // ---- draw ----
  const draw = () => {
    queued = false;
    const ratio = devicePixelRatio || 1;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const scale = (Math.min(width, height) / 2 / reach) * 0.92;
    const cosT = Math.cos(turn);
    const sinT = Math.sin(turn);
    const cosL = Math.cos(tilt);
    const sinL = Math.sin(tilt);
    // Each corner turned about the up axis (z), then tilted toward you: x right, y up, z toward you.
    // Tilt 0 looks straight down; tilt pi/2 looks at the front (the model's -y side).
    const screen = new Float32Array(count * 9);
    for (let i = 0; i < count * 3; i += 1) {
      const x = points[i * 3] - middle[0];
      const y = points[i * 3 + 1] - middle[1];
      const z = points[i * 3 + 2] - middle[2];
      const sx = x * cosT - y * sinT;
      const sy = x * sinT + y * cosT;
      screen[i * 3] = sx;
      screen[i * 3 + 1] = sy * cosL + z * sinL;
      screen[i * 3 + 2] = z * cosL - sy * sinL;
    }
    const faces = [];
    for (let t = 0; t < count; t += 1) {
      const a = t * 9;
      const ux = screen[a + 3] - screen[a];
      const uy = screen[a + 4] - screen[a + 1];
      const uz = screen[a + 5] - screen[a + 2];
      const vx = screen[a + 6] - screen[a];
      const vy = screen[a + 7] - screen[a + 1];
      const vz = screen[a + 8] - screen[a + 2];
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      // Facing away: hidden behind the rest.
      if (nz <= 0) continue;
      const length = Math.hypot(nx, ny, nz);
      // Light from the top left, a little toward you; 0.35 keeps the darkest side readable.
      const shade = 0.35 + 0.65 * Math.max(0, (-0.3 * nx + 0.5 * ny + 0.81 * nz) / length);
      faces.push({ t, depth: screen[a + 2] + screen[a + 5] + screen[a + 8], shade });
    }
    faces.sort((p, q) => p.depth - q.depth);
    for (const face of faces) {
      const a = face.t * 9;
      // Lit faces lean to the theme's surface colour, unlit ones to its ink.
      const mix = face.shade * 0.82;
      const rgb = dark.map((d, i) => Math.round(d + (light[i] - d) * mix));
      const fill = `rgb(${rgb.join(',')})`;
      ctx.fillStyle = fill;
      // The same colour round the edge hides the hairline gaps between neighbouring triangles.
      ctx.strokeStyle = fill;
      ctx.lineWidth = 0.6;
      ctx.beginPath();
      ctx.moveTo(width / 2 + screen[a] * scale, height / 2 - screen[a + 1] * scale);
      ctx.lineTo(width / 2 + screen[a + 3] * scale, height / 2 - screen[a + 4] * scale);
      ctx.lineTo(width / 2 + screen[a + 6] * scale, height / 2 - screen[a + 7] * scale);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
  };
  const redraw = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(draw);
  };

  // ---- drag to turn ----
  // Sideways turns it; up and down tilts it. On a phone, up and down still scrolls the chat.
  let last = null;
  canvas.addEventListener('pointerdown', (e) => {
    last = { x: e.clientX, y: e.clientY };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!last) return;
    turn += (e.clientX - last.x) * 0.01;
    tilt = Math.min(Math.PI, Math.max(0, tilt - (e.clientY - last.y) * 0.01));
    last = { x: e.clientX, y: e.clientY };
    redraw();
  });
  canvas.addEventListener('pointerup', () => {
    last = null;
  });
  canvas.addEventListener('pointercancel', () => {
    last = null;
  });
  new ResizeObserver(() => redraw()).observe(canvas);
  redraw();
}
