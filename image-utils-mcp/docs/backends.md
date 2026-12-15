# Remote inference backends (`remote.target = "openai"`)

Any OpenAI-compatible chat-completions server can serve model mode.
Point the MCP server at it:

```toml
backend = "remote"
[remote]
target   = "openai"
base_url = "http://GPU-BOX:10000/v1"   # /chat/completions is appended
model    = "Unlimited-SVG"             # served-model name
```

The core preprocessed 2048x2048 PNG is sent inline as a data URL with the
text part `<image> SVG:`. Set `engine.extra = { omit_image_token = true }`
for chat templates that inject the image token themselves.
Prefer `target = "service"` (this project's `svg-http-server`) when the
remote box can run it: extraction/validation/temperature policy then live
server-side.

## llama.cpp (CUDA / ROCm / CPU / Metal)

Status caveat: mainline llama.cpp gained DeepSeek-OCR support late; some
builds need the 2048-single-view + SAM chunked-attention patches (llama.cpp
PR #33456 line of work). Verify your build's `--mmproj` support for this
architecture before deploying; community repos publish patched binaries and
standard-ggml conversions (verify before relying on them).

```bash
# weights: e.g. Xylolabs/Unlimited-SVG-GGUF (Q5_K_M default here) + F16 mmproj
llama-server -m Unlimited-SVG-Q5_K_M.gguf --mmproj mmproj-Unlimited-SVG-BF16.gguf \
  --jinja --ctx-size 32768 --n-gpu-layers 999 --flash-attn on --parallel 1 \
  --host 127.0.0.1 --port 10000
```

- AMD / ROCm field report (RDNA4): the GPU vision path segfaulted during
  image encoding — keep the vision encoder on CPU with
  `--no-mmproj-offload` until proven otherwise.
- CPU-only llama.cpp works (~85-100 tok/s reported for Q4/Q5 on strong
  CPUs) but 10k-token generations take minutes.

## vLLM (CUDA)

Baidu's official recipe works but requires patching three constants inside
vLLM's installed `deepseek_ocr` processor (BASE_SIZE=2048, IMAGE_SIZE=2048,
CROP_MODE=False) — see the model card's vLLM section for the exact script,
and pin the vLLM version it was written against.

```bash
vllm serve baidu/Unlimited-SVG --served-model-name Unlimited-SVG \
  --trust-remote-code --no-enable-prefix-caching --mm-processor-cache-gb 0 \
  --limit-mm-per-prompt '{"image":1}' --max-model-len 32768 --max-num-seqs 1 \
  --gpu-memory-utilization 0.8 --host 127.0.0.1 --port 10000
```

## MLX server (Apple Silicon)

Community MLX drivers are script-level; wrapping one with a thin
OpenAI-compatible shim (or just running this project's `svg-http-server`
with `engine.kind = "mlx"` and using `target = "service"`) is the
supported path on Macs.

## Smoke test any backend

```bash
curl -s http://GPU-BOX:10000/v1/chat/completions -H "Content-Type: application/json" \
  --data '{"model":"Unlimited-SVG","messages":[{"role":"user","content":[
    {"type":"image_url","image_url":{"url":"data:image/png;base64,<B64>"}},
    {"type":"text","text":"<image> SVG:"}]}],
    "max_tokens":2048,"temperature":0}'
```

## AMD R9700 verification log (task 9.3 — deferred hardware spike)

- [ ] build/pin a llama.cpp with the 2048-view + SAM fixes (or a verified
      standard-ggml conversion such as Synchopate's claim)
- [ ] run the smoke test above with `--no-mmproj-offload`
- [ ] record tok/s + peak memory here
