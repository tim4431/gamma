"""Small GitHub stand-ins at the two HTTP boundaries. ``Repository`` answers
the API (``remote._request``), keeping old blobs for diff3, and is found by
its ID and by every name it has had, as a renamed one is. ``SignIn`` answers
the device flow for ``cloud_fake.install``."""

import base64
import io
import json
import urllib.parse
import zipfile

from cloud_fake import Reply

from gamma.github_sync import remote


class Repository:
    def __init__(self, files, identity=11, branch="main"):
        self.branch, self.identity = branch, identity
        self.names = ["lab/paper"]  # the last is the one it has now
        # token → whose it is; more rows of the account's list; whether the app may use any
        self.logins, self.others, self.installed = {}, [], True
        self.commits, self.blobs, self.modes, self.requests, self.trees = [], {}, {}, [], {}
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
        self.trees[self.head] = self.head, ""
        return self.head

    def _tree(self, sha, recursive):
        head, prefix = self.trees[sha]
        entries = {}
        for full, blob in self.history[head].items():
            if not full.startswith(prefix):
                continue
            name, below, _ = full[len(prefix):].partition("/")
            if below and not recursive:
                tree = remote.blob_id(f"{head}:{prefix}{name}/".encode())
                self.trees[tree] = head, f"{prefix}{name}/"
                entries[name] = {"path": name, "mode": "040000", "type": "tree", "sha": tree}
            else:
                path = full[len(prefix):]
                entries[path] = {"path": path, "mode": self.modes.get(full, "100644"), "type": "blob", "sha": blob,
                                 "size": len(self.blobs[blob])}
        return {"truncated": self.truncated, "tree": list(entries.values())}

    def listed(self):
        return {"full_name": self.names[-1], "private": True, "archived": False, "default_branch": self.branch,
                "pushed_at": "2026-12-01T09:00:00Z", "permissions": {"push": True}}

    def _account(self, path, token):
        if token not in self.logins:
            raise remote.Problem("GitHub no longer accepts this sign-in or token.", 403)
        path, _, query = path.partition("?")
        query = dict(urllib.parse.parse_qsl(query))
        if path == "/user":
            return {"login": self.logins[token]}
        size, page = int(query.pop("per_page")), int(query.pop("page"))

        def of_page(rows):
            return rows[(page - 1) * size:page * size]

        if path == "/user/repos":
            assert query == {"sort": "pushed"}
            return of_page([self.listed(), *self.others])
        assert not query
        if path == "/user/installations":
            return {"installations": [{"id": 5, "permissions": {"contents": "write"}},
                                      {"id": 6, "suspended_at": "2026-12-01T09:00:00Z"}]}
        assert path == "/user/installations/5/repositories"
        if not self.installed:
            return {"repositories": []}
        return {"repositories": of_page([*self.others, self.listed()])}

    def request(self, url, token, *, body=None, **kwargs):
        self.requests.append((url, token))
        if body is not None:
            assert url == remote.API + "/graphql"
            values = body["variables"]["input"]
            assert values["branch"] == {"repositoryNameWithOwner": self.names[-1], "branchName": self.branch}
            if values["expectedHeadOid"] != self.head or self.reject:
                return b'{"errors":[{"type":"STALE_DATA"}]}'
            if self.on_push:
                self.on_push()
            self.commits.append(values)
            edits = {item["path"]: base64.b64decode(item["contents"]) for item in values["fileChanges"]["additions"]}
            edits.update({item["path"]: None for item in values["fileChanges"]["deletions"]})
            return json.dumps({"data": {"createCommitOnBranch": {"commit": {"oid": self.commit(**edits)}}}}).encode()
        path = url.removeprefix(remote.API)
        if path.startswith("/user"):
            return json.dumps(self._account(path, token)).encode()
        for base in [f"/repositories/{self.identity}", *("/repos/" + name for name in self.names)]:
            if path == base or path.startswith(base + "/"):
                path = path.removeprefix(base)
                break
        else:
            raise remote.Problem("GitHub has no such repository.", 403)
        if not path:
            data = {"id": self.identity, "full_name": self.names[-1], "default_branch": self.branch}
        elif path == "/git/ref/heads/" + self.branch:
            data = {"ref": "refs/heads/" + self.branch, "object": {"sha": self.head}}
        elif path.startswith("/git/ref/heads/"):
            raise remote.Problem("GitHub has no such branch.", 403)
        elif path == "/branches?per_page=100&page=1":
            data = [{"name": self.branch}, {"name": "old"}]
        elif path.startswith("/git/trees/"):
            sha, _, query = path.removeprefix("/git/trees/").partition("?")
            data = self._tree(sha, query == "recursive=1")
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


class SignIn:
    """GitHub's device flow for one GitHub App, without a client secret. A
    renewal ends the tokens it was made with, as GitHub's does."""

    base = "https://github.com/login"

    def __init__(self, repo, client_id="Iv1.test", login="mona"):
        self.repo, self.client_id, self.login = repo, client_id, login
        self.sleeps, self.answer, self.issued, self.refresh = [], "authorization_pending", 0, ""

    def _tokens(self):
        self.issued += 1
        self.repo.logins = {f"ghu_{self.issued}": self.login}
        self.refresh = f"ghr_{self.issued}"
        return {"access_token": f"ghu_{self.issued}", "expires_in": 28800, "refresh_token": self.refresh,
                "refresh_token_expires_in": 15897600, "scope": "", "token_type": "bearer"}

    def handle(self, method, url, headers, body):
        sent = dict(urllib.parse.parse_qsl(body.decode()))
        assert method == "POST" and sent["client_id"] == self.client_id and "client_secret" not in sent
        if url == self.base + "/device/code":
            assert sent["scope"] == "offline_access"
            data = {"device_code": "device-1", "user_code": "WDJB-MJHT", "expires_in": 900, "interval": 1,
                    "verification_uri": self.base + "/device"}
        else:
            assert url == self.base + "/oauth/access_token"
            if sent["grant_type"] == "refresh_token":
                data = self._tokens() if sent["refresh_token"] == self.refresh else {"error": "bad_refresh_token"}
            else:
                assert sent["device_code"] == "device-1"
                data = self._tokens() if self.answer == "allowed" else {"error": self.answer}
        return Reply(200, {"content-type": "application/json"}, json.dumps(data).encode())  # errors too, as GitHub does
