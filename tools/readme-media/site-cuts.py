"""Re-render the homepage's short loops from retina takes.

Use the capture marks instead of frame numbers in an already compressed WebP.
The website supplies the frame. Each poster shows the result of the action.
"""
import argparse
import json
from pathlib import Path

from PIL import Image

from compose import Camera, Capture, FULL, Take, VH, VW, hold, render_master
from media_output import ROOT, encode_master, publish

SCRATCH = ROOT / 'artifacts/readme-media'
OUT = ROOT / 'sites/site/media'


def render(name, clip, capture, segments, camera, poster):
    directory = SCRATCH / 'site'
    directory.mkdir(parents=True, exist_ok=True)
    master = directory / f'{name}-master.mkv'
    motion = directory / f'demo-{name}-{clip}.webp'
    still = directory / f'demo-{name}-still.webp'
    render_master(capture, segments, camera, master, width=VW, framed=False, loop_fade=0)
    report = encode_master(master, motion, quality=80, effort=4)
    x, y, w, h = camera.at(poster)
    box = tuple(v * capture.scale for v in (x, y, x + w, y + h))
    image = capture.image(capture.index(poster)).resize((VW, VH), Image.LANCZOS, box=box)
    image.save(still, 'WEBP', quality=84, method=6)
    print(name, report, 'poster', still.stat().st_size // 1024, 'KiB', flush=True)
    for path in (motion, still):
        publish(path, OUT / path.name)


def ink(source):
    take = Take(source / 'ink-import')
    m, f = take.marks, take.framing
    # Start below the title on the marked abstract. Reveal the ink card as
    # the pointer leaves the paper, then hold the full view.
    w = f['pdfPage1']['width']
    top = f['title']['y'] + f['title']['height'] + 14
    camera = Camera((0, top, w, w * VH / VW)).move(m['parked'] + .35, FULL)
    segments = [
        (m['rested'], m['draw']),
        (m['draw'], m['parked'], 1.3),
        (m['parked'], m['end']),
    ]
    render('ink', 'marks', take.capture, segments, camera, m['end'])


def notes(source):
    folder = source / 'suite/notes'
    m = json.loads((folder / 'notes_marks.json').read_text(encoding='utf-8'))
    checks = json.loads((folder / 'notes-verified.json').read_text(encoding='utf-8'))
    if not checks['persisted'] or checks['strokes'] != 3:
        raise ValueError('The handwritten note failed its reload check')
    # The equation leaves the editor, /note opens the sheet and the pen
    # draws on it. Keep the sentence, page link and plot in the same view.
    top = m['framing']['first']['y'] - 14
    camera = Camera().move(m['sheetAt'] + .15, (0, top, 1060, 1060 * VH / VW))
    segments = [
        (m['sheetAt'] - 2.72, m['drawAt']),
        (m['drawAt'], m['m1'] - 1.5, 1.3),
        hold(m['m1'], 1.7),
    ]
    render('notes', 'math', Capture(folder / 'frames'), segments, camera, m['m1'])


def daily_arxiv(source):
    take = Take(source / 'daily-arxiv')
    m = take.marks
    # Keep the feed, topic filter and the new PDF tab in the same window.
    render('daily-arxiv', 'feed', take.capture, [(m['start'], m['end'])], Camera(), m['poster'])


def agentic(source):
    take = Take(source / 'native-agentic')
    m, pane, passage = take.marks, take.framing['pdf'], take.framing['passage']
    # Keep the split at 1:1 until the citation is followed. In the short
    # take the toolbar fits in the paper margin. Zoom past it to the
    # caption, starting in the white gap below the graphs.
    inset = pane['width'] * .058 if 'a2Resp' not in m else 0
    w = pane['width'] - 2 * inset
    top = passage['y'] - .024 * pane['width']
    camera = Camera().move(m['marked'], (pane['x'] + inset, top, w, w * VH / VW), .6)
    segments = [
        (m['glide1'] - .55, m['toInput'], 1.2),
        (m['type1'] - .05, m['send1'] + .35),
        (m['a1Start'], m['a1Done'], 2, 0),
        (m['a1Done'], m['toChip']),
        hold(m['toChip'], .9),
        (m['toChip'], m['preview'], 1.2),
        (m['preview'], m['toPassage']),
        (m['toPassage'], m['pointed'], 1.2),
        hold(m['pointed'], 1.6),
    ]
    render('agentic', 'figure', take.capture, segments, camera, m['toChip'])


if __name__ == '__main__':
    cuts = {'ink': ink, 'notes': notes, 'agentic': agentic, 'daily-arxiv': daily_arxiv}
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('clip', nargs='?', choices=cuts)
    parser.add_argument('--captures', type=Path)
    args = parser.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    for name in [args.clip] if args.clip else cuts:
        default = SCRATCH / 'site' if name in ('agentic', 'daily-arxiv') else SCRATCH
        cuts[name](args.captures or default)
