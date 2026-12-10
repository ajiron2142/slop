#!/usr/bin/env bash
# speak: puts Read aloud's voice model and voices in vendor/kokoro/, so slop serves them itself and nothing
# loads from Hugging Face. Downloads them from onnx-community/Kokoro-82M-v1.0-ONNX at the revision in
# vendor/kokoro/REVISION and checks each against vendor/kokoro/files.sha256 before anything is kept.
# With no files.sha256 yet, it only downloads and prints the revision and checksums, and keeps nothing.
set -euo pipefail
cd "$(dirname "$0")/../vendor/kokoro"
REPO=onnx-community/Kokoro-82M-v1.0-ONNX
# The 8-bit model (runs on the processor, about 90 MB) and the 13 English voices Settings offers.
FILES=(
  model/config.json model/tokenizer.json model/tokenizer_config.json model/onnx/model_quantized.onnx
  voices/af_heart.bin voices/af_bella.bin voices/af_nicole.bin voices/af_aoede.bin voices/af_kore.bin
  voices/af_sarah.bin voices/am_fenrir.bin voices/am_michael.bin voices/am_puck.bin
  voices/bf_emma.bin voices/bf_isabella.bin voices/bm_fable.bin voices/bm_george.bin
)
if [ -f REVISION ]; then
  REV=$(tr -d '[:space:]' < REVISION)
else
  REV=$(curl -fsSL "https://huggingface.co/api/models/$REPO/revision/main" | jq -r .sha)
fi
[[ "$REV" =~ ^[0-9a-f]{40}$ ]] || { echo "Not a revision: $REV" >&2; exit 1; }
TMP=$(mktemp -d)
for f in "${FILES[@]}"; do
  mkdir -p "$TMP/$(dirname "$f")"
  # model/ here is the repo's top level there; voices/ is voices/ in both.
  curl -fsSL -o "$TMP/$f" "https://huggingface.co/$REPO/resolve/$REV/${f#model/}"
done
if [ ! -f files.sha256 ]; then
  echo "Revision: $REV"
  (cd "$TMP" && sha256sum "${FILES[@]}")
  echo "No files.sha256 yet, so nothing was kept."
  exit 0
fi
# Every file must have its checksum listed, and every one must match.
for f in "${FILES[@]}"; do
  grep -q "  $f\$" files.sha256 || { echo "No checksum for $f in files.sha256" >&2; exit 1; }
done
SUMS="$PWD/files.sha256"
(cd "$TMP" && sha256sum --check --strict "$SUMS")
for f in "${FILES[@]}"; do
  mkdir -p "$(dirname "$f")"
  mv "$TMP/$f" "$f"
done
echo "Kept ${#FILES[@]} files from revision $REV."
