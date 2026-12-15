// The tiny word-to-sounds model (src/meep/g2p_model.py) on the CPU: a word is a handful of
// letters, so plain loops are fast enough. Letters in, ARPAbet out, then Kokoro phonemes
// with the same rules as src/meep/g2p.py.

function linear(x, rows, W, b) {  // x (rows, in) @ W (out, in)^T + b
  const [out, inp] = W.shape;
  const y = new Float32Array(rows * out);
  for (let t = 0; t < rows; t++) {
    for (let o = 0; o < out; o++) {
      let s = b.data[o];
      for (let i = 0; i < inp; i++) s += x[t * inp + i] * W.data[o * inp + i];
      y[t * out + o] = s;
    }
  }
  return y;
}

function layernorm(x, rows, p) {
  const c = p.weight.shape[0];
  const y = new Float32Array(x.length);
  for (let t = 0; t < rows; t++) {
    let mean = 0;
    let v = 0;
    for (let i = 0; i < c; i++) mean += x[t * c + i];
    mean /= c;
    for (let i = 0; i < c; i++) v += (x[t * c + i] - mean) ** 2;
    const inv = 1 / Math.sqrt(v / c + 1e-5);
    for (let i = 0; i < c; i++) {
      y[t * c + i] = (x[t * c + i] - mean) * inv * p.weight.data[i] + p.bias.data[i];
    }
  }
  return y;
}

// nn.MultiheadAttention: q from x, k and v from mem; causal hides later positions.
function attention(x, rows, mem, memRows, p, heads, causal) {
  const W = p.in_proj_weight;
  const d = W.shape[1];
  const hd = d / heads;
  const part = (i) => ({ shape: [d, d], data: W.data.subarray(i * d * d, (i + 1) * d * d) });
  const bias = (i) => ({ data: p.in_proj_bias.data.subarray(i * d, (i + 1) * d) });
  const q = linear(x, rows, part(0), bias(0));
  const k = linear(mem, memRows, part(1), bias(1));
  const v = linear(mem, memRows, part(2), bias(2));
  const a = new Float32Array(rows * d);
  for (let h = 0; h < heads; h++) {
    for (let t = 0; t < rows; t++) {
      const n = causal ? t + 1 : memRows;
      const s = new Float32Array(n);
      let max = -Infinity;
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < hd; i++) s[j] += q[t * d + h * hd + i] * k[j * d + h * hd + i];
        s[j] /= Math.sqrt(hd);
        max = Math.max(max, s[j]);
      }
      let sum = 0;
      for (let j = 0; j < n; j++) sum += s[j] = Math.exp(s[j] - max);
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < hd; i++) a[t * d + h * hd + i] += (s[j] / sum) * v[j * d + h * hd + i];
      }
    }
  }
  return linear(a, rows, p.out_proj.weight, p.out_proj.bias);
}

function add(a, b) {
  for (let i = 0; i < a.length; i++) a[i] += b[i];
  return a;
}

function feedForward(x, rows, p) {  // linear2(relu(linear1(x)))
  const h = linear(x, rows, p.linear1.weight, p.linear1.bias);
  for (let i = 0; i < h.length; i++) h[i] = Math.max(0, h[i]);
  return linear(h, rows, p.linear2.weight, p.linear2.bias);
}

function embed(ids, table, pos) {
  const d = table.shape[1];
  const x = new Float32Array(ids.length * d);
  ids.forEach((id, t) => {
    for (let i = 0; i < d; i++) x[t * d + i] = table.data[id * d + i] + pos.data[t * d + i];
  });
  return x;
}

// Greedy decoding of one lowercase word -> ARPAbet phones, as G2P.predict.
export function predict(G, cfg, word) {
  const P = G.tf;
  const src = [...word].filter((c) => cfg.letters.includes(c)).map((c) => cfg.letters.indexOf(c) + 3);
  let mem = embed(src, G.src_emb.weight, G.pos.weight);
  for (let i = 0; i < cfg.layers; i++) {
    const p = P.encoder.layers[i];
    mem = add(mem, attention(layernorm(mem, src.length, p.norm1), src.length,
      layernorm(mem, src.length, p.norm1), src.length, p.self_attn, cfg.heads, false));
    mem = add(mem, feedForward(layernorm(mem, src.length, p.norm2), src.length, p));
  }
  mem = layernorm(mem, src.length, P.encoder.norm);

  const tgt = [1];  // BOS
  for (let step = 0; step < cfg.max_len; step++) {
    const n = tgt.length;
    let x = embed(tgt, G.tgt_emb.weight, G.pos.weight);
    for (let i = 0; i < cfg.layers; i++) {
      const p = P.decoder.layers[i];
      const h = layernorm(x, n, p.norm1);
      x = add(x, attention(h, n, h, n, p.self_attn, cfg.heads, true));
      x = add(x, attention(layernorm(x, n, p.norm2), n, mem, src.length, p.multihead_attn,
        cfg.heads, false));
      x = add(x, feedForward(layernorm(x, n, p.norm3), n, p));
    }
    const last = layernorm(x, n, P.decoder.norm).subarray((n - 1) * x.length / n);
    const logits = linear(last, 1, G.out.weight, G.out.bias);
    const next = logits.indexOf(Math.max(...logits));
    if (next === 2) break;  // EOS
    tgt.push(next);
  }
  return tgt.slice(1).filter((i) => i >= 3).map((i) => cfg.phones[i - 3]);
}

// ARPAbet -> Kokoro phonemes, the rules of g2p.arpabet_to_kokoro.
const STRESS = { 0: "", 1: "ˈ", 2: "ˌ" };

export function arpabetToKokoro(cfg, phones) {
  const isVowel = (p) => p.replace(/[012]$/, "") in cfg.vowels;
  return phones.map((ph, i) => {
    const base = ph.replace(/[012]$/, "");
    const stress = ph.slice(base.length);
    const next = phones[i + 1];
    const prev = phones[i - 1];
    const final = i + 2 === phones.length;
    if (base in cfg.vowels) {
      let v = cfg.vowels[base];
      if (base === "AH" && stress === "0") v = next === "L" && final ? "ᵊ" : "ə";
      else if (base === "ER" && stress === "0") v = "əɹ";
      else if (base === "IH" && stress === "0" && (next === "Z" || next === "D") && final) v = "ᵻ";
      return STRESS[stress] + v;
    }
    if (base === "T" && prev && next && (isVowel(prev) || prev === "R") &&
        next.endsWith("0") && isVowel(next)) return "ɾ";
    return cfg.consonants[base];
  }).join("");
}
