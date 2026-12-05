"""Pure-PyTorch drop-in for `fused_ssim.fused_ssim` (which needs nvcc to build).

Same signature and result (11x11 Gaussian window, sigma 1.5, C1=0.01^2, C2=0.03^2,
mean over all pixels and channels); separable convolutions, differentiable.
"""
import torch
import torch.nn.functional as F

_CACHE: dict = {}


def _kernels(ch: int, device, dtype):
    key = (ch, device, dtype)
    if key not in _CACHE:
        x = torch.arange(11, dtype=torch.float32) - 5
        g = torch.exp(-(x ** 2) / (2 * 1.5 ** 2))
        g = (g / g.sum()).to(device=device, dtype=dtype)
        _CACHE[key] = (g.view(1, 1, 1, 11).expand(ch, 1, 1, 11).contiguous(),
                       g.view(1, 1, 11, 1).expand(ch, 1, 11, 1).contiguous())
    return _CACHE[key]


def _blur(x, kh, kv, pad):
    ch = x.shape[1]
    x = F.conv2d(x, kh, padding=(0, pad), groups=ch)
    return F.conv2d(x, kv, padding=(pad, 0), groups=ch)


def fused_ssim(img1: torch.Tensor, img2: torch.Tensor, padding: str = "same", train: bool = True) -> torch.Tensor:
    """img1, img2: [B, C, H, W] in [0, 1]. Returns the mean SSIM (scalar)."""
    c1, c2 = 0.01 ** 2, 0.03 ** 2
    kh, kv = _kernels(img1.shape[1], img1.device, img1.dtype)
    pad = 5 if padding == "same" else 0
    mu1, mu2 = _blur(img1, kh, kv, pad), _blur(img2, kh, kv, pad)
    s11 = _blur(img1 * img1, kh, kv, pad) - mu1 * mu1
    s22 = _blur(img2 * img2, kh, kv, pad) - mu2 * mu2
    s12 = _blur(img1 * img2, kh, kv, pad) - mu1 * mu2
    ssim = ((2 * mu1 * mu2 + c1) * (2 * s12 + c2)) / ((mu1 * mu1 + mu2 * mu2 + c1) * (s11 + s22 + c2))
    return ssim.mean()
