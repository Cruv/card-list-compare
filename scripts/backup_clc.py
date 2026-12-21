"""Keep three verified CLC recovery points. Run as the owner, outside the container."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import stat
import tempfile
from contextlib import closing
from datetime import datetime, timezone

KEEP = 3
POINT = re.compile(r'clc-\d{8}T\d{12}Z')
NAME = re.compile(r'[A-Za-z0-9_.-]+')
SERVER = 'cardlistcompare.db'
LEDGER = 'station.sqlite3'
REQUIRED = {
    SERVER: {'tracked_decks', 'deck_snapshots', 'print_jobs', 'users'},
    LEDGER: {'jobs', 'passes', 'pass_attempts', 'events'},
}


def regular(path):
    if not stat.S_ISREG(path.lstat().st_mode):
        raise ValueError('Expected a regular file')
    return path


def sync(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def digest(path):
    with regular(path).open('rb') as stream:
        result = hashlib.sha256()
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            result.update(chunk)
        return result.hexdigest()


def validate_db(path):
    uri = regular(path).absolute().as_uri() + '?mode=ro&immutable=1'
    with closing(sqlite3.connect(uri, uri=True)) as db:
        db.execute('PRAGMA temp_store=MEMORY')
        tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if (not REQUIRED[path.name].issubset(tables)
                or db.execute('PRAGMA integrity_check').fetchall() != [('ok',)]
                or db.execute('PRAGMA foreign_key_check').fetchone() is not None):
            raise ValueError('Recovery database failed verification')


def check(point):
    if not stat.S_ISDIR(point.lstat().st_mode):
        raise ValueError('Expected an owned recovery directory')
    manifest = json.loads(regular(point / 'checksums.json').read_text())
    if (manifest.get('format') != 'clc-recovery-v1' or manifest.get('point') != point.name
            or set(manifest['files']) | {'checksums.json'} != {p.name for p in point.iterdir()}
            or not set(REQUIRED).issubset(manifest['files'])):
        raise ValueError('Unexpected recovery point contents')
    for name, expected in manifest['files'].items():
        if not NAME.fullmatch(name) or digest(point / name) != expected:
            raise ValueError('Recovery file checksum mismatch')
    for name in REQUIRED:
        validate_db(point / name)
    return manifest


def capture(database, station, directory, extras):
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = directory.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError('Use a private backup directory owned by the current user')
    with os.fdopen(
            os.open(directory / '.lock', os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600), 'r+b') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        points = sorted(p for p in directory.iterdir() if POINT.fullmatch(p.name))
        prior = {p: check(p) for p in points}
        dest = directory / datetime.now(timezone.utc).strftime('clc-%Y%m%dT%H%M%S%fZ')
        if points and dest <= points[-1]:
            raise ValueError('Check system clock before rotating')
        with tempfile.TemporaryDirectory(dir=directory, prefix='.capture-') as root:
            stage = Path(root) / dest.name
            stage.mkdir(mode=0o700)
            # The sql.js writer publishes by atomic rename. Pin the opened inode.
            with regular(database).open('rb') as src, (stage / SERVER).open('xb') as out:
                shutil.copyfileobj(src, out)
            # Include committed WAL pages without pausing the native worker.
            uri = regular(station).absolute().as_uri() + '?mode=ro'
            scratch = Path(root) / LEDGER
            with closing(sqlite3.connect(uri, uri=True)) as src, closing(sqlite3.connect(scratch)) as out:
                src.backup(out)
                if out.execute('PRAGMA journal_mode=DELETE').fetchone() != ('delete',):
                    raise ValueError('Native ledger snapshot is not standalone')
            # Some SQLite builds leave a redundant shared-memory file on close.
            scratch.rename(stage / LEDGER)
            for key, source in extras.items():
                if not NAME.fullmatch(key) or key in {'.', '..', 'checksums.json', SERVER, LEDGER}:
                    raise ValueError('Invalid configuration name')
                with regular(source).open('rb') as src, (stage / key).open('xb') as out:
                    shutil.copyfileobj(src, out)
            files = {name: digest(stage / name) for name in [*REQUIRED, *extras]}
            manifest = {'format': 'clc-recovery-v1', 'point': dest.name, 'files': files}
            if any(not set(record['files']).issubset(files) for record in prior.values()):
                raise ValueError('Missing a previously protected configuration file')
            (stage / 'checksums.json').write_text(json.dumps(manifest, sort_keys=True) + '\n')
            for file in stage.iterdir():
                file.chmod(0o600)
                sync(file)
            sync(stage)
            check(stage)
            stage.rename(dest)
            sync(directory)
        if check(dest) != manifest:
            raise ValueError('Published recovery point changed')
        for old in (points + [dest])[:-KEEP]:
            if check(old) != prior[old]:
                raise ValueError('Old recovery point changed')
            old.rename(directory / ('.retired-' + old.name))
            sync(directory)
            shutil.rmtree(directory / ('.retired-' + old.name))
        sync(directory)
        return dest


if __name__ == '__main__':
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    for flag in ('database', 'station', 'directory'):
        parser.add_argument('--' + flag, type=Path, required=True)
    parser.add_argument('--include', action='append', default=[], metavar='NAME=PATH')
    args = parser.parse_args()
    inputs = {k: Path(v) for k, v in (s.split('=', 1) for s in args.include)}
    if len(inputs) != len(args.include):
        parser.error('Duplicate configuration name')
    print(capture(args.database, args.station, args.directory, inputs).name)
