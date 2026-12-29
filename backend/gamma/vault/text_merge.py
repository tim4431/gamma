"""The two candidates for a stored text file, in the editor's line coordinates.

As in textEdit.js, diff each side against the base. Keep edits separated by
at least one unchanged line in both candidates. The first push leaves Gamma's
lines in the overlaps. The second proposes only the file's side of those.
"""

from array import array
from codecs import BOM_UTF8
from typing import NamedTuple


class _Edit(NamedTuple):
    start: int
    end: int
    insert: bytes
    first: int
    last: int


# Like the editor's lineRuns (frontend/src/shared/lib/wordDiff.js), after
# this many insertions and deletions count the middle between the common
# head and tail as a single rewrite. tests/shared/lineruns.json holds the
# two to the same runs.
MAX_STEPS = 2000


def _backtrack(trace, index):
    """Read the shortest edit path backwards, joining adjacent steps into runs."""
    runs = []
    for depth in range(len(trace), 0, -1):
        prev = trace[depth - 1]
        delete = index > 0 and (index == depth or prev[index - 1] >= prev[index])
        index -= delete
        i = prev[index]
        j = i - (2 * index - (depth - 1))
        end, last = i + delete, j + (not delete)
        if runs and (end, last) == (runs[-1][0], runs[-1][2]):
            _, end, _, last = runs.pop()
        runs.append((i, end, j, last))
    return reversed(runs)


def _runs(a: list[bytes], b: list[bytes]):
    """Runs (i, end, j, last) replacing a[i:end] with b[j:last]."""
    start, n, m = 0, len(a), len(b)
    while start < min(n, m) and a[start] == b[start]:
        start += 1
    while start < min(n, m) and a[n - 1] == b[m - 1]:
        n -= 1
        m -= 1
    if n == m == start:
        return []
    rewrite = [(start, n, start, m)]
    if start < min(n, m) and abs(n - m) <= MAX_STEPS:
        # Myers' furthest base line per diagonal. Store only the reachable
        # diagonals of each depth, in packed integers for a large rewrite.
        trace = [[start]]
        remaining = n + m + MAX_STEPS ** 2
        for depth in range(1, MAX_STEPS + 1):
            prev, row = trace[-1], array("i")
            for index in range(depth + 1):
                if index == 0 or (index < depth and prev[index - 1] < prev[index]):
                    i = prev[index]
                else:
                    i = prev[index - 1] + 1
                j = i - (2 * index - depth)
                before = i
                while i < n and j < m and a[i] == b[j]:
                    i += 1
                    j += 1
                # Bound work on long runs of repeated lines too.
                remaining -= i - before
                if remaining < 0:
                    return rewrite
                if i >= n and j >= m:
                    return _backtrack(trace, index)
                row.append(i)
            trace.append(row)
    return rewrite


def compare_lines(before: bytes, after: bytes):
    """The lines (including their original endings) and the bounded edit
    runs between two complete versions, for a per-change decision."""
    a, b = before.splitlines(keepends=True), after.splitlines(keepends=True)
    return a, b, list(_runs(a, b))


def _edits(base: list[bytes], side: list[bytes]) -> list[_Edit]:
    groups = []
    for i, end, j, last in _runs(base, side):
        # An insertion or deletion among repeated lines could have been
        # made anywhere in the run. Compare all its possible placements.
        back = ahead = 0
        while back < min(i, j) and base[end - back - 1] == side[last - back - 1]:
            back += 1
        while end + ahead < len(base) and last + ahead < len(side) and base[i + ahead] == side[j + ahead]:
            ahead += 1
        first, stop = i - back, end + ahead
        # A replacement among repeated lines may appear as an insertion
        # and a deletion with a matching line between them. If those runs
        # can touch, taking just one would duplicate or drop a line. Group
        # by offsets before copying the replacement bytes.
        while groups and groups[-1][-1] >= first:
            i, _, j, _, lo, hi = groups.pop()
            first, stop = min(first, lo), max(stop, hi)
        groups.append((i, end, j, last, first, stop))
    return [_Edit(i, end, b"".join(side[j:last]), first, stop)
            for i, end, j, last, first, stop in groups]


def _independent(edits: list[_Edit], others: list[_Edit]) -> list[_Edit]:
    """Both lists contain ordered, disjoint groups. Walk each just once."""
    clean = []
    j = 0
    for edit in edits:
        while j < len(others) and others[j].last < edit.first:
            j += 1
        if j == len(others) or edit.last < others[j].first:
            clean.append(edit)
    return clean


def _candidate(base: list[bytes], own: list[_Edit], extra: list[_Edit]) -> bytes | None:
    parts, at = [], 0
    edits = sorted(own + extra)
    for edit in edits:
        parts.extend(base[at:edit.start])
        parts.append(edit.insert)
        at = edit.end
    parts.extend(base[at:])
    data = b"".join(parts)
    # Repeated lines can make the combined version align differently
    # from either input. A retry could then insert the same lines twice.
    if extra and _edits(base, data.splitlines(keepends=True)) != edits:
        return None
    return data


def _ending(data: bytes) -> bytes | None:
    if b"\r" not in data:
        return b"\n" if b"\n" in data else None
    if b"\n" not in data:
        return b"\r"
    rest = data.replace(b"\r\n", b"")
    return b"\r\n" if b"\r" not in rest and b"\n" not in rest else None


class MergePlan(NamedTuple):
    """Two candidate saves and the common base after just the first one."""
    first: bytes
    final: bytes
    checkpoint: bytes | None = None

    @property
    def conflict(self) -> bool:
        return self.first != self.final


def _plan(base: bytes | None, disk: bytes, server: bytes, *, checkpoint: bool) -> MergePlan:
    """Keep independent edits in both versions. Only overlaps need review.

    An absent base makes every difference a clash. An empty file is a
    known base, so two different insertions at its one seam clash too.
    """
    if disk == server or disk == base:
        return MergePlan(server, server)
    if server == base:
        return MergePlan(disk, disk)
    if base is None:
        return MergePlan(server, disk)

    # A BOM or a whole-file line ending conversion travels with either
    # candidate. A file with mixed endings keeps them line by line.
    marked = disk if disk.startswith(BOM_UTF8) != base.startswith(BOM_UTF8) else server
    prefix = BOM_UTF8 if marked.startswith(BOM_UTF8) else b""
    files = [data.removeprefix(BOM_UTF8) for data in (base, disk, server)]
    ends = [_ending(data) for data in files]
    end = None
    if all(ends) and len(set(ends)) == 2:
        end = ends[1] if ends[1] != ends[0] else ends[2]
        files = [data.replace(old, end) for data, old in zip(files, ends)]
    original, local, remote = (data.splitlines(keepends=True) for data in files)
    left, right = _edits(original, local), _edits(original, remote)
    # Remove a shared edit before comparing neighbours. After a lost
    # answer this includes the disk edits the first push already wrote.
    common = set(left) & set(right)
    mine = [x for x in left if x not in common]
    theirs = [x for x in right if x not in common]
    clean = _independent(mine, theirs)
    first = _candidate(original, right, clean)
    final = first if len(clean) == len(mine) else _candidate(original, left, _independent(theirs, mine))
    if first is None or final is None:
        return MergePlan(server, disk)
    first, final = prefix + first, prefix + final
    if not checkpoint or first == final or first == server:
        return MergePlan(first, final)

    # Only these disk edits have landed after the first save. Treating
    # online-only edits as part of this base would undo them on retry.
    shared = _candidate(original, list(common), clean)
    if shared is None:
        return MergePlan(server, disk)
    if end and end != ends[1]:
        shared = shared.replace(end, ends[1])
    if disk.startswith(BOM_UTF8):
        shared = BOM_UTF8 + shared
    return MergePlan(first, final, shared)


def merge3(base: bytes | None, disk: bytes, server: bytes) -> tuple[bytes, bytes]:
    """The two conflict choices. They agree for a clean merge."""
    plan = _plan(base, disk, server, checkpoint=False)
    return plan.first, plan.final


def plan_merge(base: bytes | None, disk: bytes, server: bytes) -> MergePlan:
    """A two-save merge must offer the same choice after a restart."""
    plan = _plan(base, disk, server, checkpoint=True)
    if plan.checkpoint is not None:
        if merge3(plan.checkpoint, disk, plan.first) != (plan.first, plan.final):
            # A new alignment of repeated lines could hide the conflict.
            # Propose the original sides in one save instead.
            return MergePlan(server, disk)
    return plan
