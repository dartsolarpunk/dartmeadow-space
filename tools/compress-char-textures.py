#!/usr/bin/env python3
"""
tools/compress-char-textures.py
Clean-room high-resolution texture reduction & GLB repacking CLI for Journey of the Skyboard.

Credits & inspirations:
  - Squoosh (Google Chrome Labs / shaochun/squoosh, github.com/shaochun/squoosh):
    best-in-class web image codec selection (WebP lossless/lossy, optimized PNG,
    Lanczos resampling, alpha-channel stripping, and visual fidelity verification).

Features:
  - Role-aware compression for GLB embedded textures:
      * normalTexture                -> Lossless WebP (infinity dB PSNR, zero 4:2:0 chroma artifacts)
                                        or optimized PNG (--normal-mode lossless|q96|png-opt)
      * metallicRoughness / occlusion-> Near-lossless / Q92 WebP (preserves linear ORM channels)
      * baseColor / emissive         -> Q88 WebP (method=6, strips redundant opaque alpha)
  - Native glTF 2.0 EXT_texture_webp repacking (supported out of the box by Three.js r185 GLTFLoader,
    iPhone 16e Safari PWA, and Android Chrome Mali-G615 — zero extra JS decoder).
  - Also supports --format png-opt (lossless max-zlib PNG + opaque-alpha reduction).
  - Optional Lanczos downsampling (--max-size N) with unit-vector renormalization for normal maps.
  - Computes per-texture and aggregate byte reduction, GPU VRAM estimate (with mipmaps), PSNR, and SSIM.
  - Never inflates any texture: keeps original bytes if compressed output is not smaller.
"""
import argparse
import io
import json
import math
import os
import struct
import numpy as np
from PIL import Image

GLB_MAGIC = b'glTF'
CHUNK_JSON = b'JSON'
CHUNK_BIN = b'BIN' + bytes([0])


def pad4(data: bytes, pad_byte: bytes = bytes([0])) -> bytes:
    rem = len(data) % 4
    return data if rem == 0 else data + pad_byte * (4 - rem)


def compute_psnr_ssim(orig_pil: Image.Image, comp_pil: Image.Image):
    """Compute PSNR (dB) and mean SSIM over aligned RGB/RGBA float64 arrays."""
    if orig_pil.size != comp_pil.size:
        comp_pil = comp_pil.resize(orig_pil.size, Image.Resampling.LANCZOS)
    mode = 'RGBA' if ('A' in orig_pil.mode and 'A' in comp_pil.mode) else 'RGB'
    a = np.asarray(orig_pil.convert(mode), dtype=np.float64)
    b = np.asarray(comp_pil.convert(mode), dtype=np.float64)

    mse = float(np.mean((a - b) ** 2))
    psnr = float('inf') if mse < 1e-12 else 10.0 * math.log10((255.0 ** 2) / mse)

    h, w, c = a.shape
    bh, bw = (h // 8) * 8, (w // 8) * 8
    if bh >= 8 and bw >= 8:
        a_blk = a[:bh, :bw].reshape(bh // 8, 8, bw // 8, 8, c)
        b_blk = b[:bh, :bw].reshape(bh // 8, 8, bw // 8, 8, c)
        mu_a = a_blk.mean(axis=(1, 3))
        mu_b = b_blk.mean(axis=(1, 3))
        va = ((a_blk - mu_a[:, None, :, None, :]) ** 2).mean(axis=(1, 3))
        vb = ((b_blk - mu_b[:, None, :, None, :]) ** 2).mean(axis=(1, 3))
        cov = ((a_blk - mu_a[:, None, :, None, :]) * (b_blk - mu_b[:, None, :, None, :])).mean(axis=(1, 3))
        c1, c2 = (0.01 * 255.0) ** 2, (0.03 * 255.0) ** 2
        ssim_map = ((2 * mu_a * mu_b + c1) * (2 * cov + c2)) / ((mu_a ** 2 + mu_b ** 2 + c1) * (va + vb + c2))
        ssim = float(np.mean(ssim_map))
    else:
        ssim = 1.0 if mse < 1e-12 else max(0.0, 1.0 - mse / (255.0 ** 2))

    return psnr, ssim


def has_meaningful_alpha(pil: Image.Image) -> bool:
    if 'A' not in pil.mode:
        return False
    ext = pil.getchannel('A').getextrema()
    return ext[0] < 255


def renormalize_normal_map(pil: Image.Image) -> Image.Image:
    """Re-normalize tangent-space normal vectors after Lanczos downsampling."""
    arr = np.asarray(pil.convert('RGB'), dtype=np.float32) / 255.0 * 2.0 - 1.0
    length = np.sqrt(np.sum(arr * arr, axis=-1, keepdims=True) + 1e-12)
    arr = arr / length
    u8 = np.clip(np.round((arr * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)
    return Image.fromarray(u8, mode='RGB')


def classify_glb_image_roles(gltf: dict) -> dict:
    """Map image index -> primary role ('normal', 'orm', 'albedo', 'emissive', 'other')."""
    texs = gltf.get('textures', [])
    roles_by_img = {}

    def tex_to_img(ti):
        t = texs[ti]
        if 'source' in t:
            return t['source']
        ext = t.get('extensions', {})
        if 'EXT_texture_webp' in ext and 'source' in ext['EXT_texture_webp']:
            return ext['EXT_texture_webp']['source']
        return None

    for m in gltf.get('materials', []):
        pbr = m.get('pbrMetallicRoughness', {})
        if 'baseColorTexture' in pbr:
            ii = tex_to_img(pbr['baseColorTexture']['index'])
            if ii is not None:
                roles_by_img.setdefault(ii, set()).add('albedo')
        if 'metallicRoughnessTexture' in pbr:
            ii = tex_to_img(pbr['metallicRoughnessTexture']['index'])
            if ii is not None:
                roles_by_img.setdefault(ii, set()).add('orm')
        if 'occlusionTexture' in m:
            ii = tex_to_img(m['occlusionTexture']['index'])
            if ii is not None:
                roles_by_img.setdefault(ii, set()).add('orm')
        if 'normalTexture' in m:
            ii = tex_to_img(m['normalTexture']['index'])
            if ii is not None:
                roles_by_img.setdefault(ii, set()).add('normal')
        if 'emissiveTexture' in m:
            ii = tex_to_img(m['emissiveTexture']['index'])
            if ii is not None:
                roles_by_img.setdefault(ii, set()).add('emissive')

    out = {}
    for ii, rset in roles_by_img.items():
        if 'normal' in rset:
            out[ii] = 'normal'
        elif 'orm' in rset:
            out[ii] = 'orm'
        elif 'albedo' in rset:
            out[ii] = 'albedo'
        elif 'emissive' in rset:
            out[ii] = 'emissive'
        else:
            out[ii] = 'other'
    return out


def compress_image_bytes(raw_bytes: bytes, role: str, fmt: str, albedo_q: int, orm_q: int, normal_mode: str, max_size: int):
    orig = Image.open(io.BytesIO(raw_bytes))
    orig.load()
    orig_w, orig_h = orig.size
    img = orig

    resized = False
    if max_size and max(img.width, img.height) > max_size:
        scale = max_size / float(max(img.width, img.height))
        nw = max(1, int(round(img.width * scale)))
        nh = max(1, int(round(img.height * scale)))
        img = img.resize((nw, nh), Image.Resampling.LANCZOS)
        if role == 'normal':
            img = renormalize_normal_map(img)
        resized = True

    keep_alpha = has_meaningful_alpha(img)
    if not keep_alpha and img.mode == 'RGBA':
        img = img.convert('RGB')
    elif img.mode == 'P':
        img = img.convert('RGBA' if keep_alpha else 'RGB')

    buf = io.BytesIO()
    out_mime = 'image/png'

    if fmt == 'webp':
        if role == 'normal':
            if normal_mode == 'lossless':
                img.save(buf, format='WEBP', lossless=True, method=6)
                out_mime = 'image/webp'
            elif normal_mode == 'png-opt':
                img.save(buf, format='PNG', optimize=True, compress_level=9)
                out_mime = 'image/png'
            else:
                img.save(buf, format='WEBP', quality=96, method=6)
                out_mime = 'image/webp'
        elif role == 'orm':
            if orm_q >= 100:
                img.save(buf, format='WEBP', lossless=True, method=6)
            else:
                img.save(buf, format='WEBP', quality=orm_q, method=6)
            out_mime = 'image/webp'
        else:
            save_kw = {'format': 'WEBP', 'quality': albedo_q, 'method': 6}
            if keep_alpha:
                save_kw['exact'] = True
            img.save(buf, **save_kw)
            # (v388) Also try lossless WebP for colour maps and keep whichever is smaller.
            # The rebuilt v387 Emma colour maps are flat-shaded / palette-like, so lossless WebP is
            # both smaller and pixel-exact (SSIM 1.0), while photos still favour lossy. Never degrades quality.
            lbuf = io.BytesIO()
            lkw = {'format': 'WEBP', 'lossless': True, 'method': 6}
            if keep_alpha:
                lkw['exact'] = True
            img.save(lbuf, **lkw)
            if len(lbuf.getvalue()) < len(buf.getvalue()):
                buf = lbuf
            elif len(lbuf.getvalue()) < len(raw_bytes):
                # Prefer pixel-exact lossless when the lossy candidate drops below the SSIM 0.98 fidelity floor
                # the round-trip test (tools/tests/char-sss-skin.js) holds colour maps to.
                _, lossy_ssim = compute_psnr_ssim(img, Image.open(io.BytesIO(buf.getvalue())))
                if lossy_ssim < 0.98:
                    buf = lbuf
            out_mime = 'image/webp'
    else:
        img.save(buf, format='PNG', optimize=True, compress_level=9)
        out_mime = 'image/png'

    new_bytes = buf.getvalue()
    kept_original = False
    if not resized and len(new_bytes) >= len(raw_bytes):
        new_bytes = raw_bytes
        kept_original = True
        out_mime = 'image/png' if raw_bytes[:8] == bytes([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) else ('image/webp' if raw_bytes[:4] == b'RIFF' else 'image/jpeg')

    decoded = Image.open(io.BytesIO(new_bytes))
    decoded.load()
    psnr, ssim = compute_psnr_ssim(orig, decoded)
    vram_before = int(orig_w * orig_h * 4 * 1.3333)
    vram_after = int(decoded.width * decoded.height * 4 * 1.3333)

    return {
        'bytes': new_bytes,
        'mime': out_mime,
        'orig_size': len(raw_bytes),
        'new_size': len(new_bytes),
        'orig_dims': [orig_w, orig_h],
        'new_dims': [decoded.width, decoded.height],
        'vram_before': vram_before,
        'vram_after': vram_after,
        'psnr': psnr,
        'ssim': ssim,
        'kept_original': kept_original,
    }


def process_glb(in_path: str, out_path: str, args):
    orig_glb_bytes = os.path.getsize(in_path)
    with open(in_path, 'rb') as f:
        magic, ver, total_len = struct.unpack('<4sII', f.read(12))
        if magic != GLB_MAGIC:
            raise ValueError(f"Not a GLB file: {in_path}")
        j_len, j_type = struct.unpack('<I4s', f.read(8))
        gltf = json.loads(f.read(j_len).decode('utf-8'))
        b_len, b_type = struct.unpack('<I4s', f.read(8))
        bin_data = f.read(b_len)

    imgs = gltf.get('images', [])
    bvs = gltf.get('bufferViews', [])
    roles = classify_glb_image_roles(gltf)

    img_by_bv = {}
    for idx, im in enumerate(imgs):
        if 'bufferView' in im:
            img_by_bv[im['bufferView']] = idx

    report_items = []
    compressed_by_img = {}
    used_webp = False

    for idx, im in enumerate(imgs):
        if 'bufferView' not in im:
            continue
        bv = bvs[im['bufferView']]
        off = bv.get('byteOffset', 0)
        ln = bv.get('byteLength', 0)
        raw = bin_data[off:off + ln]
        role = roles.get(idx, 'other')
        res = compress_image_bytes(raw, role, args.format, args.albedo_q, args.orm_q, args.normal_mode, args.max_size)
        compressed_by_img[idx] = res
        if res['mime'] == 'image/webp':
            used_webp = True
        report_items.append({
            'index': idx,
            'name': im.get('name', f'img_{idx}'),
            'role': role,
            'mime': res['mime'],
            'orig_kb': round(res['orig_size'] / 1024.0, 1),
            'new_kb': round(res['new_size'] / 1024.0, 1),
            'saved_pct': round(100.0 * (1.0 - res['new_size'] / max(res['orig_size'], 1)), 1),
            'orig_dims': res['orig_dims'],
            'new_dims': res['new_dims'],
            'vram_before_mb': round(res['vram_before'] / (1024 * 1024), 2),
            'vram_after_mb': round(res['vram_after'] / (1024 * 1024), 2),
            'psnr_db': 'inf' if math.isinf(res['psnr']) else round(res['psnr'], 2),
            'ssim': round(res['ssim'], 4),
            'kept_original': res['kept_original'],
        })

    new_bin = bytearray()
    for bvi, bv in enumerate(bvs):
        while len(new_bin) % 4 != 0:
            new_bin.append(0)
        new_off = len(new_bin)
        if bvi in img_by_bv:
            ii = img_by_bv[bvi]
            payload = compressed_by_img[ii]['bytes']
            imgs[ii]['mimeType'] = compressed_by_img[ii]['mime']
            new_bin.extend(payload)
            bv['byteOffset'] = new_off
            bv['byteLength'] = len(payload)
        else:
            off = bv.get('byteOffset', 0)
            ln = bv.get('byteLength', 0)
            new_bin.extend(bin_data[off:off + ln])
            bv['byteOffset'] = new_off
            bv['byteLength'] = ln

    while len(new_bin) % 4 != 0:
        new_bin.append(0)

    if gltf.get('buffers'):
        gltf['buffers'][0]['byteLength'] = len(new_bin)

    if used_webp:
        ext_used = gltf.setdefault('extensionsUsed', [])
        if 'EXT_texture_webp' not in ext_used:
            ext_used.append('EXT_texture_webp')
        for tex in gltf.get('textures', []):
            src = tex.get('source')
            if src is None and 'extensions' in tex and 'EXT_texture_webp' in tex['extensions']:
                src = tex['extensions']['EXT_texture_webp'].get('source')
            if src is not None and src in compressed_by_img and compressed_by_img[src]['mime'] == 'image/webp':
                tex.setdefault('extensions', {})['EXT_texture_webp'] = {'source': src}
                tex.pop('source', None)

    json_bytes = pad4(json.dumps(gltf, separators=(',', ':')).encode('utf-8'), b' ')
    bin_bytes = bytes(new_bin)
    new_total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_bytes)

    if out_path and not args.dry_run:
        os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
        with open(out_path, 'wb') as f:
            f.write(struct.pack('<4sII', GLB_MAGIC, 2, new_total_len))
            f.write(struct.pack('<I4s', len(json_bytes), CHUNK_JSON))
            f.write(json_bytes)
            f.write(struct.pack('<I4s', len(bin_bytes), CHUNK_BIN))
            f.write(bin_bytes)

    tot_img_orig = sum(r['orig_size'] for r in compressed_by_img.values())
    tot_img_new = sum(r['new_size'] for r in compressed_by_img.values())
    tot_vram_orig = sum(r['vram_before'] for r in compressed_by_img.values())
    tot_vram_new = sum(r['vram_after'] for r in compressed_by_img.values())
    finite_psnrs = [r['psnr'] for r in compressed_by_img.values() if not math.isinf(r['psnr'])]

    return {
        'input': in_path,
        'output': None if args.dry_run else out_path,
        'format': args.format,
        'normal_mode': args.normal_mode,
        'max_size': args.max_size,
        'glb_orig_mb': round(orig_glb_bytes / (1024 * 1024), 2),
        'glb_new_mb': round(new_total_len / (1024 * 1024), 2),
        'glb_saved_pct': round(100.0 * (1.0 - new_total_len / max(orig_glb_bytes, 1)), 1),
        'img_orig_mb': round(tot_img_orig / (1024 * 1024), 2),
        'img_new_mb': round(tot_img_new / (1024 * 1024), 2),
        'img_saved_pct': round(100.0 * (1.0 - tot_img_new / max(tot_img_orig, 1)), 1),
        'vram_orig_mb': round(tot_vram_orig / (1024 * 1024), 2),
        'vram_new_mb': round(tot_vram_new / (1024 * 1024), 2),
        'min_lossy_psnr_db': round(min(finite_psnrs), 2) if finite_psnrs else 'inf',
        'min_ssim': round(min((r['ssim'] for r in compressed_by_img.values()), default=1.0), 4),
        'textures': report_items,
    }


def main():
    ap = argparse.ArgumentParser(description='Squoosh-grade texture reduction & GLB EXT_texture_webp repacker for JOTS.')
    ap.add_argument('--in', dest='inp', required=True, help='Input .glb file')
    ap.add_argument('--out', dest='out', default='', help='Output .glb file (omit with --dry-run)')
    ap.add_argument('--format', choices=['webp', 'png-opt'], default='webp', help='Target image codec (default: webp)')
    ap.add_argument('--albedo-q', type=int, default=88, help='WebP quality for albedo/emissive textures (default: 88)')
    ap.add_argument('--orm-q', type=int, default=100, help='WebP quality for ORM/AO textures; 100=lossless (default: 100)')
    ap.add_argument('--normal-mode', choices=['lossless', 'q96', 'png-opt'], default='lossless', help='Normal map protection mode (default: lossless)')
    ap.add_argument('--max-size', type=int, default=0, help='Optional max texture dimension via Lanczos + normal re-normalization (0 = keep original)')
    ap.add_argument('--dry-run', action='store_true', help='Benchmark only, do not write output file')
    ap.add_argument('--json-report', default='', help='Optional path to save JSON benchmark report')
    args = ap.parse_args()

    summary = process_glb(args.inp, args.out, args)
    if args.json_report:
        with open(args.json_report, 'w', encoding='utf-8') as f:
            json.dump(summary, f, indent=2)

    print(f"=== {os.path.basename(args.inp)} [{args.format}, normal={args.normal_mode}, max={args.max_size or 'orig'}] ===")
    print(f"  GLB:    {summary['glb_orig_mb']:.2f} MB -> {summary['glb_new_mb']:.2f} MB ({summary['glb_saved_pct']:.1f}% saved)")
    print(f"  Images: {summary['img_orig_mb']:.2f} MB -> {summary['img_new_mb']:.2f} MB ({summary['img_saved_pct']:.1f}% saved)")
    print(f"  VRAM:   {summary['vram_orig_mb']:.2f} MB -> {summary['vram_new_mb']:.2f} MB (est. RGBA8 + mipmaps)")
    print(f"  Fidelity: min lossy PSNR = {summary['min_lossy_psnr_db']} dB, min SSIM = {summary['min_ssim']}")
    for t in summary['textures']:
        print(f"    [{t['index']:2d}] {t['name']:18s} ({t['role']:6s}) {t['orig_dims'][0]}x{t['orig_dims'][1]} -> {t['new_dims'][0]}x{t['new_dims'][1]} | "
              f"{t['orig_kb']:6.1f} KB -> {t['new_kb']:6.1f} KB ({t['saved_pct']:4.1f}%) | PSNR={t['psnr_db']} dB SSIM={t['ssim']}")


if __name__ == '__main__':
    main()
