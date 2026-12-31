"""Makes the pictures in client/public/templates: the top of each template's first page.

    python3 scripts/template-pictures.py [template ...]

Needs latexmk, pdftoppm and Pillow. The cut is the one of client/src/crop.ts.
"""

import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
WIDTH, HEIGHT = 360, 330
# These start with a title page, which looks better with its white above the title.
TITLE_PAGES = {"thesis", "book"}


def first_page(template: Path, work: Path) -> Image.Image:
    shutil.copytree(template, work, dirs_exist_ok=True)
    for f in work.rglob("*.tex"):
        text = f.read_text().replace("{{TITLE}}", "A title for your work").replace("{{AUTHOR}}", "Your Name")
        # The colored boxes that hyperref draws around links are not printed.
        f.write_text(text.replace("\\begin{document}", "\\makeatletter\\@ifpackageloaded{hyperref}{\\hypersetup{hidelinks}}{}\\makeatother\n\\begin{document}"))
    subprocess.run(["latexmk", "-pdf", "-interaction=batchmode", "main.tex"], cwd=work, check=True, capture_output=True)
    subprocess.run(["pdftoppm", "-png", "-singlefile", "-scale-to", "1600", "main.pdf", "page"], cwd=work, check=True)
    return Image.open(work / "page.png").convert("RGB")


def cut(page: Image.Image, above: float) -> Image.Image:
    w, h = page.size
    left, top, right, _ = page.convert("L").point(lambda v: 255 if v < 220 else 0).getbbox()
    if w > h:
        return page.resize((WIDTH, round(h * WIDTH / w)), Image.LANCZOS)
    # As much from the left as from the right, so that what is centered on the page stays centered.
    width = min(w, max(w - 2 * min(left, w - right) + 0.12 * w, 0.6 * w))
    x = (w - width) / 2
    y = max(0, top - above * w)
    part = page.crop((round(x), round(y), round(x + width), round(min(h, y + width * HEIGHT / WIDTH))))
    out = Image.new("RGB", (WIDTH, HEIGHT), "white")
    out.paste(part.resize((WIDTH, round(part.height * WIDTH / part.width)), Image.LANCZOS))
    return out


for name in sys.argv[1:] or sorted(p.name for p in (ROOT / "templates").iterdir()):
    with tempfile.TemporaryDirectory() as tmp:
        page = first_page(ROOT / "templates" / name, Path(tmp))
    picture = cut(page, 0.2 if name in TITLE_PAGES else 0.06)
    picture.save(ROOT / "client/public/templates" / f"{name}.webp", quality=82, method=6)
    print(name, picture.size)
