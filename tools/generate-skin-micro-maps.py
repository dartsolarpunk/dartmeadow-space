#!/usr/bin/env python3
"""
tools/generate-skin-micro-maps.py
Clean-room generator for seamless tileable 1024x1024 youthful human skin micro-detail maps
for Journey of the Skyboard's WebGPU/TSL Subsurface Scattering skin shader.

Conceptual credits & inspirations (clean-room implementation):
  - MPFB 2 (MakeHuman Community / Joel Palmius, github.com/makehumancommunity/mpfb2):
    layered skin detail architecture — broad skin color variation/mottling, subtle deep-dermal
    cool undertone, delicate natural freckles/spots, and dual-scale dermal pore + surface
    unevenness bump hierarchy.
  - Squoosh (Google Chrome Labs / shaochun/squoosh): WebP lossless (normal) and high-quality
    WebP (albedo & linear packed RDT) web texture reduction.

Outputs (characterassests/skin_micro/):
  - skin_micro_albedo.webp : sRGB subtle youthful skin tone variation + delicate sparse freckles
  - skin_micro_normal.webp : linear lossless WebP fine pores, micro-grain, youthful micro-creases
  - skin_micro_rdt.webp    : linear packed RGB (R=roughness/spec, G=height/displacement, B=dermal thickness)
"""
import os
import math
import numpy as np
from PIL import Image

OUT_DIR = os.path.join(os.path.dirname(__file__), '..', 'characterassests', 'skin_micro')
SIZE = 1024


def tileable_value_noise(size, freq, rng):
    """Smooth quintic-interpolated periodic noise on [0, 1]."""
    grid = rng.random((freq, freq)).astype(np.float32)
    coords = np.linspace(0, freq, size, endpoint=False, dtype=np.float32)
    xi = np.floor(coords).astype(np.int32)
    xf = coords - xi
    u = xf * xf * xf * (xf * (xf * 6.0 - 15.0) + 10.0)
    x0 = xi % freq
    x1 = (xi + 1) % freq

    v00 = grid[np.ix_(x0, x0)]
    v10 = grid[np.ix_(x0, x1)]
    v01 = grid[np.ix_(x1, x0)]
    v11 = grid[np.ix_(x1, x1)]

    ux = u[None, :]
    uy = u[:, None]
    a = v00 * (1.0 - ux) + v10 * ux
    b = v01 * (1.0 - ux) + v11 * ux
    return a * (1.0 - uy) + b * uy


def fbm_tileable(size, base_freq, octaves, persistence, rng):
    acc = np.zeros((size, size), dtype=np.float32)
    amp = 1.0
    norm = 0.0
    freq = base_freq
    for _ in range(octaves):
        if freq >= size // 2:
            break
        acc += tileable_value_noise(size, freq, rng) * amp
        norm += amp
        amp *= persistence
        freq *= 2
    return acc / max(norm, 1e-6)


def tileable_pores_and_ridges(size, cell_grid, rng):
    """Periodic Voronoi-like pore centers + delicate crisscrossing Langer-line micro-creases."""
    gy, gx = np.meshgrid(np.arange(cell_grid), np.arange(cell_grid), indexing='ij')
    px = gx + 0.18 + 0.64 * rng.random((cell_grid, cell_grid))
    py = gy + 0.18 + 0.64 * rng.random((cell_grid, cell_grid))
    pr = 0.10 + 0.09 * rng.random((cell_grid, cell_grid))

    c = np.linspace(0, cell_grid, size, endpoint=False, dtype=np.float32)
    Y, X = np.meshgrid(c, c, indexing='ij')
    ci_x = np.floor(X).astype(np.int32) % cell_grid
    ci_y = np.floor(Y).astype(np.int32) % cell_grid

    d1 = np.full((size, size), 1e6, dtype=np.float32)
    d2 = np.full((size, size), 1e6, dtype=np.float32)
    pore_depth = np.zeros((size, size), dtype=np.float32)

    for dy in (-1, 0, 1):
        ny = (ci_y + dy) % cell_grid
        for dx in (-1, 0, 1):
            nx = (ci_x + dx) % cell_grid
            cx = px[ny, nx] + (ci_x + dx - nx)
            cy = py[ny, nx] + (ci_y + dy - ny)
            ddx = X - cx
            ddy = Y - cy
            ddx -= np.round(ddx / cell_grid) * cell_grid
            ddy -= np.round(ddy / cell_grid) * cell_grid
            dist = np.sqrt(ddx * ddx + ddy * ddy)

            closer = dist < d1
            d2 = np.where(closer, d1, np.minimum(d2, dist))
            d1 = np.where(closer, dist, d1)

            rad = pr[ny, nx]
            p = np.exp(-0.5 * (dist / rad) ** 2)
            pore_depth = np.maximum(pore_depth, p)

    edge = np.clip((d2 - d1) / 0.16, 0.0, 1.0)
    micro_crease = 1.0 - edge * edge * (3.0 - 2.0 * edge)
    return pore_depth, micro_crease


def generate_freckles(size, count, rng):
    """Delicate, sparse, natural youthful freckles (never aged or heavy)."""
    mask = np.zeros((size, size), dtype=np.float32)
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    for _ in range(count):
        cx = rng.uniform(0, size)
        cy = rng.uniform(0, size)
        rx = rng.uniform(2.4, 7.2)
        ry = rx * rng.uniform(0.75, 1.25)
        ang = rng.uniform(0, math.pi)
        intensity = rng.uniform(0.22, 0.62)

        dx = xx - cx
        dy = yy - cy
        dx -= np.round(dx / size) * size
        dy -= np.round(dy / size) * size

        ca, sa = math.cos(ang), math.sin(ang)
        u = (dx * ca + dy * sa) / rx
        v = (-dx * sa + dy * ca) / ry
        r2 = u * u + v * v
        spot = np.where(r2 < 10.0, np.exp(-0.5 * r2) * intensity, 0.0)
        mask = np.maximum(mask, spot)
    return np.clip(mask, 0.0, 1.0)


def height_to_normal(h, strength=2.6):
    """Periodic Sobel gradient -> unit tangent-space normal map [0, 255]."""
    gx = (
        np.roll(h, -1, axis=1) - np.roll(h, 1, axis=1)
        + 0.5 * (np.roll(np.roll(h, -1, axis=1), -1, axis=0) - np.roll(np.roll(h, 1, axis=1), -1, axis=0))
        + 0.5 * (np.roll(np.roll(h, -1, axis=1), 1, axis=0) - np.roll(np.roll(h, 1, axis=1), 1, axis=0))
    ) * 0.5
    gy = (
        np.roll(h, -1, axis=0) - np.roll(h, 1, axis=0)
        + 0.5 * (np.roll(np.roll(h, -1, axis=0), -1, axis=1) - np.roll(np.roll(h, 1, axis=0), -1, axis=1))
        + 0.5 * (np.roll(np.roll(h, -1, axis=0), 1, axis=1) - np.roll(np.roll(h, 1, axis=0), 1, axis=1))
    ) * 0.5

    nx = -gx * strength
    ny = -gy * strength
    nz = np.ones_like(h, dtype=np.float32)
    inv_len = 1.0 / np.sqrt(nx * nx + ny * ny + nz * nz + 1e-12)
    nx *= inv_len
    ny *= inv_len
    nz *= inv_len

    rgb = np.stack([nx * 0.5 + 0.5, ny * 0.5 + 0.5, nz * 0.5 + 0.5], axis=-1)
    return np.clip(np.round(rgb * 255.0), 0, 255).astype(np.uint8)


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    rng = np.random.default_rng(20261220)

    # Dual-scale dermal pores + fine unevenness grain (inspired by MPFB2 Dermal + Unevenness layers)
    pores_fine, crease_fine = tileable_pores_and_ridges(SIZE, 64, rng)
    pores_micro, crease_micro = tileable_pores_and_ridges(SIZE, 128, rng)
    unevenness = fbm_tileable(SIZE, 32, 4, 0.52, rng)
    mottle_warm = fbm_tileable(SIZE, 8, 4, 0.55, rng)
    mottle_cool = fbm_tileable(SIZE, 12, 3, 0.50, rng)
    # Very subtle deep-dermal vascular undertone (inspired by MPFB2 Veins layer at minimal youthful weight)
    vein_field = np.abs(fbm_tileable(SIZE, 6, 3, 0.55, rng) - 0.5)
    vein_mask = np.clip(1.0 - vein_field / 0.045, 0.0, 1.0) ** 2 * 0.035

    height = (
        0.60
        + (unevenness - 0.5) * 0.16
        - pores_fine * 0.20
        - pores_micro * 0.10
        - crease_fine * 0.11
        - crease_micro * 0.05
    )
    height = np.clip(height, 0.0, 1.0)

    # Lossless WebP normal map (infinity dB PSNR — zero 4:2:0 chroma artifacts on tangent normals)
    normal_u8 = height_to_normal(height, strength=2.6)
    normal_path = os.path.join(OUT_DIR, 'skin_micro_normal.webp')
    Image.fromarray(normal_u8, mode='RGB').save(normal_path, format='WEBP', lossless=True, method=6)

    # Layered youthful albedo multiplier: color variation + subtle dermal undertone + delicate freckles
    freckles = generate_freckles(SIZE, 190, rng)
    alb_r = 0.99 + (mottle_warm - 0.5) * 0.045 - pores_fine * 0.022 - vein_mask * 0.6
    alb_g = 0.985 + (mottle_warm - 0.5) * 0.025 + (mottle_cool - 0.5) * 0.02 - pores_fine * 0.028 - vein_mask * 0.2
    alb_b = 0.98 + (mottle_cool - 0.5) * 0.035 - pores_fine * 0.030 + vein_mask * 0.35

    alb_r = alb_r * (1.0 - freckles * 0.18)
    alb_g = alb_g * (1.0 - freckles * 0.30)
    alb_b = alb_b * (1.0 - freckles * 0.40)

    albedo_u8 = np.clip(np.round(np.stack([alb_r, alb_g, alb_b], axis=-1) * 255.0), 0, 255).astype(np.uint8)
    albedo_path = os.path.join(OUT_DIR, 'skin_micro_albedo.webp')
    Image.fromarray(albedo_u8, mode='RGB').save(albedo_path, format='WEBP', quality=90, method=6)

    # Packed RDT map: R = roughness/spec micro-variation, G = height/displacement, B = dermal thickness
    rough_micro = np.clip(
        0.46 + pores_fine * 0.24 + crease_fine * 0.14 + (unevenness - 0.5) * 0.12 - (mottle_warm - 0.5) * 0.06,
        0.18, 0.88
    )
    thick_micro = np.clip(
        0.78 + (mottle_warm - 0.5) * 0.26 - pores_fine * 0.12 - crease_fine * 0.10,
        0.35, 1.0
    )
    rdt_u8 = np.clip(np.round(np.stack([rough_micro, height, thick_micro], axis=-1) * 255.0), 0, 255).astype(np.uint8)
    rdt_path = os.path.join(OUT_DIR, 'skin_micro_rdt.webp')
    Image.fromarray(rdt_u8, mode='RGB').save(rdt_path, format='WEBP', quality=94, method=6)

    for p in (albedo_path, normal_path, rdt_path):
        print(f"Generated {os.path.basename(p)}: {os.path.getsize(p)/1024:.1f} KB ({SIZE}x{SIZE})")


if __name__ == '__main__':
    main()
