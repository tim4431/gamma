-- The register of extensions: what /extensions/ shows and every Gamma server
-- reads (docs/extensions/standard.md "The directory"). The statements that
-- fill it come from tools/extension_directory.py.
--
-- The register only grows, since a server keeps every release it has seen and
-- refuses a directory without one. The triggers hold that for every writer.
-- INSERT OR REPLACE fires none for the row it takes away, so the two with
-- _once look at the new one. AFTER, since an INSERT that becomes an UPDATE has
-- a BEFORE. A REPLACE can name the hidden rowid of a release too.

CREATE TABLE extensions (
  id TEXT NOT NULL PRIMARY KEY CHECK (id GLOB '[a-z]*' AND id NOT GLOB '*[^a-z0-9.-]*'),
  repository TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (repository GLOB 'https://github.com/?*/?*'),
  official INTEGER NOT NULL DEFAULT 0 CHECK (official IN (0, 1)),
  withdrawn TEXT,   -- the reason, '' once it is listed again
  stars INTEGER,
  updated TEXT      -- the last push
);

-- An extension without a release is not published yet.
CREATE TABLE releases (
  extension TEXT NOT NULL REFERENCES extensions (id),
  version TEXT NOT NULL CHECK (version GLOB '[0-9]*.[0-9]*.[0-9]*' AND version NOT GLOB '*[^0-9.]*'),
  api TEXT NOT NULL CHECK (json_valid(api)),   -- apiVersion, a number or a string
  sha TEXT NOT NULL CHECK (length(sha) = 40 AND sha NOT GLOB '*[^0-9a-f]*'),
  manifest TEXT NOT NULL CHECK (json_valid(manifest)),
  source TEXT NOT NULL,   -- where the approval is: the issue, or the workflow's run
  listed TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (extension, version)
);

CREATE TRIGGER extensions_stay BEFORE DELETE ON extensions
BEGIN SELECT RAISE(ABORT, 'an extension stays in the register, withdraw it instead'); END;

CREATE TRIGGER extensions_keep BEFORE UPDATE ON extensions
WHEN NEW.id <> OLD.id OR NEW.repository <> OLD.repository OR NEW.official < OLD.official
  OR (OLD.withdrawn IS NOT NULL AND NEW.withdrawn IS NULL)
BEGIN SELECT RAISE(ABORT, 'an extension keeps its id, its repository, being official and its withdrawn field'); END;

CREATE TRIGGER releases_stay BEFORE DELETE ON releases
BEGIN SELECT RAISE(ABORT, 'a release stays in the register'); END;

CREATE TRIGGER releases_keep BEFORE UPDATE ON releases
BEGIN SELECT RAISE(ABORT, 'a release never changes, list a newer version'); END;

CREATE TRIGGER extensions_once AFTER INSERT ON extensions
WHEN EXISTS (SELECT 1 FROM releases WHERE extension = NEW.id)
BEGIN SELECT RAISE(ABORT, 'an extension is never replaced'); END;

CREATE TRIGGER releases_once BEFORE INSERT ON releases
WHEN EXISTS (SELECT 1 FROM releases WHERE rowid = NEW.rowid OR (extension = NEW.extension AND version = NEW.version))
BEGIN SELECT RAISE(ABORT, 'this version is already listed, and a release never changes'); END;

-- What the register is as a whole. `revision` is another value after every
-- change, so the Worker knows its copy by one row. Random and no counter:
-- that would count up to a used number again after the database was taken
-- back to an earlier state.
CREATE TABLE register (
  one INTEGER PRIMARY KEY CHECK (one = 1),
  revision TEXT NOT NULL,
  filled TEXT   -- when it took over what was published before it (database.mjs)
);
INSERT INTO register (one, revision) VALUES (1, lower(hex(randomblob(8))));

CREATE TRIGGER extensions_added AFTER INSERT ON extensions
BEGIN UPDATE register SET revision = lower(hex(randomblob(8))); END;

CREATE TRIGGER extensions_changed AFTER UPDATE ON extensions
BEGIN UPDATE register SET revision = lower(hex(randomblob(8))); END;

CREATE TRIGGER releases_added AFTER INSERT ON releases
BEGIN UPDATE register SET revision = lower(hex(randomblob(8))); END;
