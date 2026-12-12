// Who made a block and who drew a stroke, as the app writes and names them
// (docs/dev/block_centric.md "Who made a block", docs/dev/handwriting.md
// "Who drew a stroke"). The server writes a block's `properties.made`
// ({by, at}); a stroke's `by` is written here, on the strokes this tab
// makes, under the name this tab writes as (setWriter), and the server
// checks every claim (gamma/authorship.py). A name is a username, or
// "link:<name>" for a share link's visitor.
import { fmtDate, t, tn } from "../shared/i18n/i18n.js";

const LINK = "link:"; // gamma/auth.py LINK_ACTOR_PREFIX

// The name this tab's writes are credited to (gamma/authorship.py
// writer_name): the account's username, in a clone it owns the origin's
// name for it (the workspace's `author`), a link visitor's
// "link:<name>"; "" until App knows, and then nothing is stamped.
let writer = "";
export const setWriter = (name) => { writer = String(name || ""); };
export const linkWriter = (name) => (name ? LINK + name : "");

// A stroke this tab draws, with who drew it.
export const stamped = (stroke) => (writer ? { ...stroke, by: writer } : stroke);
// What a copy of strokes carries (ink.js cloneStrokes): a copy is a new
// stroke, drawn by whoever copied it, when they did.
export const copyStamp = () => ({ by: writer || null, t0: Date.now() });

// A name as a label shows it: "you", "alice", "Sam (via link)", and
// "Unknown" for none (a stroke drawn before strokes had authors).
export function authorName(by) {
  if (typeof by !== "string" || !by) return t("Unknown");
  if (by === writer) return t("you");
  return by.startsWith(LINK) ? t("{name} (via link)", { name: by.slice(LINK.length) }) : by;
}

// Names in one phrase: "alice", "alice and bob", "alice, bob and carol";
// `open` leaves the last "and" to the sentence ("alice, Codex" before its
// "and you").
export const listed = (names, open) => (names.length < 2 ? names[0] || ""
  : names.length === 2 && !open ? t("{first} and {second}", { first: names[0], second: names[1] })
    : t("{first}, {rest}", { first: names[0], rest: listed(names.slice(1), open) }));

// How many of `strokes` each author drew, most first, Unknown last:
// [{by, n}], `by` null for Unknown.
export function strokeAuthors(strokes) {
  const counts = new Map();
  for (const s of strokes || []) {
    const by = typeof s?.by === "string" && s.by ? s.by : null;
    counts.set(by, (counts.get(by) || 0) + 1);
  }
  return [...counts].map(([by, n]) => ({ by, n })).sort((a, b) => (a.by === null) - (b.by === null) || b.n - a.n);
}

// The names of `strokes`' authors in one phrase: all of them up to
// MAX_NAMED + 1, past that MAX_NAMED and "{n} others" after them (never
// "1 other", which takes a name's room).
const MAX_NAMED = 3;
export function drawnBy(strokes) {
  const names = strokeAuthors(strokes).map((a) => authorName(a.by));
  if (names.length <= MAX_NAMED + 1) return listed(names);
  const rest = names.length - MAX_NAMED;
  return listed([...names.slice(0, MAX_NAMED), tn("{n} other", "{n} others", rest)]);
}

// The line under the ink selection menu (InkLayer.jsx): one stroke's author
// and when it was drawn ("Drawn by alice · Dec 3, 2026, 14:05"; the device's
// clock, its `t0`), several strokes' authors ("Drawn by alice, you and
// Unknown").
export function strokesByline(strokes) {
  if ((strokes || []).length !== 1) return t("Drawn by {names}", { names: drawnBy(strokes) });
  const [s] = strokes, name = authorName(s.by);
  if (!Number.isFinite(s.t0)) return t("Drawn by {name}", { name });
  return t("Drawn by {name} · {when}", { name, when: fmtDate(new Date(s.t0), { dateStyle: "medium", timeStyle: "short" }) });
}
