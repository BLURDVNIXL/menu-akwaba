#!/usr/bin/env python3
"""Build clean WebP cutouts and assemble the standalone event menu HTML.

Uses an exterior 4-connected BFS flood-fill from image borders (plus targeted
interior seeds for the onion ring hole and cast-iron skillet handle cutout)
to remove pure-black backgrounds while keeping dark plates and charred food
crusts 100% opaque. Applies 1-2px edge alpha feathering and RGB black-halo
decontamination before exporting RGBA WebPs and embedding them in HTML.
"""

from __future__ import annotations

import argparse
import base64
import json
import re
import shutil
from collections import deque
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

SRC_ASSETS_DIR = Path("/home/daniel/Téléchargements/assets")
PROJECT_DIR = Path(__file__).resolve().parent.parent
DECOR_ASSETS_DIR = PROJECT_DIR / "src" / "decor"
OUT_ASSETS_DIR = PROJECT_DIR / "assets"
FONTS_CSS = PROJECT_DIR / "src" / "fonts.css"
BACKUP_HTML = PROJECT_DIR / "backup-original.html"
TEMPLATE_HTML = PROJECT_DIR / "src" / "template.html"
CUISINE_TEMPLATE_HTML = PROJECT_DIR / "src" / "cuisine.template.html"
OUT_HTML = PROJECT_DIR / "index.html"
OUT_CUISINE_HTML = PROJECT_DIR / "cuisine.html"
USER_OUT_HTML = Path("/home/daniel/Téléchargements/La Carte — Nourriture.html")
CONTACT_SHEET = Path(
    "/home/daniel/.gemini/antigravity/brain/e4ba6868-c442-4743-9898-84ef8fab0e20/scratch/cutouts_v2_check.png"
)

# (source filename, key/output stem, max dimension px, special seed mode)
ASSETS: list[tuple[str, str, int, str | None]] = [
    # Main dishes (max 760px: crisp 2x Retina on mobile, lighter GPU RAM)
    ("entree.jpg", "entree", 760, None),
    ("poulet.jpg", "poulet", 760, None),
    ("poisson.jpg", "poisson", 760, None),
    ("attieke.png", "attieke", 760, None),
    ("alloco.png", "alloco", 760, None),
    ("fritte.jpg", "fritte", 760, None),
    ("riz.png", "riz", 760, "riz_handle"),
    # Floating garnishes (max 320px)
    ("tomato.jpg", "tomato", 320, None),
    ("salade.jpg", "salade", 320, None),
    ("oignon.jpg", "oignon", 320, "onion_hole"),
    ("boule attieke.jpg", "boule", 320, None),
    ("morceau alloco.jpg", "morceau", 320, None),
    ("une fritte.jpg", "une", 320, None),
    # Cute Hawaiian decorative mini-stickers (max 160px)
    ("hibiscus.jpg", "hibiscus", 160, "decor"),
    ("plumeria.jpg", "plumeria", 160, "decor"),
    # Welcome mascot (max 360px)
    ("caiman.jpg", "caiman", 360, "decor"),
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
    q: deque[tuple[int, int]] = deque()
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
    """Find the largest interior pure-black hole seed inside the top-left skillet handle."""
    h, w = mx.shape
    y_lim = int(0.35 * h)
    x_lim = int(0.25 * w)
    roi = mx[:y_lim, :x_lim] <= 8
    visited = np.zeros_like(roi, dtype=bool)
    best_comp: list[tuple[int, int]] = []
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
                if not touches_border and len(comp) > len(best_comp):
                    best_comp = comp
    return [best_comp[len(best_comp) // 2]] if len(best_comp) > 1000 else []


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


def local_neighborhood_max(arr: np.ndarray, valid_mask: np.ndarray, radius: int = 3) -> np.ndarray:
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


def process_image(src_name: str, key: str, max_dim: int, mode: str | None) -> tuple[int, int]:
    """Process one source image into a cropped, feathered transparent WebP."""
    base_dir = DECOR_ASSETS_DIR if mode == "decor" else SRC_ASSETS_DIR
    im = Image.open(base_dir / src_name).convert("RGB")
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

    # Gentle feather on 2px shell where luminance drops sharply toward black
    target2 = np.where(local_mx > 75.0, 0.42 * local_mx, 24.0)
    a2 = np.clip((mx - 10.0) / np.maximum(target2 - 10.0, 10.0), 0.25, 1.0)
    alpha = np.where(shell2, np.minimum(alpha, a2), alpha)

    # Decontaminate semi-transparent edge pixels against black background bleed
    clean_rgb = rgb.copy()
    decontam_mask = (shell1 | shell2) & (alpha > 0.01) & (alpha < 0.98)
    donor_rgb = local_interior_rgb(rgb, interior | (shell2 & (alpha > 0.85)), radius=2)
    unpremult = np.clip(rgb / np.maximum(alpha[..., None], 0.28), 0.0, 255.0)
    lifted = 0.55 * donor_rgb + 0.45 * unpremult
    clean_rgb = np.where(decontam_mask[..., None], lifted, clean_rgb)
    clean_rgb = np.where(alpha[..., None] <= 0.01, 0.0, clean_rgb)

    rgba = np.dstack([
        np.clip(np.round(clean_rgb), 0, 255).astype(np.uint8),
        np.clip(np.round(alpha * 255.0), 0, 255).astype(np.uint8),
    ])
    out_im = Image.fromarray(rgba, mode="RGBA")

    # Tight crop around non-negligible alpha pixels (alpha >= 8) with 4px padding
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

    out_path = OUT_ASSETS_DIR / f"{key}.webp"
    out_im.save(out_path, format="WEBP", quality=82, method=6)
    return out_im.size


def generate_assets() -> dict[str, float]:
    """Build all WebP assets, save metadata, and render a verification sheet."""
    OUT_ASSETS_DIR.mkdir(parents=True, exist_ok=True)
    ratios: dict[str, float] = {}

    cols, rows, cell = 4, 4, 300
    sheet = Image.new("RGB", (cols * cell, rows * cell), (235, 225, 210))
    draw = ImageDraw.Draw(sheet)

    for idx, (src_name, key, max_dim, mode) in enumerate(ASSETS):
        w, h = process_image(src_name, key, max_dim, mode)
        ratios[key] = round(h / w, 4)
        webp_path = OUT_ASSETS_DIR / f"{key}.webp"
        size_kb = webp_path.stat().st_size / 1024.0
        print(f"{src_name:22s} -> {key:10s}.webp  {w:4d}x{h:<4d}  AR={ratios[key]:.4f}  ({size_kb:6.1f} KB)")

        im = Image.open(webp_path).convert("RGBA")
        im.thumbnail((cell - 20, cell - 40), Image.Resampling.LANCZOS)
        cx, cy = (idx % cols) * cell, (idx // cols) * cell
        sheet.paste(im, (cx + (cell - im.width) // 2, cy + 24 + (cell - 30 - im.height) // 2), im)
        draw.text((cx + 8, cy + 4), f"a-{key} {w}x{h}", fill=(30, 30, 30))

    CONTACT_SHEET.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(CONTACT_SHEET)
    (OUT_ASSETS_DIR / "ratios.json").write_text(json.dumps(ratios, indent=2))
    print(f"Contact sheet saved: {CONTACT_SHEET}")
    return ratios


def assemble_html(ratios: dict[str, float]) -> None:
    """Inject embedded WOFF2 fonts, base64 WebPs, and aspect ratios into HTML."""
    font_source = FONTS_CSS if FONTS_CSS.exists() else (BACKUP_HTML if BACKUP_HTML.exists() else OUT_HTML)
    orig = font_source.read_text(encoding="utf-8")
    font_lines = re.findall(r"@font-face\{[^\n]+\}", orig)
    if len(font_lines) != 4:
        raise RuntimeError(f"Expected 4 @font-face rules in {font_source}, found {len(font_lines)}")
    fonts_css = "\n".join(font_lines)

    asset_css_lines = []
    decor_css_lines = []
    for _, key, _, _ in ASSETS:
        b64 = base64.b64encode((OUT_ASSETS_DIR / f"{key}.webp").read_bytes()).decode("ascii")
        rule = f".a-{key}{{background-image:url(data:image/webp;base64,{b64})}}"
        asset_css_lines.append(rule)
        if key in ("hibiscus", "plumeria"):
            decor_css_lines.append(rule)
    assets_css = "\n".join(asset_css_lines)
    decor_css = "\n".join(decor_css_lines)

    tpl = TEMPLATE_HTML.read_text(encoding="utf-8")
    html = (
        tpl.replace("/* __FONTS_CSS__ */", fonts_css)
        .replace("/* __ASSETS_CSS__ */", assets_css)
        .replace("__AR_JSON__", json.dumps(ratios, separators=(",", ":")))
    )

    OUT_HTML.write_text(html, encoding="utf-8")
    print(f"Built {OUT_HTML} ({len(html) / 1024:.1f} KB)")
    if USER_OUT_HTML.parent.exists():
        shutil.copy2(OUT_HTML, USER_OUT_HTML)
        print(f"Synced {USER_OUT_HTML}")

    if CUISINE_TEMPLATE_HTML.exists():
        cuisine_tpl = CUISINE_TEMPLATE_HTML.read_text(encoding="utf-8")
        cuisine_html = (
            cuisine_tpl.replace("/* __FONTS_CSS__ */", fonts_css)
            .replace("/* __DECOR_ASSETS_CSS__ */", decor_css)
        )
        OUT_CUISINE_HTML.write_text(cuisine_html, encoding="utf-8")
        print(f"Built {OUT_CUISINE_HTML} ({len(cuisine_html) / 1024:.1f} KB)")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--assets-only", action="store_true", help="Only build WebP assets and contact sheet")
    parser.add_argument("--html-only", action="store_true", help="Rebuild HTML using existing WebPs and ratios.json")
    args = parser.parse_args()

    if args.html_only:
        ratios = json.loads((OUT_ASSETS_DIR / "ratios.json").read_text(encoding="utf-8"))
        assemble_html(ratios)
        return

    ratios = generate_assets()
    if not args.assets_only:
        assemble_html(ratios)


if __name__ == "__main__":
    main()
