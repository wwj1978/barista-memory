#!/bin/sh
# Container start: a one-time database import, then the command given.
#
# An add-on under a new slug gets an empty /data. A database left in
# /share/barista_import is taken over once, before the app has created its own.
set -eu

DB="${GAGGIMATE_DB:-/data/archive.db}"
SRC="${BARISTA_IMPORT_DIR:-/share/barista_import}"

log() { echo "import: $*"; }

if [ -f "$SRC/archive.db" ]; then
  if [ -e "$DB" ]; then
    log "skipped, $DB already exists; $SRC left untouched"
  else
    log "found $SRC/archive.db, copying to $DB"
    # A failure here stops the container (set -e): starting anyway would
    # create an empty database and the import would never be retried.
    mkdir -p "$(dirname "$DB")"
    # Leftovers of an interrupted attempt must not pair with this database.
    rm -f "$DB-wal" "$DB-shm" "$DB.importing"
    for suffix in -wal -shm; do
      if [ -f "$SRC/archive.db$suffix" ]; then
        cp "$SRC/archive.db$suffix" "$DB$suffix"
        log "copied archive.db$suffix"
      fi
    done
    # The database gets its name last, so $DB never exists half-copied.
    cp "$SRC/archive.db" "$DB.importing"
    mv "$DB.importing" "$DB"
    log "copied archive.db ($(wc -c < "$DB" | tr -d ' ') bytes)"

    done_dir="$SRC.done"
    # mv into an existing directory would nest the source inside it.
    if [ -e "$done_dir" ]; then done_dir="$done_dir.$(date +%Y%m%d%H%M%S)"; fi
    if mv "$SRC" "$done_dir"; then
      log "renamed $SRC to $done_dir"
    else
      log "WARNING: could not rename $SRC; the data is imported, remove it by hand"
    fi
  fi
fi

exec "$@"
