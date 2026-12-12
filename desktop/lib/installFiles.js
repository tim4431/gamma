// The file list of a Windows version folder (docs/architecture.md "In-app
// updates"): resources\install-files.json, written at build time once the
// app's files are final (scripts/after-sign.cjs, after electron-builder
// edits and signs the executables) and read by an update (lib/stage.js),
// which names a freshly unpacked folder in `current` only when every file
// listed is there at its size. The list leaves itself out.

// Electron's fs reads app.asar as a folder; a version's files are checked
// as they are on the disk.
const fs = process.versions.electron ? require('original-fs') : require('fs');
const path = require('path');

const NAME = 'install-files.json';
const listPath = (root) => path.join(root, 'resources', NAME);

// → { version, files: [[relative path with '/', size], ...] } for the tree
// at `root`.
function listFiles(root, version) {
  const files = [];
  const self = path.relative(root, listPath(root));
  for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const full = path.join(entry.parentPath, entry.name);
    const rel = path.relative(root, full);
    if (rel === self) continue;
    files.push([rel.split(path.sep).join('/'), fs.statSync(full).size]);
  }
  files.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return { version, files };
}

function writeList(root, version) {
  const list = listFiles(root, version);
  fs.writeFileSync(listPath(root), JSON.stringify(list));
  return list;
}

// The list in the folder at `root`, or null when it is missing or unreadable.
function readList(root) {
  try {
    const list = JSON.parse(fs.readFileSync(listPath(root), 'utf8'));
    if (!list || typeof list.version !== 'string' || !Array.isArray(list.files) || !list.files.length) return null;
    return list;
  } catch {
    return null;
  }
}

// → null when every listed file is in `root` at its size, else what is
// wrong, in words.
async function checkFiles(root, list) {
  for (const [rel, size] of list.files) {
    if (typeof rel !== 'string' || rel.split('/').some((part) => part === '..' || part === '')) return `bad entry ${rel}`;
    let stat;
    try {
      stat = await fs.promises.stat(path.join(root, ...rel.split('/')));
    } catch {
      return `missing ${rel}`;
    }
    if (!stat.isFile() || stat.size !== size) return `${rel} is ${stat.size} bytes, not ${size}`;
  }
  return null;
}

module.exports = { NAME, listPath, listFiles, writeList, readList, checkFiles };
