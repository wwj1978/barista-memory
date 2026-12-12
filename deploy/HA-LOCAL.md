# Deploying the local add-on to Home Assistant (PD01)

The add-on has no `image:` in `hassio/barista-memory/config.yaml`, so
Home Assistant builds it on the host from the files in
`/local_apps/barista_memory_pd01/`. Home Assistant requires `config.yaml` to sit
next to the `Dockerfile`, while the repository keeps it in
`hassio/barista-memory/`; the steps below flatten the two.

The host address is not in git. Keep it in `.env` / `CLAUDE.local.md` and
export it for the session:

```bash
export HA_SSH=hassio     # an alias in ~/.ssh/config; the SSH add-on logs in as root
```

## Short version

Commit, push, bump `version` in `hassio/barista-memory/config.yaml`, then:

```bash
scripts/deploy-ha.sh --dry-run   # what would be sent
scripts/deploy-ha.sh             # send it and update the add-on
```

It refuses an unclean or unpushed tree, sends only committed files, and
updates (or, with an unchanged version, rebuilds) the add-on. `HA_SSH`
(default `hassio`), `HA_ADDON_DIR` and `HA_ADDON_SLUG` can be set in `.env`.
The steps below are what it does, by hand.

## Every time

1. **Commit and push first.** The tree you deploy should be one you can get
   back to.

2. **Bump `version`** in `hassio/barista-memory/config.yaml`
   (`0.8.0-pd01.N`). Without a new version the add-on store shows no update.

3. **Build the layout** in a scratch directory (from the repository root):

   ```bash
   STAGE=$(mktemp -d)
   cp -R hassio/barista-memory/. "$STAGE/"
   cp -R Dockerfile run.sh package.json package-lock.json tsconfig.json \
         src web assets "$STAGE/"
   ```

   Do not copy `node_modules`, `dist`, `.git` or `test`: the Dockerfile runs
   `npm ci` and the build itself.

4. **Send it.** Old files are removed first so a deleted source file does not
   linger in the build:

   ```bash
   ssh "$HA_SSH" 'mkdir -p /local_apps/barista_memory_pd01 &&
     cd /local_apps/barista_memory_pd01 &&
     rm -rf src web assets translations'
   COPYFILE_DISABLE=1 tar -C "$STAGE" -cf - . \
     | ssh "$HA_SSH" 'tar -C /local_apps/barista_memory_pd01 -xf -'
   rm -rf "$STAGE"
   ```

   `COPYFILE_DISABLE=1` stops macOS tar from adding `._*` files.

5. **Rebuild in Home Assistant.** In the UI: Settings → Add-ons → Add-on
   store → ⋮ → *Check for updates*, then **Update** on "Barista Memory (PD01)".
   Or from the SSH session:

   ```bash
   ssh "$HA_SSH" 'ha store reload && sleep 8 && ha addons update local_barista_memory_pd01'
   ```

   If you did not change `version` (a rebuild of the same code), use
   `ha addons rebuild local_barista_memory_pd01` instead.

6. **Check the log** (Add-on → Log, or `ha addons logs local_barista_memory_pd01`).
   The first start after a build shows the `import:` lines from `run.sh`; on
   later starts they say nothing, because `/data` already has a database.

## Notes

- The archive lives in the add-on's `/data` and is part of Home Assistant's
  backups. Updating the add-on does not touch it.
- First install only: put the old `archive.db` (with `-wal` / `-shm` if they
  exist) in `/share/barista_import/` *before* the first start. `run.sh` takes
  it over once and renames the directory to `barista_import.done`.
- `scripts/deploy.sh` / `npm run deploy` is for the old Raspberry Pi service,
  not for this.
- Checked on 2026-12-12 over `ssh hassio`: in the SSH add-on the add-ons
  folder is mounted at `/local_apps` (there is no `/addons`), it is writable,
  `tar` and `ha` exist, `rsync` does not. The add-on's slug is
  `local_barista_memory_pd01`.
- Cleaned on 2026-12-12: `node_modules`, `dist` and the `"... 2"` duplicates
  left by the first hand-made copy are gone. Files the build does not need
  (`CLAUDE.md`, `docs/`, `test/`, `tools/`, ...) are still there and harmless;
  `.dockerignore` keeps `deploy`, `scripts` and `hassio` out of the image.
