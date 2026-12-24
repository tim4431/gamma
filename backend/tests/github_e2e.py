"""ASGI entry point only for the isolated browser suite. No GitHub network."""

from gamma.app import app  # noqa: F401
from gamma.github_sync import remote
from github_fake import Repository

paper = b"""\\documentclass{article}
\\begin{document}
\\section{Results}
First draft.

\\input{sections/summary}

Initial conclusion.
\\end{document}
"""
repo = Repository({"main.tex": paper, "sections/summary.tex": b"Our result is promising.\n",
                   "refs.bib": b"@book{atlas2026,\n  title={The Atlas of Stars},\n}\n",
                   "code/plot.py": b"print(1)\n", "code/README.md": b"# Plots\n",
                   "README.md": b"# Our paper\n", ".env": b"NOT_A_REAL_SECRET=1\n"})


def request(url, token, **kwargs):
    answer = repo.request(url, token, **kwargs)
    if kwargs.get("body") and len(repo.commits) == 1:
        # A second author changes the file after the first push.
        current = repo.blobs[repo.files["main.tex"]]
        remote_paper = current.replace(b"Revised results.", b"Remote revision.")
        repo.commit(**{"main.tex": remote_paper.replace(b"Initial conclusion.", b"Remote conclusion.")})
    return answer


remote._request = request
