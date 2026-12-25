#!/usr/bin/env python3
"""The pets: animals cut out of an old newspaper.

    python3 tools/pets/make.py <folder with Microsoft's animated Fluent animals> [name name ...]

The animals are Microsoft's Fluent emoji (MIT), which npm has as moving webp files: @lobehub/fluent-emoji-anim-1 to -4, unpacked into
one folder. Each one is printed again: twelve moments, engraved lines that follow its shape, its colours a hair out of place as on an old
press, and a cut edge of cream paper. What comes out is one strip per animal in site/pets/ (twelve pictures side by side, looking right,
feet on the bottom edge) and site/pets/pets.js with their sizes. Pillow and numpy are all it needs.
"""
import json, os, sys
import numpy as np
from PIL import Image, ImageFilter

SITE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../site/pets")
# name: (file, how tall it stands next to the cat, looks right already?, lighter or darker than it comes)
PETS = {
    "cat": ("1f408", 1, 0), "blackcat": ("1f408-200d-2b1b", 1, 0, .42), "dog": ("1f415", 1, 0), "poodle": ("1f429", 1.05, 0), "rat": ("1f400", .74, 0), "rabbit": ("1f407", .84, 0),
    "hedgehog": ("1f994", .7, 0), "otter": ("1f9a6", .82, 0), "monkey": ("1f412", .96, 0), "pig": ("1f416", .8, 0), "camel": ("1f42a", 1.18, 0), "crow": ("1f426-200d-2b1b", .94, 1),
    "owl": ("1f989", .92, 0), "duck": ("1f986", .84, 0), "chick": ("1f424", .66, 0), "penguin": ("1f427", .98, 0), "frog": ("1f438", .72, 0), "turtle": ("1f422", .66, 0),
    "snail": ("1f40c", .8, 0), "crab": ("1f980", .74, 0), "bat": ("1f987", .98, 0), "ghost": ("1f47b", 1, 0, 1.5), "trex": ("1f996", 1.16, 0), "dragon": ("1f409", 1.12, 0),
}
N, TALL, PAD, FOOT = 12, 152, 16, 7          # moments, the cat's height in dots, paper around the animal and under its feet

def frames(src, name):
    im = Image.open(os.path.join(src, PETS[name][0] + ".webp")); n = getattr(im, "n_frames", 1)
    if n == 1:                               # a still picture looks around and dips its head
        im = im.convert("RGBA").resize((256, 256), Image.LANCZOS); a = [np.sin(i / N * 2 * np.pi) for i in range(N)]
        return [im.rotate(-5 * max(0, x) ** 2 + 2.2 * min(0, x), Image.BICUBIC, center=(150, 232)) for x in a]
    L = []
    for i in range(N): im.seek(int(i * n / N)); L.append(im.convert("RGBA").resize((256, 256), Image.LANCZOS) if im.size != (256, 256) else im.convert("RGBA"))
    return L

def crop(L):
    b = [x.getchannel("A").point(lambda v: 255 if v > 20 else 0).getbbox() for x in L]
    b = (min(x[0] for x in b), min(x[1] for x in b), max(x[2] for x in b), max(x[3] for x in b)); return [x.crop((b[0] - PAD, b[1] - PAD, b[2] + PAD, b[3] + PAD)) for x in L]

arr = lambda x: np.asarray(x).astype(np.float32) / 255
img = lambda a: Image.fromarray((np.clip(a, 0, 1) * 255 + .5).astype(np.uint8), "RGBA")
blur = lambda a, r: np.asarray(Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(r))).astype(np.float32) / 255
lum = lambda a: a[..., 0] * .3 + a[..., 1] * .59 + a[..., 2] * .11

def printed(L, pitch, light=1):
    v = np.concatenate([lum(arr(x))[arr(x)[..., 3] > .9] for x in L[::3]]); lo, hi = np.percentile(v, [2, 98]); out = []
    for x in L:
        a = arr(x); al = a[..., 3]; H, W = al.shape; yy, xx = np.mgrid[0:H, 0:W].astype(np.float32); f = np.clip((lum(a) - lo) / (hi - lo + 1e-6), 0, 1); f = f * light if light <= 1 else f ** (1 / light); shape = blur(f, 5)
        t = (yy * .80 + xx * .30 + shape * 16) / pitch; saw = np.abs((t % 1) - .5) * 2; dark = np.clip(1 - blur(f, 1.5) * 1.12, 0, 1) ** 1.15
        ink = np.maximum(np.clip((dark * 1.05 - saw) * 2.6 + .35, 0, 1), np.clip((.13 - f) * 12, 0, 1))                                # lines where there's shade, solid where it's nearly black
        edge = np.clip((al - blur(al, 3)) * 3.2, 0, 1); lines = np.clip(np.abs(f - blur(f, 2.2)) * 7 - .5, 0, 1); ink = np.clip(np.maximum(ink * .93, np.maximum(edge, lines)), 0, 1) * al
        hue = np.clip((a[..., :3] - lum(a)[..., None]) * .85 + .80, 0, 1); tint = np.roll(hue, (2, 3), (0, 1)); there = np.roll(al, (2, 3), (0, 1))[..., None]   # the colour, a little out of place
        paper = np.array([.955, .905, .80]); c = paper * (1 - there) + paper * tint * there; c = c * (1 - ink[..., None]) + np.array([.10, .085, .07]) * ink[..., None]
        out.append(img(np.dstack([c, np.clip((blur(al, 6) - .10) * 9, 0, 1)])))
    return out

def main():
    src, only = sys.argv[1], sys.argv[2:]; os.makedirs(SITE, exist_ok=True); sizes = {}
    for name, (_, tall, right, *light) in PETS.items():
        L = crop(frames(src, name)); h = round(TALL * tall); k = h / L[0].height; w = round(L[0].width * k)
        if not only or name in only:
            P = printed(L, 5.2 * (TALL / 215) / k, *light); strip = Image.new("RGBA", (w * N, h - round((PAD - FOOT) * k)))
            for i, x in enumerate(P):
                x = x.resize((w, h), Image.LANCZOS); strip.paste(x if right else x.transpose(Image.FLIP_LEFT_RIGHT), (i * w, 0))
            strip.save(f"{SITE}/{name}.webp", quality=74, method=5)
        sizes[name] = [w, h - round((PAD - FOOT) * k)]
    cw, ch = 176, 158; sheet = Image.new("RGBA", (cw * 6, ch * -(-len(PETS) // 6)))                        # everybody on one small sheet, for the page where a pet is picked
    for i, (name, (w, h)) in enumerate(sizes.items()):
        x = Image.open(f"{SITE}/{name}.webp").convert("RGBA").crop((0, 0, w, h)); k = min(1, (cw - 6) / w, (ch - 4) / h); x = x.resize((round(w * k), round(h * k)), Image.LANCZOS); sheet.paste(x, (i % 6 * cw + (cw - x.width) // 2, i // 6 * ch + ch - 2 - x.height))
    sheet.save(f"{SITE}/all.webp", quality=72, method=5)
    open(f"{SITE}/pets.js", "w").write("{ " + ", ".join(f"{n}: {json.dumps(s)}" for n, s in sizes.items()) + " }\n")
    print(len(sizes), "pets,", sum(os.path.getsize(f"{SITE}/{f}") for f in os.listdir(SITE)) // 1024, "KB")

main()
