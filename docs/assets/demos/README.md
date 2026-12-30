# README demos

Looping animated WebP images, one per README slot. Captures, timing manifests,
masters and QA frames live in ignored `artifacts/readme-media/`; the scripts,
delivery rules and regeneration steps are in
[tools/readme-media](../../../tools/readme-media/README.md).

| Demo | Duration | Dimensions | Size |
|---|---:|---:|---:|
| [native-agentic](demo-native-agentic.webp) | 20.0 s | 1600 x 900 | 2.60 MiB |
| [agentic-notes](demo-agentic-notes.webp) | 11.0 s | 1600 x 900 | 0.54 MiB |
| [agent-collab](demo-agent-collab.webp) | 31.9 s | 1600 x 900 | 2.06 MiB |
| [ink-import](demo-ink-import.webp) | 15.0 s | 1600 x 900 | 2.43 MiB |
| [notes](demo-notes.webp) | 29.0 s | 1600 x 900 | 1.04 MiB |
| [search](demo-search.webp) | 15.4 s | 1600 x 900 | 2.05 MiB |
| [collab](demo-collab.webp) | 9.8 s | 1600 x 900 | 0.83 MiB |
| [code-collab](demo-code-collab.webp) | 13.6 s | 1600 x 900 | 0.76 MiB |
| [connector](demo-connector.webp) | 11.8 s | 1600 x 900 | 1.75 MiB |
| [library](demo-library.webp) | 17.8 s | 1600 x 900 | 3.32 MiB |
| [metadata](demo-metadata.webp) | 13.2 s | 1120 x 714 | 1.10 MiB |
| [reference-links](demo-reference-links.webp) | 15.2 s | 1040 x 662 | 4.58 MiB |

The first nine appear in the [README](../../../README.md) in this order
and total 14.06 MiB. Each demo is below 5 MiB. The website uses shorter
1440 × 900 cuts of native-agentic, ink-import and notes, rendered with
their stills from the original recordings by
[site-cuts.py](../../../tools/readme-media/site-cuts.py). The README also embeds the
[Daily arXiv recording](../../../sites/site/media/demo-daily-arxiv-feed.webp)
directly from the website's media directory. Library, metadata
and reference-links are kept for reuse.

The 1600 × 900 demos are retina captures. Both collaboration demos record
one person's window with two other signed-in editors. In notes, their
cursors move as they type. In the [code editor](../../user_guide/user_guide.md#code-editor),
their named suggestions appear when they save `main.tex`.

## Abstract counterparts

The [user guide](../../user_guide/user_guide.md) shows its sections with
the app's Help clips — the idea of an interaction drawn in the app's own
shapes rather than recorded — as generated copies in `docs/user_guide/clips/`
([dev/help.md](../../dev/help.md)). The README keeps the recordings. The trade-off is
in [docs/research/demo-production.md](../../research/demo-production.md).
