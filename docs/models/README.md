# Upscaling models

ONNX exports of two compact Real-ESRGAN models (SRVGGNetCompact, 4× scale) by
Xintao Wang, used under the BSD 3-Clause license in
[`LICENSE-Real-ESRGAN`](./LICENSE-Real-ESRGAN).

| File | Source weights (v0.2.5.0 release) | SHA-256 of source `.pth` |
| --- | --- | --- |
| `realesr-general-x4v3.onnx` | [`realesr-general-x4v3.pth`](https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesr-general-x4v3.pth) | `8dc7edb9ac80ccdc30c3a5dca6616509367f05fbc184ad95b731f05bece96292` |
| `realesr-animevideov3.onnx` | [`realesr-animevideov3.pth`](https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesr-animevideov3.pth) | `b8a8376811077954d82ca3fcf476f1ac3da3e8a68a4f4d71363008000a18b75d` |

The models take a `1 × 3 × H × W` float32 RGB tensor in the 0–1 range and
return `1 × 3 × 4H × 4W`. They were exported (opset 17, dynamic height and
width) and checked against PyTorch with
[`tools/convert-realesrgan-onnx.py`](../../tools/convert-realesrgan-onnx.py):

```sh
python3 -m venv .venv-convert
.venv-convert/bin/pip install torch onnx onnxruntime
.venv-convert/bin/python tools/convert-realesrgan-onnx.py <weights-dir> docs/models
```
