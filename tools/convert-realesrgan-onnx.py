import sys
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
import onnx
import onnxruntime as ort


class SRVGGNetCompact(nn.Module):
    """Architecture from Real-ESRGAN (basicsr/archs/srvgg_arch.py), BSD-3-Clause."""

    def __init__(self, num_in_ch=3, num_out_ch=3, num_feat=64, num_conv=16, upscale=4):
        super().__init__()
        self.upscale = upscale
        self.body = nn.ModuleList()
        self.body.append(nn.Conv2d(num_in_ch, num_feat, 3, 1, 1))
        self.body.append(nn.PReLU(num_parameters=num_feat))
        for _ in range(num_conv):
            self.body.append(nn.Conv2d(num_feat, num_feat, 3, 1, 1))
            self.body.append(nn.PReLU(num_parameters=num_feat))
        self.body.append(nn.Conv2d(num_feat, num_out_ch * upscale * upscale, 3, 1, 1))
        self.upsampler = nn.PixelShuffle(upscale)

    def forward(self, x):
        out = x
        for layer in self.body:
            out = layer(out)
        out = self.upsampler(out)
        return out + F.interpolate(x, scale_factor=self.upscale, mode="nearest")


def convert(weights_path, num_conv, output_path):
    checkpoint = torch.load(weights_path, map_location="cpu", weights_only=True)
    print(weights_path, "keys:", list(checkpoint.keys()))
    state = checkpoint.get("params_ema") or checkpoint.get("params") or checkpoint
    model = SRVGGNetCompact(num_conv=num_conv)
    model.load_state_dict(state, strict=True)
    model.eval()

    example = torch.rand(1, 3, 64, 48)
    torch.onnx.export(
        model, example, output_path,
        input_names=["input"], output_names=["output"],
        dynamic_axes={"input": {2: "height", 3: "width"}, "output": {2: "height4", 3: "width4"}},
        opset_version=17, dynamo=False,
    )
    onnx.checker.check_model(onnx.load(output_path))

    test = torch.rand(1, 3, 40, 56)
    with torch.no_grad():
        expected = model(test).numpy()
    session = ort.InferenceSession(output_path, providers=["CPUExecutionProvider"])
    actual = session.run(None, {"input": test.numpy()})[0]
    print(output_path, "shape", actual.shape, "max abs diff", float(np.abs(actual - expected).max()))
    print("ops:", sorted({node.op_type for node in onnx.load(output_path).graph.node}))


if __name__ == "__main__":
    weights, output = sys.argv[1], sys.argv[2]
    convert(f"{weights}/realesr-general-x4v3.pth", 32, f"{output}/realesr-general-x4v3.onnx")
    convert(f"{weights}/realesr-animevideov3.pth", 16, f"{output}/realesr-animevideov3.onnx")
