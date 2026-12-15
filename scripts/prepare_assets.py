#!/usr/bin/env python3
"""Remove pure-black studio backgrounds from menu food photos cleanly.

Uses an exterior BFS flood-fill from image borders (plus targeted interior seeds
for the onion ring center and cast-iron skillet handle cutout) so dark plates,
charred edges, and shadows inside the dishes are preserved without holes.
Applies edge alpha feathering and RGB halo decontamination, crops tightly,
and exports web-optimized RGBA PNGs.
"""

from collections import deque
from pathlib import Path
import numpy as np
from PIL import Image

SRC_DIR = Path("/home/daniel/Téléchargements/assets")
OUT_DIR = Path("/home/daniel/.gemini/antigravity/scratch/carte-menu/assets")

# (source filename, output filename, max dimension px, special mode)
ASSETS = [
    # Main dishes (max 1000px)
    ("entree.jpg", "entree.png", 1000, None),
    ("poulet.jpg", "poulet.png", 1000, None),
    ("poisson.jpg", "poisson.png", 1000, None),
    ("attieke.png", "attieke.png", 1000, None),
    ("alloco.png", "alloco.png", 1000, None),
    ("fritte.jpg", "frites.png", 1000, None),
    ("riz.png", "riz.png", 1000, "riz_handle"),
    # Floating garnishes (max 420px)
    ("salade.jpg", "salade.png", 420, None),
    ("tomato.jpg", "tomate.png", 420, None),
    ("oignon.jpg", "oignon.png", 420, "onion_hole"),
    ("boule attieke.jpg", "boule-attieke.png", 420, None),
    ("morceau alloco.jpg", "morceau-alloco.png", 420, None),
    ("une fritte.jpg", "une-fritte.png", 420, None),
]


def dilate4(mask: np.ndarray) -> np.ndarray:
    """4-connected binary dilation."""
    out = mask.copy()
    out[1:, :] |= mask[:-1, :]
    out[:-1, :] |= mask[1:, :]
    out[:, 1:] |= mask[:, :-1]
    out[:, :-1] |= mask[:, 1:]
    return out


def dilate8(mask: np.ndarray) -> np.ndarray:
    """8-connected binary dilation."""
    out = dilate4(mask)
    out[1:, 1:] |= mask[:-1, :-1]
    out[1:, :-1] |= mask[:-1, 1:]
    out[:-1, 1:] |= mask[1:, :-1]
    out[:-1, :-1] |= mask[1:, 1:]
    return out


def bfs_flood(passable: np.ndarray, seeds: list[tuple[int, int]]) -> np.ndarray:
    """Iterative 4-connected BFS flood-fill over a boolean passable mask."""
    h, w = passable.shape
    visited = np.zeros((h, w), dtype=bool)
    q = deque()
    for y, x in seeds:
        if 0 <= y < h and 0 <= x < w and passable[y, x] and not visited[y, x]:
            visited[y, x] = True
            q.append((y, x))

    while q:
        y, x = q.popleft()
        if y > 0 and passable[y - 1, x] and not visited[y - 1, x]:
            visited[y - 1, x] = True
            q.append((y - 1, x))
        if y + 1 < h and passable[y + 1, x] and not visited[y + 1, x]:
            visited[y + 1, x] = True
            q.append((y + 1, x))
        if x > 0 and passable[y, x - 1] and not visited[y, x - 1]:
            visited[y, x - 1] = True
            q.append((y, x - 1))
        if x + 1 < w and passable[y, x + 1] and not visited[y, x + 1]:
            visited[y, x + 1] = True
            q.append((y, x + 1))
    return visited


def find_riz_handle_seeds(mx: np.ndarray) -> list[tuple[int, int]]:
    """Find interior pure-black hole seed inside the top-left skillet handle."""
    h, w = mx.shape
    y_lim = int(0.35 * h)
    x_lim = int(0.25 * w)
    roi = mx[:y_lim, :x_lim] <= 8
    visited = np.zeros_like(roi, dtype=bool)
    seeds: list[tuple[int, int]] = []
    for y in range(y_lim):
        for x in range(x_lim):
            if roi[y, x] and not visited[y, x]:
                comp = []
                q = deque([(y, x)])
                visited[y, x] = True
                touches_border = False
                while q:
                    cy, cx = q.popleft()
                    comp.append((cy, cx))
                    if cy == 0 or cx == 0:
                        touches_border = True
                    for ny, nx in ((cy - 1, cx), (cy + 1, cx), (cy, cx - 1), (cy, cx + 1)):
                        if 0 <= ny < y_lim and 0 <= nx < x_lim and roi[ny, nx] and not visited[ny, nx]:
                            visited[ny, nx] = True
                            q.append((ny, nx))
                if not touches_border and len(comp) > 300:
                    seeds.append(comp[len(comp) // 2])
    return seeds


def remove_tiny_bg_specks(fg: np.ndarray, mx: np.ndarray) -> np.ndarray:
    """Drop tiny disconnected dark JPEG dust specks (< 30px and dim)."""
    h, w = fg.shape
    visited = np.zeros((h, w), dtype=bool)
    cleaned = fg.copy()
    for y in range(h):
        for x in range(w):
            if fg[y, x] and not visited[y, x]:
                comp = []
                q = deque([(y, x)])
                visited[y, x] = True
                while q:
                    cy, cx = q.popleft()
                    comp.append((cy, cx))
                    for ny, nx in ((cy - 1, cx), (cy + 1, cx), (cy, cx - 1), (cy, cx + 1)):
                        if 0 <= ny < h and 0 <= nx < w and fg[ny, nx] and not visited[ny, nx]:
                            visited[ny, nx] = True
                            q.append((ny, nx))
                if len(comp) < 30:
                    vals = [mx[py, px] for py, px in comp]
                    if max(vals) < 60:
                        for py, px in comp:
                            cleaned[py, px] = False
    return cleaned


def local_neighborhood_max(arr: np.ndarray, valid_mask: np.ndarray, radius: int = 2) -> np.ndarray:
    """Compute max over valid pixels in a (2*radius+1)^2 window."""
    h, w = arr.shape
    masked = np.where(valid_mask, arr, 0.0)
    out = np.zeros_like(arr, dtype=np.float32)
    for dy in range(-radius, radius + 1):
        for dx in range(-radius, radius + 1):
            y0_s, y1_s = max(0, -dy), min(h, h - dy)
            x0_s, x1_s = max(0, -dx), min(w, w - dx)
            y0_d, y1_d = max(0, dy), min(h, h + dy)
            x0_d, x1_d = max(0, dx), min(w, w + dx)
            out[y0_d:y1_d, x0_d:x1_d] = np.maximum(
                out[y0_d:y1_d, x0_d:x1_d],
                masked[y0_s:y1_s, x0_s:x1_s],
            )
    return out


def local_interior_rgb(rgb: np.ndarray, interior_mask: np.ndarray, radius: int = 2) -> np.ndarray:
    """Average RGB of nearby opaque interior pixels for edge halo decontamination."""
    h, w, _ = rgb.shape
    w_mask = interior_mask.astype(np.float32)
    acc_rgb = np.zeros_like(rgb, dtype=np.float32)
    acc_w = np.zeros((h, w), dtype=np.float32)
    for dy in range(-radius, radius + 1):
        for dx in range(-radius, radius + 1):
            y0_s, y1_s = max(0, -dy), min(h, h - dy)
            x0_s, x1_s = max(0, -dx), min(w, w - dx)
            y0_d, y1_d = max(0, dy), min(h, h + dy)
            x0_d, x1_d = max(0, dx), min(w, w + dx)
            wt = w_mask[y0_s:y1_s, x0_s:x1_s]
            acc_w[y0_d:y1_d, x0_d:x1_d] += wt
            acc_rgb[y0_d:y1_d, x0_d:x1_d] += rgb[y0_s:y1_s, x0_s:x1_s] * wt[..., None]
    safe_w = np.maximum(acc_w, 1.0)[..., None]
    return np.where(acc_w[..., None] > 0, acc_rgb / safe_w, rgb)


def process_image(src_name: str, dst_name: str, max_dim: int, mode: str | None) -> tuple[int, int]:
    """Process one source image into a cropped, feathered transparent PNG."""
    im = Image.open(SRC_DIR / src_name).convert("RGB")
    rgb = np.array(im, dtype=np.float32)
    h, w, _ = rgb.shape
    mx = rgb.max(axis=2)

    low_thresh = 16.0
    passable = mx <= low_thresh

    seeds: list[tuple[int, int]] = []
    for x in range(w):
        seeds.append((0, x))
        seeds.append((h - 1, x))
    for y in range(h):
        seeds.append((y, 0))
        seeds.append((y, w - 1))

    if mode == "onion_hole":
        seeds.append((h // 2, w // 2))
    elif mode == "riz_handle":
        seeds.extend(find_riz_handle_seeds(mx))

    bg = bfs_flood(passable, seeds)
    fg = remove_tiny_bg_specks(~bg, mx)
    bg = ~fg

    # 1px and 2px foreground edge shells adjacent to background
    shell1 = dilate8(bg) & fg
    shell2 = dilate4(bg | shell1) & fg & ~shell1
    interior = fg & ~shell1 & ~shell2

    local_mx = local_neighborhood_max(mx, interior | shell2, radius=3)
    alpha = np.where(fg, 1.0, 0.0).astype(np.float32)

    # Smooth feathering on outermost 1px shell
    target1 = np.where(local_mx > 75.0, 0.62 * local_mx, np.maximum(local_mx * 0.85, 28.0))
    a1 = np.clip((mx - 10.0) / np.maximum(target1 - 10.0, 12.0), 0.0, 0.92)
    alpha = np.where(shell1, np.minimum(alpha, a1), alpha)

    # Very subtle softening on 2px shell only where luminance drops sharply toward black
    target2 = np.where(local_mx > 75.0, 0.42 * local_mx, 24.0)
    a2 = np.clip((mx - 10.0) / np.maximum(target2 - 10.0, 10.0), 0.25, 1.0)
    alpha = np.where(shell2, np.minimum(alpha, a2), alpha)

    # Decontaminate semi-transparent edge pixels against black background bleed
    clean_rgb = rgb.copy()
    decontam_mask = (shell1 | shell2) & (alpha > 0.01) & (alpha < 0.98)
    donor_rgb = local_interior_rgb(rgb, interior | (shell2 & (alpha > 0.85)), radius=2)
    unpremult = np.clip(rgb / np.maximum(alpha[..., None], 0.28), 0.0, 255.0)
    # Blend un-premultiplied color with local interior donor to avoid dark fringe or artifacts
    lifted = 0.55 * donor_rgb + 0.45 * unpremult
    clean_rgb = np.where(decontam_mask[..., None], lifted, clean_rgb)
    clean_rgb = np.where(alpha[..., None] <= 0.01, 0.0, clean_rgb)

    rgba = np.dstack([
        np.clip(np.round(clean_rgb), 0, 255).astype(np.uint8),
        np.clip(np.round(alpha * 255.0), 0, 255).astype(np.uint8),
    ])
    out_im = Image.fromarray(rgba, mode="RGBA")

    # Crop tightly around non-negligible alpha pixels (alpha >= 8) with 4px padding
    nz_mask = rgba[:, :, 3] >= 8
    ys, xs = np.where(nz_mask)
    if len(ys) > 0:
        x0 = max(0, int(xs.min()) - 4)
        y0 = max(0, int(ys.min()) - 4)
        x1 = min(w, int(xs.max()) + 5)
        y1 = min(h, int(ys.max()) + 5)
        out_im = out_im.crop((x0, y0, x1, y1))

    cw, ch = out_im.size
    if max(cw, ch) > max_dim:
        scale = max_dim / max(cw, ch)
        nw = max(1, round(cw * scale))
        nh = max(1, round(ch * scale))
        out_im = out_im.resize((nw, nh), Image.Resampling.LANCZOS)

    out_im.save(OUT_DIR / dst_name, format="PNG", optimize=True)
    return out_im.size


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for src_name, dst_name, max_dim, mode in ASSETS:
        w, h = process_image(src_name, dst_name, max_dim, mode)
        size_kb = (OUT_DIR / dst_name).stat().st_size / 1024.0
        print(f"{src_name:22s} -> {dst_name:20s} {w:4d}x{h:<4d} ({size_kb:6.1f} KB)")


if __name__ == "__main__":
    main()
