"""Small GitHub stand-in at the HTTP boundary. Retain old blobs for diff3."""

import base64
import io
import json
import zipfile

from gamma.github_sync import remote


class Repository:
    def __init__(self, files, identity=11, branch="main"):
        self.branch, self.identity = branch, identity
        self.commits, self.blobs, self.modes, self.requests = [], {}, {}, []
        self.truncated, self.reject, self.on_push = False, False, None
        self.files, self.history = {}, {}
        self.commit(**files)

    def commit(self, **edits):
        for path, data in edits.items():
            if data is None:
                del self.files[path]
            else:
                sha = remote.blob_id(data)
                self.files[path] = sha
                self.blobs[sha] = data
        self.head = remote.blob_id(json.dumps(self.files).encode())
        self.history[self.head] = dict(self.files)
        return self.head

    def request(self, url, token, *, body=None, **kwargs):
        self.requests.append((url, token))
        if body is not None:
            assert url == remote.API + "/graphql"
            values = body["variables"]["input"]
            assert values["branch"] == {"repositoryNameWithOwner": "lab/paper", "branchName": self.branch}
            if values["expectedHeadOid"] != self.head or self.reject:
                return b'{"errors":[{"type":"STALE_DATA"}]}'
            if self.on_push:
                self.on_push()
            self.commits.append(values)
            edits = {item["path"]: base64.b64decode(item["contents"]) for item in values["fileChanges"]["additions"]}
            edits.update({item["path"]: None for item in values["fileChanges"]["deletions"]})
            return json.dumps({"data": {"createCommitOnBranch": {"commit": {"oid": self.commit(**edits)}}}}).encode()
        path = url.removeprefix(remote.API + "/repos/lab/paper")
        if not path:
            data = {"id": self.identity, "default_branch": self.branch}
        elif path == "/git/ref/heads/" + self.branch:
            data = {"ref": "refs/heads/" + self.branch, "object": {"sha": self.head}}
        elif path == "/git/commits/" + self.head:
            data = {"sha": self.head, "tree": {"sha": "a" * 40}}
        elif path == "/git/trees/" + "a" * 40 + "?recursive=1":
            data = {"truncated": self.truncated, "tree": [
                {"path": p, "mode": self.modes.get(p, "100644"), "sha": sha, "size": len(self.blobs[sha]),
                 "type": "blob"} for p, sha in self.files.items()]}
        elif path.startswith("/git/blobs/"):
            return self.blobs[path.split("/")[-1]]
        elif path.startswith("/zipball/"):
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, "w") as archive:
                for p, sha in self.history[path.split("/")[-1]].items():
                    archive.writestr("lab-paper-hash/" + p, self.blobs[sha])
            return buf.getvalue()
        else:
            raise AssertionError(path)
        return json.dumps(data).encode()
