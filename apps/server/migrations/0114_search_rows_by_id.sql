-- Find the search row of a device or project by rowid. The id column of an FTS5
-- table cannot be indexed, so the update and delete triggers read every search
-- row of the instance for each changed row, and deleting an organization with
-- thousands of devices ran out of time.
--
-- A table of our own holds the pairs. The rowid of "devices" or "projects" would
-- not do: their key is text, so SQLite may renumber the rows.

CREATE TABLE "devices_search_rows" (
  "search_rowid" INTEGER PRIMARY KEY,
  "device_id" TEXT NOT NULL UNIQUE
);

INSERT INTO "devices_search_rows" ("search_rowid", "device_id")
  SELECT rowid, "device_id" FROM "devices_fts";

DROP TRIGGER "devices_ai";
DROP TRIGGER "devices_au";
DROP TRIGGER "devices_ad";

CREATE TRIGGER "devices_ai" AFTER INSERT ON "devices" BEGIN
  INSERT INTO "devices_search_rows" ("device_id") VALUES (NEW."id");
  INSERT INTO "devices_fts" (rowid, "name", "identifier", "device_id", "organization_id")
    SELECT "search_rowid", NEW."name", NEW."identifier", NEW."id", NEW."organization_id"
    FROM "devices_search_rows" WHERE "device_id" = NEW."id";
END;

CREATE TRIGGER "devices_au" AFTER UPDATE OF "name", "identifier" ON "devices" BEGIN
  UPDATE "devices_fts"
    SET "name" = NEW."name", "identifier" = NEW."identifier"
    WHERE rowid = (SELECT "search_rowid" FROM "devices_search_rows" WHERE "device_id" = NEW."id");
END;

CREATE TRIGGER "devices_ad" AFTER DELETE ON "devices" BEGIN
  DELETE FROM "devices_fts"
    WHERE rowid = (SELECT "search_rowid" FROM "devices_search_rows" WHERE "device_id" = OLD."id");
  DELETE FROM "devices_search_rows" WHERE "device_id" = OLD."id";
END;

CREATE TABLE "projects_search_rows" (
  "search_rowid" INTEGER PRIMARY KEY,
  "project_id" TEXT NOT NULL UNIQUE
);

INSERT INTO "projects_search_rows" ("search_rowid", "project_id")
  SELECT rowid, "project_id" FROM "projects_fts";

DROP TRIGGER "projects_ai";
DROP TRIGGER "projects_au";
DROP TRIGGER "projects_ad";

CREATE TRIGGER "projects_ai" AFTER INSERT ON "projects" BEGIN
  INSERT INTO "projects_search_rows" ("project_id") VALUES (NEW."id");
  INSERT INTO "projects_fts" (rowid, "name", "slug", "project_id", "organization_id")
    SELECT "search_rowid", NEW."name", NEW."slug", NEW."id", NEW."organization_id"
    FROM "projects_search_rows" WHERE "project_id" = NEW."id";
END;

CREATE TRIGGER "projects_au" AFTER UPDATE OF "name", "slug" ON "projects" BEGIN
  UPDATE "projects_fts"
    SET "name" = NEW."name", "slug" = NEW."slug"
    WHERE rowid = (SELECT "search_rowid" FROM "projects_search_rows" WHERE "project_id" = NEW."id");
END;

CREATE TRIGGER "projects_ad" AFTER DELETE ON "projects" BEGIN
  DELETE FROM "projects_fts"
    WHERE rowid = (SELECT "search_rowid" FROM "projects_search_rows" WHERE "project_id" = OLD."id");
  DELETE FROM "projects_search_rows" WHERE "project_id" = OLD."id";
END;
