import os
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import backup_clc as backup


class Recovery(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.dest = root / 'points'
        self.server = root / backup.SERVER
        self.ledger = root / backup.LEDGER
        self.secret = root / 'test.key'
        self.secret.write_text('synthetic')
        for path in (self.server, self.ledger):
            db = sqlite3.connect(path)
            for name in backup.REQUIRED[path.name]:
                db.execute(f'CREATE TABLE {name}(id INTEGER PRIMARY KEY)')
            db.close()

    def run_backup(self):
        return backup.capture(self.server, self.ledger, self.dest, {'key': self.secret})

    def points(self):
        return sorted(self.dest.glob('clc-*'))

    def test_verified_newest_three_include_wal(self):
        db = sqlite3.connect(self.ledger)
        self.addCleanup(db.close)
        db.execute('PRAGMA journal_mode=WAL')
        db.execute('INSERT INTO passes VALUES (1)')
        db.commit()
        first = self.run_backup()
        os.utime(first, (1, 1))
        next_two = [self.run_backup(), self.run_backup()]
        self.assertTrue(first.exists())
        new = self.run_backup()
        self.assertEqual(self.points(), next_two + [new])
        self.assertEqual((new / 'key').stat().st_mode & 0o777, 0o600)
        recovery = sqlite3.connect(new / backup.LEDGER)
        self.addCleanup(recovery.close)
        self.assertEqual(recovery.execute('SELECT * FROM passes').fetchall(), [(1,)])

    def test_incomplete_source_and_invalid_database_never_rotate(self):
        before = [self.run_backup() for _ in range(3)]
        with self.assertRaises(ValueError):
            backup.capture(self.server, self.ledger, self.dest, {})
        self.server.write_bytes(b'broken')
        with self.assertRaises(sqlite3.DatabaseError):
            self.run_backup()
        self.assertEqual(self.points(), before)
        for point in before:
            backup.check(point)

    def test_unmanaged_content_and_symlinks_protected(self):
        point = self.run_backup()
        unmanaged = self.dest / 'clc-previous'
        unmanaged.mkdir()
        (point / 'user-file').write_text('keep')
        with self.assertRaises(ValueError):
            self.run_backup()
        (point / 'user-file').unlink()
        (point / 'key').unlink()
        (point / 'key').symlink_to(self.secret)
        with self.assertRaises(ValueError):
            self.run_backup()
        self.assertTrue(unmanaged.is_dir())
        self.assertTrue(self.secret.exists())

    def test_integrity_failures_preserve_prior(self):
        before = [self.run_backup() for _ in range(3)]
        with patch.object(backup, 'sync', side_effect=OSError('test disk full')):
            with self.assertRaises(OSError):
                self.run_backup()
        self.assertEqual(self.points(), before)
        (before[0] / 'key').write_bytes(b'changed')
        with self.assertRaises(ValueError):
            self.run_backup()
        self.assertEqual(self.points(), before)
