"""ASGI entry point only for the isolated browser suite. No GitHub network.
``mona`` signs in through a GitHub App and lets it use no repository, then
some; ``POST /api/e2e/github`` is what they do at GitHub."""

import io
import os

from PIL import Image

from github_fake import Repository, SignIn

os.environ.update(GAMMA_GITHUB_CLIENT_ID="Iv1.test", GAMMA_GITHUB_APP="gamma-test")

from gamma import cloud_http  # noqa: E402
from gamma.app import app  # noqa: E402
from gamma.github_sync import remote  # noqa: E402

paper = b"""\\documentclass{article}
\\begin{document}
\\section{Results}
First draft.

\\input{sections/summary}

Initial conclusion.
\\end{document}
"""
readme = b"""---
title: Plot guide
---

<p align="center">
  <img src="../images/logo.svg" width="96" alt="Logo"
       onload="window.readmeUnsafe=true" srcset="/readme-probe.png 1x">
</p>

<h1 align="center">Plot guide</h1>

[Jump to idea](#the-idea)

<p><b>First<br>second</b> <a href="javascript:window.readmeUnsafe=true">More</a></p>

<img src="../images/plot%20demo.png" width="100%"
     alt="Plot">

![Inline](../images/logo.svg)

| Series | Count |
| :----- | ----: |
| Stars  |    12 |

> [!TIP]
> Compare the axes.

```python
print("stars")
```

![Reference][logo]

[logo]: ../images/logo.svg

## The idea

Each square has area $A = s^2$.[^area]

[^area]: Use the same units for both axes.

End
"""
plot = io.BytesIO()
Image.new("RGB", (120, 12), "blue").save(plot, "PNG")
repo = Repository({"main.tex": paper, "sections/summary.tex": b"Our result is promising.\n",
                   "refs.bib": b"@book{atlas2026,\n  title={The Atlas of Stars},\n}\n",
                   "code/plot.py": b"print(1)\n", "code/README.md": b"# Plots\n",
                   "docs/guide/README.md": readme, "docs/images/plot demo.png": plot.getvalue(),
                   "docs/images/logo.svg": b'<svg xmlns="http://www.w3.org/2000/svg" width="48" height="12">'
                                           b'<rect width="48" height="12"/></svg>',
                   "README.md": b"# Our paper\n", ".env": b"NOT_A_REAL_SECRET=1\n"})


repo.others = [{"full_name": f"mona/notes-{n}", "private": False, "default_branch": "main",
                "pushed_at": f"2025-05-0{n}T00:00:00Z", "permissions": {"push": n > 1}} for n in range(1, 10)]
repo.installed = False
github = SignIn(repo)
cloud_request = cloud_http._request


def sign_in(method, url, headers, body=None, **kwargs):
    if not url.startswith(github.base):
        return cloud_request(method, url, headers, body, **kwargs)
    reply = github.handle(method, url, headers, body)
    return cloud_http.Response(reply.status, reply.headers, reply.body)


def at_github(did: str):
    """allow: the code entered; install: the app's repositories chosen;
    rename: the branch given another name."""
    if did == "allow":
        github.answer = "allowed"
    elif did == "install":
        repo.installed = True
    else:
        repo.branch = "published"
    return {"ok": True}


app.add_api_route("/api/e2e/github", at_github, methods=["POST"])
app.router.routes.insert(0, app.router.routes.pop())  # before the web app's catch-all
cloud_http._request = sign_in


def request(url, token, **kwargs):
    answer = repo.request(url, token, **kwargs)
    if kwargs.get("body") and len(repo.commits) == 1:
        # A second author changes the file after the first push.
        current = repo.blobs[repo.files["main.tex"]]
        remote_paper = current.replace(b"Revised results.", b"Remote revision.")
        repo.commit(**{"main.tex": remote_paper.replace(b"Initial conclusion.", b"Remote conclusion.")})
    return answer


remote._request = request
