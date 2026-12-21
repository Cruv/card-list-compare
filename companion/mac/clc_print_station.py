#!/usr/bin/env python3
"""Native CLC print station. Python 3.9+, standard library, fixed CUPS commands."""

import argparse
import contextlib
import datetime
import fcntl
import hashlib
import json
import os
from pathlib import Path
import plistlib
import pwd
import re
import shutil
import sqlite3
import stat
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

from clc_station_alerts import RefeedAlerts, validate_alert_config
from clc_printer_health import parse_printer_health, printer_attributes, stale_paper_status


HERE = Path(__file__).resolve().parent
COMPANION_VERSION = "2.65.0"
# launchd owns this socket while idle cupsd is stopped. A TCP-only request to
# localhost cannot wake the service; the fixed socket also ignores shell hosts.
LOCAL_CUPS_SERVER = "/private/var/run/cupsd"
LOCAL_CUPS_PPD_DIR = "/private/etc/cups/ppd"
MAX_DRIVER_PPD_BYTES = 8 * 1024 * 1024
MAX_JOB_ARTIFACTS = 43
PDF_RETENTION_DAYS = 1
ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,95}\Z")
SHA256 = re.compile(r"[0-9a-fA-F]{64}\Z")
OPTION = re.compile(r"[A-Za-z][A-Za-z0-9_-]{0,63}\Z")
VALUE = re.compile(r"[A-Za-z0-9_.:/+-]{1,100}\Z")
FIXED_OPTIONS = {"media": "Letter", "sides": "one-sided", "number-up": "1",
                 "print-scaling": "none", "fit-to-page": "false", "orientation-requested": "4"}
LETTER_RECIPE = "household-letter-v6"
A4_RECIPE = "household-a4-v5"
CROWNED_RECIPE = "household-crowned-a4-v2"
CROWNED_PRESET = "crowned-a4"
CROWNED_PORTRAIT_SIX_RECIPE = "household-crowned-a4-portrait-six-v1"
CROWNED_PORTRAIT_SIX_PRESET = "crowned-a4-portrait-six"
CROWNED_LANDSCAPE_V1_RECIPE = "household-crowned-a4-landscape-v1"
CROWNED_LANDSCAPE_RECIPE = "household-crowned-a4-landscape-v2"
CROWNED_LANDSCAPE_PRESET = "crowned-a4-landscape"
CROWNED_PRESETS = {CROWNED_PRESET: CROWNED_RECIPE, CROWNED_LANDSCAPE_PRESET: CROWNED_LANDSCAPE_RECIPE,
                   CROWNED_PORTRAIT_SIX_PRESET: CROWNED_PORTRAIT_SIX_RECIPE}
CROWNED_RECIPES = {recipe: preset for preset, recipe in CROWNED_PRESETS.items()}
CROWNED_RECIPES[CROWNED_LANDSCAPE_V1_RECIPE] = CROWNED_LANDSCAPE_PRESET
PAPER_RECIPES = {"letter": LETTER_RECIPE, "a4": A4_RECIPE}
RECIPE_PAPER = {LETTER_RECIPE: "letter", A4_RECIPE: "a4", **dict.fromkeys(CROWNED_RECIPES, "a4")}
CROWNED_DRIVER_OPTIONS = {
    "PageSize": "A4", "EPIJ_Size": "1", "EPIJ_PSrc": "2", "EPIJ_FdSo": "0",
    "EPIJ_PGEx": "1", "EPIJ_RmMg": "0", "EPIJ_DbSidBin": "0",
}
CROWNED_BIDIRECTIONAL_OFF_OPTIONS = {**CROWNED_DRIVER_OPTIONS, "EPIJ_OPT_Bi_D": "0"}
CROWNED_TICKET_FIELDS = {"media", "sides", "orientation-requested", *CROWNED_BIDIRECTIONAL_OFF_OPTIONS}
JOB_IDENTITY_FIELDS = ("id", "manifestSha256", "claimToken", "workflow", "recipeId", "sheetPacking")
RESERVED_OPTIONS = set(FIXED_OPTIONS) | {"copies", "page-ranges", "page-set", "outputorder",
                                       "job-name", "job-hold-until", "job-sheets", "landscape", "job-error-policy", "job-cancel-after"}
TERMINAL = {"completed", "failed", "canceled"}
PASS_TERMINAL = {"completed", "canceled"}
DEFERRED_WORKFLOW = "deferred-backs-v1"
DOUBLE_FACED_FIRST = "double-faced-first"


class StationError(Exception):
    pass


def checked_id(value, label):
    if not isinstance(value, str) or not ID.fullmatch(value):
        raise StationError("Invalid " + label)
    return value


def clearance_id(job):
    if job.get("cancelRequested"):
        key = job.get("cancelRequestId")
        return "cancel:" + key if isinstance(key, str) and ID.fullmatch(key) else None
    key = (job.get("backRequest") or {}).get("id")
    return "back:" + key if isinstance(key, str) and ID.fullmatch(key) else None


def private_file(path):
    path = Path(path).expanduser()
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise StationError("File must be owned by this user, regular, and mode 600: " + str(path))
    return path


def private_directory(path):
    path = Path(path).expanduser().absolute()
    path.mkdir(parents=True, exist_ok=True, mode=0o700)
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise StationError("State directory must be owned by this user and mode 700: " + str(path))
    return path


def load_config(path):
    with private_file(path).open() as stream:
        config = json.load(stream)
    for flag in ("allow_http", "recipe_verified", "duplex_verified", "a4_enabled", "a4_recipe_verified", "a4_duplex_verified",
                 "crowned_a4_enabled", "crowned_a4_recipe_verified", "crowned_a4_duplex_verified",
                 "crowned_a4_portrait_six_enabled", "crowned_a4_portrait_six_recipe_verified", "crowned_a4_portrait_six_duplex_verified",
                 "crowned_a4_landscape_enabled", "crowned_a4_landscape_recipe_verified", "crowned_a4_landscape_duplex_verified",
                 "crowned_a4_landscape_centered_recipe_verified", "crowned_a4_landscape_centered_duplex_verified",
                 "allow_unverified_printing", "refeed_notifications", "refeed_sound"):
        if type(config.get(flag, False)) is not bool:
            raise StationError(flag + " must be the JSON boolean true or false")
    config.setdefault("allow_unverified_printing", False)
    try:
        validate_alert_config(config)
    except ValueError as error:
        raise StationError(str(error)) from error
    checked_id(config.get("queue"), "CUPS queue")
    url = urllib.parse.urlsplit(config.get("server_url", ""))
    if (url.scheme not in {"https", "http"} or not url.hostname or url.username or url.password
            or url.query or url.fragment or url.path not in {"", "/"}):
        raise StationError("server_url must be an HTTP(S) origin without credentials or a path")
    if url.scheme == "http" and url.hostname not in {"localhost", "127.0.0.1", "::1"} and not config.get("allow_http"):
        raise StationError("Use HTTPS; allow_http must be explicitly enabled for a trusted LAN")
    config["server_url"] = config["server_url"].rstrip("/")
    with private_file(config["station_token_file"]).open() as stream:
        token = stream.read().strip()
    if len(token) < 32 or any(c.isspace() for c in token):
        raise StationError("Station token must contain at least 32 characters and no whitespace")
    config["token"] = token
    recipes = config.get("approved_recipe_ids", [])
    if not isinstance(recipes, list) or not recipes:
        raise StationError("approved_recipe_ids must list at least one locally approved recipe")
    for recipe in recipes:
        checked_id(recipe, "recipe ID")
    if any(recipe in {A4_RECIPE, *CROWNED_RECIPES} for recipe in recipes):
        raise StationError("Use the local A4 preset opt-ins to approve these recipes without authorizing them in older companions")
    stock = config.setdefault("loaded_paper_size", "letter")
    if not isinstance(stock, str) or stock not in PAPER_RECIPES:
        raise StationError("loaded_paper_size must be letter or a4")
    preset = config.get("loaded_print_preset")
    if preset is not None and (not isinstance(preset, str) or preset not in CROWNED_PRESETS or stock != "a4"):
        raise StationError("loaded_print_preset must be an approved Crowned preset with A4 paper")
    if loaded_recipe(config) not in paper_capabilities(config)["supportedRecipeIds"]:
        raise StationError("The loaded paper recipe must be locally approved")
    options = config.setdefault("driver_options", {})
    if not isinstance(options, dict):
        raise StationError("driver_options must be a local option/value object")
    for key, value in options.items():
        if not OPTION.fullmatch(key) or not isinstance(value, str) or not VALUE.fullmatch(value):
            raise StationError("Invalid local CUPS option/value")
        if key.lower() in {x.lower() for x in RESERVED_OPTIONS}:
            raise StationError("The companion controls option " + key)
        if key.lower() == "pagesize" and value != "Letter":
            raise StationError("Keep the original driver PageSize=Letter; set loaded_paper_size to select the paper")
    for field in ("ordinary_output_order", "dfc_front_output_order", "dfc_back_output_order"):
        config.setdefault(field, "reverse")
        if config[field] not in {"normal", "reverse"}:
            raise StationError(field + " must be normal or reverse")
    config.setdefault("poll_seconds", 5)
    config.setdefault("max_pdf_bytes", 1024 * 1024 * 1024)
    config.setdefault("max_job_bytes", 2 * 1024 * 1024 * 1024)
    config.setdefault("retention_days", PDF_RETENTION_DAYS)
    if not 2 <= config["poll_seconds"] <= 60:
        raise StationError("poll_seconds must be between 2 and 60")
    for name in ("max_pdf_bytes", "max_job_bytes"):
        if type(config[name]) is not int or not 1024 <= config[name] <= 2 * 1024**3:
            raise StationError(name + " must be a bounded positive byte count (at most 2 GiB)")
    if type(config["retention_days"]) is not int or not 1 <= config["retention_days"] <= 90:
        raise StationError("retention_days must be between 1 and 90")
    return config


def paper_capabilities(config):
    recipes = [LETTER_RECIPE] if LETTER_RECIPE in config["approved_recipe_ids"] else []
    if config.get("a4_enabled") is True:
        recipes.append(A4_RECIPE)
    if config.get("crowned_a4_enabled") is True:
        recipes.append(CROWNED_RECIPE)
    if config.get("crowned_a4_landscape_enabled") is True:
        recipes.extend((CROWNED_LANDSCAPE_RECIPE, CROWNED_LANDSCAPE_V1_RECIPE))
    if config.get("crowned_a4_portrait_six_enabled") is True:
        recipes.append(CROWNED_PORTRAIT_SIX_RECIPE)
    preset = config.get("loaded_print_preset")
    return {"loadedPaperSize": config.get("loaded_paper_size", "letter"),
            "supportedRecipeIds": recipes,
            **({"loadedPrintPreset": preset} if preset in CROWNED_PRESETS else {})}


def loaded_recipe(config):
    stock = config.get("loaded_paper_size", "letter")
    if stock == "a4":
        return CROWNED_PRESETS.get(config.get("loaded_print_preset"), A4_RECIPE)
    return PAPER_RECIPES[stock]


def recipe_proof(config, recipe_id, *, duplex=False):
    flag = "duplex_verified" if duplex else "recipe_verified"
    prefix = {A4_RECIPE: "a4_", CROWNED_RECIPE: "crowned_a4_",
              CROWNED_PORTRAIT_SIX_RECIPE: "crowned_a4_portrait_six_",
              CROWNED_LANDSCAPE_V1_RECIPE: "crowned_a4_landscape_",
              CROWNED_LANDSCAPE_RECIPE: "crowned_a4_landscape_centered_"}.get(recipe_id, "")
    return config.get(prefix + flag) is True


def require_loaded_paper(config, recipe_id):
    current = loaded_recipe(config)
    legacy_landscape = recipe_id == CROWNED_LANDSCAPE_V1_RECIPE and current == CROWNED_LANDSCAPE_RECIPE
    if recipe_id != current and not legacy_landscape:
        name = {LETTER_RECIPE: "US Letter", A4_RECIPE: "A4", CROWNED_RECIPE: "Crowned A4 Portrait 3×3",
                CROWNED_PORTRAIT_SIX_RECIPE: "Crowned A4 Portrait 3×2",
                CROWNED_LANDSCAPE_V1_RECIPE: "Crowned A4 Landscape 2×4",
                CROWNED_LANDSCAPE_RECIPE: "Crowned A4 Landscape 2×4"}.get(recipe_id, "a supported paper size")
        raise StationError("This batch requires " + name + ". Match the rear feeder and Mac paper setting before continuing.")


def require_recipe_proof(config, recipe_id, artifact):
    if config.get("allow_unverified_printing") is True:
        return
    if not recipe_proof(config, recipe_id):
        raise StationError("The local printer/color recipe has not been physically verified")
    if artifact["kind"] == "dfc" and not recipe_proof(config, recipe_id, duplex=True):
        raise StationError("The local DFC page order and refeed orientation have not been physically verified")


def fixed_options(config, recipe_id):
    if recipe_id == LETTER_RECIPE:
        return FIXED_OPTIONS  # Preserve the historic Letter options and ledger hash.
    if recipe_id == A4_RECIPE:
        options = {**FIXED_OPTIONS, "media": "A4", "PageSize": "A4"}
        # The ET-8550's captured Epson profile also defines its vendor paper size.
        options.update({key: "1" for key in config["driver_options"] if key.lower() == "epij_size"})
        return options
    if recipe_id in CROWNED_RECIPES:
        # Epson standard page mode avoids borderless expansion. The legacy
        # landscape PDF was composed inside a portrait A4 page.
        driver = CROWNED_DRIVER_OPTIONS if recipe_id == CROWNED_RECIPE else CROWNED_BIDIRECTIONAL_OFF_OPTIONS
        return {**FIXED_OPTIONS, "media": "A4", "orientation-requested": "4" if recipe_id == CROWNED_LANDSCAPE_RECIPE else "3", **driver}
    raise StationError("Unsupported paper recipe")


def recipe_fingerprint(config, recipe_id=LETTER_RECIPE):
    fields = ["queue", "driver_options", "ordinary_output_order", "dfc_front_output_order",
              "dfc_back_output_order"]
    recipe = {key: config.get(key) for key in fields}
    recipe["fixed_options"] = fixed_options(config, recipe_id)
    if recipe_id == CROWNED_PORTRAIT_SIX_RECIPE:
        # The two portrait layouts share a ticket but need independent cutting proof.
        recipe["recipe_id"] = recipe_id
    return hashlib.sha256(json.dumps(recipe, sort_keys=True).encode()).hexdigest()


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise StationError("Redirect refused; station credentials stay on the configured CLC origin")


class Client:
    def __init__(self, config, opener=None):
        self.config = config
        self.opener = opener or urllib.request.build_opener(NoRedirect())

    def url(self, path):
        url = urllib.parse.urljoin(self.config["server_url"] + "/", path)
        parsed, origin = urllib.parse.urlsplit(url), urllib.parse.urlsplit(self.config["server_url"])
        if ((parsed.scheme, parsed.netloc) != (origin.scheme, origin.netloc)
                or parsed.username or parsed.password or parsed.fragment):
            raise StationError("Artifact/API URL is outside the configured CLC origin")
        return url

    def open(self, path, body=None):
        headers = {"Authorization": "Bearer " + self.config["token"], "Accept": "application/json"}
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
        request = urllib.request.Request(self.url(path), data=data, headers=headers)
        try:
            return self.opener.open(request, timeout=30)
        except urllib.error.HTTPError as error:
            raise StationError("CLC returned HTTP " + str(error.code)) from None
        except urllib.error.URLError as error:
            raise StationError("CLC connection failed: " + str(error.reason)) from None

    def json(self, path, body=None):
        with self.open(path, body) as response:
            content = response.read(2 * 1024 * 1024 + 1)
        if len(content) > 2 * 1024 * 1024:
            raise StationError("CLC JSON response exceeds the limit")
        result = json.loads(content)
        if not isinstance(result, dict):
            raise StationError("Unexpected CLC JSON response")
        return result

    def claim(self):
        return self.json("/api/print-station/claim", {"maxArtifacts": MAX_JOB_ARTIFACTS, "deferredBacks": True, "printRecovery": True,
                                                     "mixedPrintSheets": True,
                                                     **paper_capabilities(self.config)}).get("job")

    def management_heartbeat(self, status):
        return self.json("/api/print-station/heartbeat", status)

    def get_job(self, job_id):
        return self.json("/api/print-station/jobs/" + checked_id(job_id, "job ID")).get("job")

    def report(self, job, event):
        return self.json("/api/print-station/jobs/" + job["id"] + "/report", event)

    def download(self, artifact, target, heartbeat=lambda: None):
        expected = artifact["sha256"].lower()
        if target.exists() and digest_file(target) == expected:
            return target
        temp = None
        try:
            with self.open(artifact["downloadUrl"]) as response:
                content_type = response.headers.get("Content-Type", "").split(";")[0].strip()
                if content_type not in {"application/pdf", "application/octet-stream"}:
                    raise StationError("Artifact response is not a PDF")
                with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as output:
                    temp = Path(output.name)
                    sha, size, prefix, last_beat = hashlib.sha256(), 0, b"", time.monotonic()
                    while True:
                        block = response.read(256 * 1024)
                        if not block:
                            break
                        if not prefix:
                            prefix = block[:5]
                        size += len(block)
                        if size > self.config["max_pdf_bytes"] or size > artifact["size"]:
                            raise StationError("PDF exceeds its declared size or the local size limit")
                        output.write(block)
                        sha.update(block)
                        if time.monotonic() - last_beat > 10:
                            heartbeat()
                            last_beat = time.monotonic()
                    output.flush()
                    os.fsync(output.fileno())
            if prefix != b"%PDF-" or size != artifact["size"] or sha.hexdigest() != expected:
                raise StationError("PDF checksum, signature or size does not match the immutable artifact")
            os.replace(temp, target)
            fsync_directory(target.parent)
            return target
        finally:
            if temp and temp.exists():
                temp.unlink()


def digest_file(path):
    sha = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(256 * 1024), b""):
            sha.update(block)
    return sha.hexdigest()


def fsync_directory(path):
    descriptor = os.open(str(path), os.O_RDONLY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


class Ledger:
    def __init__(self, directory):
        self.directory = private_directory(directory)
        self.db = sqlite3.connect(str(self.directory / "station.sqlite3"))
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA synchronous=FULL")
        self.db.executescript("""
          CREATE TABLE IF NOT EXISTS jobs (
            id TEXT PRIMARY KEY, payload TEXT NOT NULL, recipe_hash TEXT NOT NULL,
            state TEXT NOT NULL DEFAULT 'active', detail TEXT, updated REAL NOT NULL);
          CREATE TABLE IF NOT EXISTS passes (
            job_id TEXT NOT NULL, artifact_id TEXT NOT NULL, phase TEXT NOT NULL,
            state TEXT NOT NULL, title TEXT NOT NULL, spooler_id TEXT, detail TEXT,
            resume_requested INTEGER NOT NULL DEFAULT 0, cups_started INTEGER,
            PRIMARY KEY(job_id, artifact_id, phase));
          CREATE TABLE IF NOT EXISTS events (
            event_key TEXT PRIMARY KEY, payload TEXT NOT NULL, reply TEXT);
          CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS pass_attempts (
            job_id TEXT NOT NULL, artifact_id TEXT NOT NULL, phase TEXT NOT NULL,
            attempt_id TEXT NOT NULL, receipt TEXT NOT NULL,
            PRIMARY KEY(job_id,artifact_id,phase,attempt_id));
        """)
        if "cups_started" not in {row[1] for row in self.db.execute("PRAGMA table_info(passes)")}:
            # Older ambiguous passes have no proof that CUPS was never called.
            self.write("ALTER TABLE passes ADD COLUMN cups_started INTEGER")
        for name, definition in (("attempt_id", "TEXT"), ("pages_json", "TEXT")):
            if name not in {row[1] for row in self.db.execute("PRAGMA table_info(passes)")}:
                self.write("ALTER TABLE passes ADD COLUMN " + name + " " + definition)
        os.chmod(self.directory / "station.sqlite3", 0o600)

    @contextlib.contextmanager
    def worker_lock(self):
        with (self.directory / "worker.lock").open("a") as lock:
            try:
                fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise StationError("Another station worker is already running") from None
            try:
                yield
            finally:
                fcntl.flock(lock.fileno(), fcntl.LOCK_UN)

    def write(self, sql, args=()):
        with self.db:
            self.db.execute(sql, args)

    def current(self):
        return self.db.execute("""SELECT * FROM jobs j WHERE state NOT IN ('completed','failed','canceled','backs_pending')
            OR (state='backs_pending' AND EXISTS (SELECT 1 FROM passes p WHERE p.job_id=j.id
                AND p.state IN ('intent','submitting','submitted','uncertain','failed')))
            ORDER BY updated LIMIT 1""").fetchone()

    def passes(self, job_id):
        return self.db.execute("SELECT * FROM passes WHERE job_id=? ORDER BY rowid", (job_id,)).fetchall()

    def pending(self, job):
        """Choose physical work without letting a saved back block later fronts."""
        entries = [entry for entry in self.passes(job["id"]) if entry["state"] not in PASS_TERMINAL]
        active = next((entry for entry in entries if entry["state"] != "pending"), None)
        if active is not None or job.get("workflow") != DEFERRED_WORKFLOW:
            return active or next(iter(entries), None)
        selected = (job.get("backRequest") or {}).get("artifactId")
        if selected:
            return next((entry for entry in entries if entry["phase"] == "backs" and entry["artifact_id"] == selected), None)
        return next((entry for entry in entries if entry["phase"] == "fronts"), None)

    def set_pass(self, entry, state, detail=None, spooler_id=None):
        self.write("UPDATE passes SET state=?,detail=?,spooler_id=COALESCE(?,spooler_id) WHERE job_id=? AND artifact_id=? AND phase=?",
                   (state, detail, spooler_id, entry["job_id"], entry["artifact_id"], entry["phase"]))

    def set_job(self, job_id, state, detail=None):
        self.write("UPDATE jobs SET state=?,detail=?,updated=? WHERE id=?", (state, detail, time.time(), job_id))

    def event(self, job, entry, state, renew=False, **extra):
        base = "/".join([job["id"], entry["artifact_id"], entry["phase"], state, extra.get("resolution", "event")])
        if entry["attempt_id"]:
            base += "/attempt:" + entry["attempt_id"]
            extra.setdefault("attemptId", entry["attempt_id"])
        if state == "recovery":
            base += "/recovery:" + str(extra.get("commandId"))
        if state in {"canceled", "paper_ready"}:
            base += "/" + str(extra.get("clearanceId"))
        if state == "canceled" and extra.get("missingCupsHistory"):
            base += "/missing-cups:" + str(extra.get("commandId"))
        prefix = base + "/"
        existing = self.db.execute("SELECT * FROM events WHERE substr(event_key,1,?)=? ORDER BY rowid DESC LIMIT 1", (len(prefix), prefix)).fetchone()
        if existing and (existing["reply"] is None or not renew):
            return existing["event_key"], json.loads(existing["payload"]), json.loads(existing["reply"]) if existing["reply"] else None
        key = base + "/" + uuid.uuid4().hex
        event = {"claimToken": job["claimToken"], "eventId": uuid.uuid4().hex, "state": state,
                 "artifactId": entry["artifact_id"], "phase": entry["phase"], **extra}
        self.write("INSERT INTO events(event_key,payload) VALUES(?,?)", (key, json.dumps(event)))
        return key, event, None

    def paused(self):
        row = self.db.execute("SELECT value FROM settings WHERE key='paused'").fetchone()
        return bool(row and row[0] == "1")


def checked_mixed_layout(job, artifacts, packets, capacity):
    ordinary = artifacts[len(packets):]
    if not packets or artifacts[:len(packets)] != packets or len(ordinary) > 1:
        raise StationError("Mixed sheets must start with the numbered double-sided packets")
    for packet in packets:
        backs = packet.get("doubleFacedCardCount")
        if type(backs) is not int or not 1 <= backs <= packet["cardCount"]:
            raise StationError("Invalid double-sided card count in mixed sheet packet")
    if any(packet["doubleFacedCardCount"] != capacity for packet in packets[:-1]):
        raise StationError("Only the last double-sided packet can contain single-sided cards")
    last = packets[-1]
    if ordinary:
        front = ordinary[0]
        copies = front.get("cardCount")
        if (front["kind"] != "ordinary" or front["id"] != "fronts" or type(copies) is not int or copies < 1
                or front.get("sheetCount") != front["pageCount"] or front["pageCount"] != (copies + capacity - 1) // capacity
                or last["cardCount"] != capacity):
            raise StationError("Invalid ordinary front artifact in mixed sheet layout")
    elif last["doubleFacedCardCount"] == last["cardCount"]:
        raise StationError("Mixed sheet layout must contain single-sided copies")
    if type(job.get("totalCopies")) is not int or job["totalCopies"] != sum(item["cardCount"] for item in artifacts):
        raise StationError("Mixed sheet card count does not match the job total")

    expected = [(artifact["id"], "fronts") for artifact in artifacts] + [(packet["id"], "backs") for packet in packets]
    steps = job.get("steps")
    if (not isinstance(steps, list) or any(not isinstance(step, dict) for step in steps)
            or [(step.get("artifactId"), step.get("phase")) for step in steps] != expected
            or any(step.get("requiresRefeed") is not True for step in steps if step["phase"] == "backs")):
        raise StationError("Mixed sheet steps do not match the packet order or refeed requirements")
    if job.get("backRequest") is not None and any(step.get("state") != "completed" for step in steps[:len(artifacts)]):
        raise StationError("Mixed sheet backs require every front to complete before refeed")


def same_job_identity(original, current):
    return (isinstance(current, dict) and all(current.get(key) == original.get(key) for key in JOB_IDENTITY_FIELDS)
            and (original.get("sheetPacking") != DOUBLE_FACED_FIRST or current.get("artifacts") == original.get("artifacts")))


def checked_job(job, config):
    checked_id(job.get("id"), "job ID")
    if not isinstance(job.get("claimToken"), str) or not 16 <= len(job["claimToken"]) <= 512:
        raise StationError("Job has no valid durable claim token")
    recipe_id = checked_id(job.get("recipeId"), "paper recipe")
    if recipe_id not in paper_capabilities(config)["supportedRecipeIds"]:
        raise StationError("Job recipe is not locally approved")
    if "paperSize" in job and job["paperSize"] != RECIPE_PAPER[recipe_id]:
        raise StationError("Job paper size does not match its saved recipe")
    if job.get("printPreset") != CROWNED_RECIPES.get(recipe_id):
        raise StationError("Job print preset does not match its saved recipe")
    if not SHA256.fullmatch(job.get("manifestSha256", "")):
        raise StationError("Job has no immutable manifest SHA-256")
    if job.get("workflow") not in {None, DEFERRED_WORKFLOW}:
        raise StationError("Unsupported saved print workflow")
    mixed = job.get("sheetPacking") == DOUBLE_FACED_FIRST
    if job.get("sheetPacking") is not None and (not mixed or job.get("workflow") != DEFERRED_WORKFLOW):
        raise StationError("Unsupported sheet packing or saved workflow")
    artifacts = job.get("artifacts", [])
    if (not isinstance(artifacts, list) or not 1 <= len(artifacts) <= MAX_JOB_ARTIFACTS
            or any(not isinstance(item, dict) for item in artifacts)):
        raise StationError(f"Expected one to {MAX_JOB_ARTIFACTS} finished PDF artifacts")
    packets = [item for item in artifacts if "packetIndex" in item or "packetCount" in item]
    capacity = {CROWNED_RECIPE: 9, CROWNED_LANDSCAPE_RECIPE: 8, CROWNED_LANDSCAPE_V1_RECIPE: 8,
                CROWNED_PORTRAIT_SIX_RECIPE: 6}.get(recipe_id, 7)
    ids, size = set(), 0
    for artifact in artifacts:
        if "_selected_pages" in artifact:
            raise StationError("Remote artifacts cannot supply private recovery page selections")
        checked_id(artifact.get("id"), "artifact ID")
        if artifact["id"] in ids or artifact.get("kind") not in {"ordinary", "dfc"}:
            raise StationError("Duplicate artifact ID or unsupported artifact kind")
        ids.add(artifact["id"])
        if not SHA256.fullmatch(artifact.get("sha256", "")):
            raise StationError("Artifact has no SHA-256")
        if type(artifact.get("size")) is not int or not 1 <= artifact["size"] <= config["max_pdf_bytes"]:
            raise StationError("Invalid or oversized PDF artifact")
        size += artifact["size"]
        count = artifact.get("pageCount")
        if type(count) is not int or not 1 <= count <= 1000:
            raise StationError("Invalid PDF page count")
        if not isinstance(artifact.get("downloadUrl"), str):
            raise StationError("Artifact has no download URL")
        fronts = artifact.get("frontPages")
        backs = artifact.get("backPages", [])
        if artifact["kind"] == "ordinary":
            if fronts != list(range(1, count + 1)) or backs:
                raise StationError("Ordinary artifact must contain only all front pages")
        elif count % 2 or fronts != list(range(1, count + 1, 2)) or backs != list(range(2, count + 1, 2)):
            raise StationError("DFC artifact must identify alternating front/back page pairs")
        if "doubleFacedCardCount" in artifact and (not mixed or artifact not in packets):
            raise StationError("Double-sided card count requires a mixed sheet packet")
        if artifact in packets:
            index = packets.index(artifact) + 1
            if (artifact["kind"] != "dfc" or count != 2 or artifact.get("sheetCount") != 1
                    or type(artifact.get("packetIndex")) is not int or artifact["packetIndex"] != index
                    or type(artifact.get("packetCount")) is not int or artifact["packetCount"] != len(packets)
                    or artifact["id"] != "double-faced-" + str(index).zfill(3)
                    or type(artifact.get("cardCount")) is not int
                    or not 1 <= artifact["cardCount"] <= capacity
                    or not isinstance(artifact.get("label"), str)
                    or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9 _/-]{0,63}", artifact["label"])):
                raise StationError("Invalid double-sided packet identity or page count")
    if mixed:
        checked_mixed_layout(job, artifacts, packets, capacity)
    if size > config["max_job_bytes"]:
        raise StationError("Job PDF size exceeds the local storage limit")
    for step in job.get("steps", []):
        if step.get("attemptId") is not None:
            checked_id(step["attemptId"], "print attempt ID")
            artifact = next((item for item in artifacts if item["id"] == step.get("artifactId")), None)
            pages = step.get("pages")
            available = artifact.get("backPages" if step.get("phase") == "backs" else "frontPages", []) if artifact else []
            if (not isinstance(pages, list) or not pages
                    or any(type(page) is not int or page not in available for page in pages)
                    or len(set(pages)) != len(pages)
                    or not isinstance(step.get("attempts"), list) or not step["attempts"]):
                raise StationError("Recovery pages or prior attempt receipt are invalid")
    request = job.get("backRequest")
    if request is not None:
        if (job.get("workflow") != DEFERRED_WORKFLOW or not isinstance(request, dict)
                or not any(item["id"] == request.get("artifactId") and item["kind"] == "dfc" for item in artifacts)):
            raise StationError("Invalid saved back packet reservation")
        checked_id(request.get("id"), "back packet reservation")
    if job.get("cancelRequested"):
        if job["cancelRequested"] not in {"all", "backs"}:
            raise StationError("Invalid saved cancellation scope")
        checked_id(job.get("cancelRequestId"), "cancellation request")
    return job


def command(args, timeout=30):
    # Do not inherit a remote CUPS_SERVER or printer override from the shell.
    env = {key: value for key, value in os.environ.items() if not key.startswith("CUPS_") and key not in {"LPDEST", "PRINTER", "IPP_PORT"}}
    env.update({"LC_ALL": "C", "LANG": "C"})
    result = subprocess.run(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            timeout=timeout, check=False, env=env, text=True)
    if result.returncode:
        raise StationError(Path(args[0]).name + " failed: " + result.stderr.strip()[:500])
    return result.stdout


def dns_sd_lookup(service, kind):
    """Resolve only the installed queue's exact service; dns-sd stays running."""
    env = {key: value for key, value in os.environ.items() if not key.startswith("CUPS_") and key not in {"LPDEST", "PRINTER"}}
    env.update({"LC_ALL": "C", "LANG": "C"})
    process = subprocess.Popen(["/usr/bin/dns-sd", "-L", service, kind, "local."],
                               stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                               stderr=subprocess.PIPE, env=env, text=True)
    try:
        output, _ = process.communicate(timeout=4)
    except subprocess.TimeoutExpired:
        process.kill()
        output, _ = process.communicate(timeout=2)
    finally:
        if process.poll() is None:
            process.kill()
            process.wait(timeout=2)
    if len(output) > 64 * 1024:
        raise StationError("Printer service discovery response exceeds its limit")
    return output


def discovered_printer(device_uri, discovery):
    """Bind direct health to the configured Bonjour service and saved UUID."""
    if not isinstance(device_uri, str) or len(device_uri) > 2048:
        raise StationError("Cannot verify the installed printer identity")
    uri = urllib.parse.urlsplit(device_uri)
    query = urllib.parse.parse_qs(uri.query, strict_parsing=True)
    if (uri.scheme != "dnssd" or uri.path != "/" or uri.fragment or set(query) != {"uuid"}
            or len(query["uuid"]) != 1):
        raise StationError("Direct status requires a saved Bonjour printer UUID")
    expected_uuid = str(uuid.UUID(query["uuid"][0]))
    name = urllib.parse.unquote(uri.netloc, errors="strict")
    match = re.fullmatch(r"(.+)\.(_ipps?\._tcp)\.local\.", name)
    if (not match or len(match[1].encode("utf-8")) > 63 or match[1].startswith("-")
            or any(ord(char) < 32 or ord(char) == 127 for char in match[1])):
        raise StationError("Direct status requires the installed local printer service")
    output = discovery(match[1], match[2])
    if not isinstance(output, str) or len(output) > 64 * 1024:
        raise StationError("Cannot read the installed printer service")
    endpoints = set()
    for resolved, host, port in re.findall(r"(?m)^(?:[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]+\s+)?(.+?) can be reached at ([A-Za-z0-9.-]+):([0-9]+)(?=\s|$)", output):
        # dns-sd renders spaces as decimal \032, including in service names.
        def unescape(match):
            number = int(match[1]) if match[1] else None
            if number is not None and number > 255:
                raise StationError("Invalid printer service name escape")
            return bytes([number]) if number is not None else match[2]
        resolved = re.sub(rb"\\(?:([0-9]{3})|(.))", unescape, resolved.encode("utf-8")).decode("utf-8")
        if resolved == name:
            endpoints.add((host, port))
    paths = set(re.findall(r"(?:^|\s)rp=([A-Za-z0-9][A-Za-z0-9/_-]{0,199})(?=\s|$)", output))
    if len(endpoints) != 1 or len(paths) != 1:
        raise StationError("Cannot uniquely resolve the installed printer service")
    host, port = next(iter(endpoints))
    if (not re.fullmatch(r"(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+local\.?", host, re.IGNORECASE)
            or not 1 <= int(port) <= 65535):
        raise StationError("Printer discovery did not resolve a local device")
    scheme = "ipps" if match[2] == "_ipps._tcp" else "ipp"
    return scheme + "://" + host + ":" + port + "/" + next(iter(paths)), expected_uuid


def parse_ipp_jobs(text, queue):
    try:
        document = plistlib.loads(text.encode() if isinstance(text, str) else text)
        tests = document["Tests"]
        if len(tests) != 1 or not tests[0].get("Successful"):
            raise ValueError("Get-Jobs failed")
        groups = tests[0]["ResponseAttributes"]
        jobs = []
        for group in groups:
            if "job-id" not in group:
                continue
            number, title, state_value = group.get("job-id"), group.get("job-name"), group.get("job-state")
            if type(number) is not int or not isinstance(title, str) or type(state_value) is not int:
                raise ValueError("Missing job identity/state")
            uri = group.get("job-printer-uri", "")
            if urllib.parse.urlsplit(uri).path != "/printers/" + queue:
                continue
            ticket = {key: group[key] for key in CROWNED_TICKET_FIELDS if key in group}
            jobs.append({"id": queue + "-" + str(number), "title": title, "state": state_value,
                         **({"ticket": ticket} if ticket else {})})
        return jobs
    except (KeyError, ValueError, TypeError, plistlib.InvalidFileException):
        raise StationError("Cannot read authoritative CUPS job titles/states") from None


def read_installed_ppd(queue):
    checked_id(queue, "CUPS queue")
    # lpoptions -l can wait on destination discovery even when cupsd has the
    # driver installed and its direct IPPS destination is healthy.
    try:
        directory = os.open(LOCAL_CUPS_PPD_DIR, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            info = os.fstat(directory)
            if info.st_uid != 0 or info.st_mode & 0o022:
                raise StationError("The local CUPS driver directory has unsafe ownership or permissions")
            flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
            with os.fdopen(os.open(queue + ".ppd", flags, dir_fd=directory), "rb") as stream:
                info = os.fstat(stream.fileno())
                if (not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022
                        or not 1 <= info.st_size <= MAX_DRIVER_PPD_BYTES):
                    raise StationError("The installed CUPS driver file is unsafe or exceeds its size limit")
                raw = stream.read(MAX_DRIVER_PPD_BYTES + 1)
        finally:
            os.close(directory)
    except OSError as error:
        raise StationError("Cannot read the installed CUPS driver for " + queue) from error
    if len(raw) != info.st_size:
        raise StationError("The installed CUPS driver changed during inspection")
    return raw


def ppd_options(raw):
    if not raw.startswith(b"*PPD-Adobe:"):
        raise StationError("The installed CUPS driver is not a PPD")
    text = raw.decode("latin-1")
    supported = {name: set() for name in re.findall(
        r"^\*(?:JCL)?OpenUI[ \t]+\*([A-Za-z][A-Za-z0-9_-]{0,63})(?:/[^:\r\n]+)?:[ \t]*(?:PickOne|PickMany|Boolean)[ \t\r]*$",
        text, re.MULTILINE)}
    for name, value in re.findall(r"^\*([A-Za-z][A-Za-z0-9_-]{0,63})[ \t]+([A-Za-z0-9_.+\-]{1,100})(?:/[^:\r\n]+)?:",
                                  text, re.MULTILINE):
        if name in supported:
            supported[name].add(value)
    if not any(supported.values()):
        raise StationError("The installed CUPS driver exposes no verifiable print options")
    return supported


class Cups:
    def __init__(self, config, runner=command, discovery=dns_sd_lookup, ppd_reader=read_installed_ppd):
        self.config, self.runner, self.discovery, self.ppd_reader = config, runner, discovery, ppd_reader

    def doctor(self):
        queue = self.config["queue"]
        destinations = self.runner(["/usr/bin/lpstat", "-h", LOCAL_CUPS_SERVER, "-e"])
        if queue not in destinations.splitlines():
            raise StationError("Configured Epson queue is not installed: " + queue)
        status_text = self.runner(["/usr/bin/lpstat", "-h", LOCAL_CUPS_SERVER, "-p", queue, "-l"])
        accepting = self.runner(["/usr/bin/lpstat", "-h", LOCAL_CUPS_SERVER, "-a", queue])
        supported = ppd_options(self.ppd_reader(queue))
        for key, value in self.config["driver_options"].items():
            if key not in supported or value not in supported[key]:
                raise StationError("Driver does not advertise configured option " + key + "=" + value)
        recipe_id = loaded_recipe(self.config)
        applied_options = fixed_options(self.config, recipe_id)
        if recipe_id == A4_RECIPE:
            for key, value in applied_options.items():
                if key.lower() in {"pagesize", "epij_size"} and value not in supported.get(key, set()):
                    raise StationError("Driver does not advertise the A4 option " + key + "=" + value)
        if recipe_id in CROWNED_RECIPES:
            driver = CROWNED_DRIVER_OPTIONS if recipe_id == CROWNED_RECIPE else CROWNED_BIDIRECTIONAL_OFF_OPTIONS
            for key, value in driver.items():
                if value not in supported.get(key, set()):
                    raise StationError("Driver does not advertise the Crowned A4 option " + key + "=" + value)
        if "disabled" in status_text or "not accepting" in accepting:
            raise StationError("Configured printer is paused or not accepting jobs")
        self.jobs()  # Validate the read-only reconciliation path before accepting work.
        return {"queue": queue, "status": status_text, "accepting": accepting,
                "advertised_options": "\n".join(f"{key}: {' '.join(sorted(values))}" for key, values in sorted(supported.items())),
                "configured_options": self.config["driver_options"],
                "fixed_options": applied_options, "recipe_verified": recipe_proof(self.config, recipe_id),
                "duplex_verified": recipe_proof(self.config, recipe_id, duplex=True),
                "recipe_fingerprint": recipe_fingerprint(self.config, recipe_id)}

    def status(self, spooler_id=None):
        # Fixed local destination and operation; no printer settings or job changes.
        # Wake launchd's idle print service through its socket first. Only the
        # structured IPP response below is evidence of health or completion.
        self.runner(["/usr/bin/lpstat", "-h", LOCAL_CUPS_SERVER, "-p", self.config["queue"], "-l"])
        data = self.runner(["/usr/bin/ipptool", "-X", "-T", "15",
                            "ipp://localhost/printers/" + self.config["queue"], str(HERE / "get-printer.test")])
        state = None
        if spooler_id:
            match = next((item for item in self.jobs() if item["id"] == spooler_id), None)
            if match:
                state = match["state"]
        health = parse_printer_health(data, state)
        if stale_paper_status(data):
            health = self.verified_device_health(health, state)
        if spooler_id and state is None and health["ok"]:
            return {**health, "ok": False, "known": False, "reasons": [], "message": "Active print pass is not visible in CUPS; reconcile its receipt in CLC"}
        return health

    def verified_device_health(self, original, active_job_state):
        # A terminal backend can leave paper-out reasons cached indefinitely.
        # Never bypass scheduler faults, active physical work, or unknown device
        # identity; a live device reply is only evidence about that same Epson.
        try:
            history = self.jobs(require_complete=True)
            if not history or any(item.get("state") not in {7, 8, 9} for item in history):
                return original
            prefix = "device for " + self.config["queue"] + ": "
            listing = self.runner(["/usr/bin/lpstat", "-h", LOCAL_CUPS_SERVER, "-v", self.config["queue"]])
            lines = listing.splitlines()
            if len(lines) != 1 or not lines[0].startswith(prefix):
                return original
            uri, expected_uuid = discovered_printer(lines[0][len(prefix):], self.discovery)
            data = self.runner(["/usr/bin/ipptool", "-X", "-T", "8", uri, str(HERE / "get-printer.test")], timeout=10)
            attributes = printer_attributes(data)
            identity = attributes.get("printer-uuid")
            if (not isinstance(identity, str) or not identity.lower().startswith("urn:uuid:")
                    or str(uuid.UUID(identity[9:])) != expected_uuid
                    or attributes["printer-state"] != 3 or not attributes["printer-is-accepting-jobs"]):
                return original
            device_health = parse_printer_health(data)
            if not device_health["known"] or not device_health["ok"]:
                return original
            # Recheck all local jobs after network I/O, including non-CLC jobs.
            history = self.jobs(require_complete=True)
            if not history or any(item.get("state") not in {7, 8, 9} for item in history):
                return original
            current = self.runner(["/usr/bin/ipptool", "-X", "-T", "15",
                                   "ipp://localhost/printers/" + self.config["queue"], str(HERE / "get-printer.test")])
            if not stale_paper_status(current):
                return parse_printer_health(current, active_job_state)
            health = parse_printer_health(data, active_job_state)
            health["message"] = ("Printer device is ready (verified directly)" if health["ok"]
                                 else health["message"] + "; printer device is ready (verified directly)")
            return health
        except (StationError, ValueError, TypeError, OSError, subprocess.TimeoutExpired):
            return original

    def jobs(self, require_complete=False):
        queue = self.config["queue"]
        # macOS lpstat does not reliably expose job-name. Cross-check IDs there,
        # then use native ipptool's structured, read-only Get-Jobs for exact titles.
        listing = self.runner(["/usr/bin/lpstat", "-h", LOCAL_CUPS_SERVER, "-W", "all", "-o", queue])
        ids = {line.split()[0] for line in listing.splitlines() if line.strip() and not line[0].isspace()}
        data = self.runner(["/usr/bin/ipptool", "-X", "-T", "15", "-d", "clc_user=" + pwd.getpwuid(os.getuid()).pw_name,
                            "ipp://localhost/printers/" + queue, str(HERE / "get-jobs.test")])
        jobs = parse_ipp_jobs(data, queue)
        if require_complete and ids.difference(item["id"] for item in jobs):
            raise StationError("CUPS job history changed during printer health inspection")
        for job in jobs:
            # A newly completed job can disappear between reads; the IPP state
            # remains authoritative. Active mismatches must be reconciled later.
            if job["state"] < 7 and job["id"] not in ids:
                raise StationError("CUPS queue changed during inspection; retry reconciliation")
        return jobs

    def args(self, artifact, phase, title, path, recipe_id=LETTER_RECIPE):
        pages = artifact.get("_selected_pages") or (artifact["backPages"] if phase == "backs" else artifact["frontPages"])
        order = (self.config["ordinary_output_order"] if artifact["kind"] == "ordinary"
                 else self.config["dfc_back_output_order" if phase == "backs" else "dfc_front_output_order"])
        # Preserve an interrupted pass for explicit operator recovery. Retrying
        # partial sheets or aborting a paper-out pass loses the safe checkpoint.
        driver_options = self.config["driver_options"]
        if recipe_id == A4_RECIPE:
            # A captured Epson profile can contain the legacy Letter PPD option.
            driver_options = {key: value for key, value in driver_options.items() if key.lower() != "pagesize"}
        applied = fixed_options(self.config, recipe_id)
        if recipe_id in CROWNED_RECIPES:
            # Retain the saved options used by older recipes, but discard aliases
            # of the fixed Crowned fields when assembling this print command.
            overridden = {key.lower() for key in applied}
            driver_options = {key: value for key, value in driver_options.items() if key.lower() not in overridden}
        options = {**driver_options, **applied, "outputorder": order,
                   "job-error-policy": "stop-printer", "job-cancel-after": "2147483647"}
        args = ["/usr/bin/lp", "-h", LOCAL_CUPS_SERVER, "-d", self.config["queue"], "-n", "1", "-t", title,
                "-P", ",".join(str(page) for page in pages)]
        for key, value in sorted(options.items()):
            args.extend(["-o", key + "=" + value])
        return args + [str(path.absolute())]

    def submit(self, artifact, phase, title, path, recipe_id=LETTER_RECIPE):
        require_loaded_paper(self.config, recipe_id)
        output = self.runner(self.args(artifact, phase, title, path, recipe_id))
        match = re.search(r"request id is (" + re.escape(self.config["queue"]) + r"-\d+)\b", output)
        if not match:
            raise StationError("lp returned no recognizable spooler job ID; reconcile before any retry")
        return match[1]

    def verify_crowned_ticket(self, spooler_id, title, state, recipe_id):
        matches = [job for job in self.jobs() if job["id"] == spooler_id and job["title"] == title]
        if len(matches) != 1 or matches[0]["state"] != state:
            raise StationError("The Crowned printer job changed before recovery")
        ticket = matches[0].get("ticket", {})
        applied = fixed_options(self.config, recipe_id)
        expected = {key: value for key, value in applied.items() if key in CROWNED_TICKET_FIELDS}
        expected["orientation-requested"] = int(expected["orientation-requested"])
        if any(ticket.get(key) != value for key, value in expected.items()):
            raise StationError("Cannot verify the held job's Crowned A4 driver settings. Inspect the Epson queue before recovery.")

    def cancel(self, spooler_id):
        if not isinstance(spooler_id, str) or not re.fullmatch(re.escape(self.config["queue"]) + r"-[1-9]\d*", spooler_id):
            raise StationError("Invalid CUPS job cancellation target")
        self.runner(["/usr/bin/cancel", "-h", LOCAL_CUPS_SERVER, spooler_id])

    def resume_held(self, spooler_id):
        if not isinstance(spooler_id, str) or not re.fullmatch(re.escape(self.config["queue"]) + r"-[1-9]\d*", spooler_id):
            raise StationError("Invalid CUPS job resume target")
        self.runner(["/usr/bin/lp", "-h", LOCAL_CUPS_SERVER, "-i", spooler_id, "-H", "resume"])


class Station:
    def __init__(self, config, client=None, cups=None, ledger=None, alerts=None):
        self.config = config
        self.client = client or Client(config)
        self.cups = cups or Cups(config)
        self.ledger = ledger or Ledger(config["state_dir"])
        self.management = None
        self.alerts = alerts if alerts is not None else RefeedAlerts(self.ledger, config)
        self.last_parked_sync = None
        self.parked_sync_after = ""

    def waiting_for_refeed(self, job, pending):
        """Surface durable physical attention even while paused or disconnected."""
        if pending is None:
            return False
        if job.get("workflow") == DEFERRED_WORKFLOW and (job.get("backRequest") or {}).get("artifactId") != pending["artifact_id"]:
            return False
        if pending["phase"] != "backs" or pending["state"] != "pending" or pending["resume_requested"]:
            return False
        if job.get("state") in TERMINAL or job.get("state") == "expired":
            return False
        remote = next((step for step in job.get("steps", []) if step["artifactId"] == pending["artifact_id"]
                       and step["phase"] == "backs"), {})
        if remote.get("refeedConfirmed") or remote.get("state") == "completed":
            return False
        front = next((entry for entry in self.ledger.passes(job["id"]) if entry["artifact_id"] == pending["artifact_id"]
                      and entry["phase"] == "fronts"), None)
        if front is None or front["state"] != "completed":
            raise StationError("A back pass cannot wait for refeed before its fronts complete")
        artifact = next(item for item in job["artifacts"] if item["id"] == pending["artifact_id"])
        label = artifact.get("label") or artifact["id"]
        detail = "Flip and reload only " + label + "; confirm this packet in CLC Print Station"
        if job.get("recipeId") in CROWNED_RECIPES:
            detail = "Let the Crowned front dry fully. " + detail
        self.ledger.set_job(job["id"], "awaiting_refeed", detail)
        notice = self.alerts.notify(job, artifact)
        if self.management and notice.get("message") and notice.get("level"):
            self.management.event(notice["level"], notice["message"])
        return True

    def adopt(self, job):
        checked_job(job, self.config)
        existing = self.ledger.db.execute("SELECT * FROM jobs WHERE id=?", (job["id"],)).fetchone()
        if existing:
            original = json.loads(existing["payload"])
            if not same_job_identity(original, job):
                raise StationError("Previously seen job changed its manifest, claim or recipe; refusing to print")
            if existing["state"] == "backs_pending" and job.get("workflow") == DEFERRED_WORKFLOW:
                if job.get("state") == "awaiting_refeed" and job.get("backRequest"):
                    selected = job["backRequest"]["artifactId"]
                    front = next((entry for entry in self.ledger.passes(job["id"])
                                  if entry["artifact_id"] == selected and entry["phase"] == "fronts"), None)
                    back = next((entry for entry in self.ledger.passes(job["id"])
                                 if entry["artifact_id"] == selected and entry["phase"] == "backs"), None)
                    if not front or front["state"] != "completed" or not back or back["state"] != "pending":
                        raise StationError("The selected back does not match a saved completed front")
                    self.ledger.write("UPDATE jobs SET payload=?,state='awaiting_refeed',updated=? WHERE id=?",
                                      (json.dumps(job), time.time(), job["id"]))
            return
        steps = {(step["artifactId"], step["phase"]): step for step in job.get("steps", [])}
        with self.ledger.db:
            self.ledger.db.execute("INSERT INTO jobs(id,payload,recipe_hash,updated) VALUES(?,?,?,?)",
                                   (job["id"], json.dumps(job), recipe_fingerprint(self.config, job["recipeId"]), time.time()))
            # Save fronts in manifest order for mixed batches. Keep the original
            # ordinary-first order for legacy batches and all existing pass rows.
            artifacts = job["artifacts"]
            if job.get("sheetPacking") != DOUBLE_FACED_FIRST:
                artifacts = sorted(artifacts, key=lambda artifact: artifact["kind"] == "dfc")
            for artifact in artifacts:
                for phase in (["fronts", "backs"] if artifact["kind"] == "dfc" else ["fronts"]):
                    step = steps.get((artifact["id"], phase), {})
                    state_value = step.get("state", "pending")
                    if state_value not in {"pending", "submitting", "submitted", "completed", "uncertain", "failed", "canceled"}:
                        raise StationError("Unknown server submission state")
                    # Server submission intent survives even loss of this Mac's
                    # ledger. Recover from CUPS, never treat it as a fresh pass.
                    local = "intent" if state_value == "submitting" else state_value
                    identity = job["id"] + "/" + artifact["id"] + "/" + phase
                    if step.get("attemptId"):
                        identity += "/" + checked_id(step["attemptId"], "print attempt ID")
                    title = "CLC-" + hashlib.sha256(identity.encode()).hexdigest()[:32]
                    self.ledger.db.execute("INSERT INTO passes(job_id,artifact_id,phase,state,title,spooler_id,cups_started,attempt_id,pages_json) VALUES(?,?,?,?,?,?,?,?,?)",
                                           (job["id"], artifact["id"], phase, local, title, step.get("spoolerId"),
                                            0 if state_value in {"pending", "canceled"} and not step.get("spoolerId") else 1,
                                            step.get("attemptId"), json.dumps(step["pages"]) if step.get("pages") else None))

    def retire_canceled_before_cups(self, original, fresh):
        """Release only a verified cancellation with durable proof of no CUPS attempt."""
        if (not isinstance(fresh, dict) or fresh.get("state") != "canceled"
                or any(fresh.get(key) != original.get(key) for key in ("id", "manifestSha256", "claimToken", "sheetPacking"))):
            return False
        entries = self.ledger.passes(original["id"])
        if not entries or any(entry["cups_started"] != 0 or entry["spooler_id"]
                              or entry["state"] not in {"pending", "intent", "uncertain"} for entry in entries):
            return False
        steps = fresh.get("steps")
        expected = {(entry["artifact_id"], entry["phase"]) for entry in entries}
        if (not isinstance(steps, list) or len(steps) != len(expected)
                or any(not isinstance(step, dict) or step.get("state") != "pending"
                       or not isinstance(step.get("artifactId"), str) or not isinstance(step.get("phase"), str)
                       or any(step.get(key) for key in ("spoolerId", "submissionEventId", "submittingAt", "submittedAt", "completedAt"))
                       for step in steps)
                or {(step.get("artifactId"), step.get("phase")) for step in steps} != expected):
            return False
        # Also retain successful authorization receipts: an older companion
        # resumed after rollback may not know about the new local boundary.
        prefix = original["id"] + "/"
        receipts = self.ledger.db.execute("SELECT payload FROM events WHERE substr(event_key,1,?)=? AND reply IS NOT NULL",
                                          (len(prefix), prefix))
        if any(json.loads(row["payload"]).get("state") == "submitting" for row in receipts):
            return False
        with self.ledger.db:
            self.ledger.db.execute("UPDATE jobs SET state='canceled',payload=?,detail=?,updated=? WHERE id=?",
                                   (json.dumps(fresh), "Canceled on CLC before any local CUPS attempt", time.time(), original["id"]))
        return True

    def report(self, job, entry, state_value, **extra):
        remote = next((step for step in job.get("steps", []) if step["artifactId"] == entry["artifact_id"]
                       and step["phase"] == entry["phase"]), {})
        desired = extra.get("resolution", state_value)
        renew = state_value in {"uncertain", "reconciled"} and remote.get("state") != desired
        key, event, reply = self.ledger.event(job, entry, state_value, renew=renew, **extra)
        if reply is not None:
            return {**reply, "replayed": True}
        reply = self.client.report(job, event)
        if not same_job_identity(job, reply.get("job")):
            raise StationError("CLC did not acknowledge the expected job")
        if job.get("sheetPacking") == DOUBLE_FACED_FIRST:
            checked_job(reply["job"], self.config)
        with self.ledger.db:
            self.ledger.db.execute("UPDATE events SET reply=? WHERE event_key=?", (json.dumps(reply), key))
            self.ledger.db.execute("UPDATE jobs SET payload=?,updated=? WHERE id=?",
                                   (json.dumps(reply["job"]), time.time(), job["id"]))
        return reply

    def heartbeat(self, job):
        self.client.report(job, {"claimToken": job["claimToken"], "eventId": uuid.uuid4().hex, "state": "heartbeat"})

    def refresh_job(self, original):
        fresh = self.client.get_job(original["id"])
        if not same_job_identity(original, fresh):
            raise StationError("Server job identity changed; refusing to continue")
        checked_job(fresh, self.config)
        self.ledger.write("UPDATE jobs SET payload=? WHERE id=?", (json.dumps(fresh), fresh["id"]))
        return fresh

    def refresh_parked(self):
        """Retire server-canceled saved work without claiming it or replaying alerts."""
        if self.last_parked_sync is not None and time.monotonic() - self.last_parked_sync < 60:
            return
        self.last_parked_sync = time.monotonic()
        row = self.ledger.db.execute("SELECT * FROM jobs WHERE state='backs_pending' AND id>? ORDER BY id LIMIT 1", (self.parked_sync_after,)).fetchone()
        if row is None:
            self.parked_sync_after = ""
            row = self.ledger.db.execute("SELECT * FROM jobs WHERE state='backs_pending' ORDER BY id LIMIT 1").fetchone()
        if row is None:
            return
        self.parked_sync_after = row["id"]
        try:
            job = self.refresh_job(json.loads(row["payload"]))
            self.sync_steps(job)
            if job.get("state") in TERMINAL and all(entry["state"] in PASS_TERMINAL for entry in self.ledger.passes(job["id"])):
                self.ledger.set_job(job["id"], job["state"], "Saved printing resolved on CLC; physical receipts retained")
        except (StationError, OSError, ValueError):
            # This housekeeping cannot authorize a back or block another job.
            pass

    def sync_steps(self, job):
        remote = {(step["artifactId"], step["phase"]): step for step in job.get("steps", [])}
        for entry in self.ledger.passes(job["id"]):
            step = remote.get((entry["artifact_id"], entry["phase"]), {})
            if step.get("attemptId") and step["attemptId"] != entry["attempt_id"]:
                self.adopt_recovery_attempt(job, entry, step)
                continue
            if entry["state"] != "completed" and step.get("state") == "completed" and step.get("spoolerId"):
                if entry["spooler_id"] and entry["spooler_id"] != step["spoolerId"]:
                    raise StationError("CLC completion and local spooler ID disagree; reconcile the paper")
                self.ledger.set_pass(entry, "completed", spooler_id=step["spoolerId"])
            elif step.get("state") == "canceled" and entry["state"] not in PASS_TERMINAL:
                # A server-only cancellation is safe only while both sides agree
                # no physical call occurred. Started passes require clearance.
                boundary = step.get("cancellationClearanceId")
                receipts = self.ledger.db.execute("SELECT payload FROM events WHERE event_key LIKE ?", (job["id"] + "/%",))
                clear_proof = any(event.get("state") == "canceled" and event.get("paperCleared") is True
                                  and event.get("claimToken") == job["claimToken"]
                                  and (boundary is None or event.get("clearanceId") == boundary)
                                  for event in (json.loads(row["payload"]) for row in receipts))
                if (entry["cups_started"] == 0 and not entry["spooler_id"]) or clear_proof:
                    detail = "Cancellation confirmed after clearing paper" if clear_proof else "Canceled before a CUPS attempt"
                    self.ledger.set_pass(entry, "canceled", detail)

    def deferred_transition(self, job):
        if job.get("workflow") != DEFERRED_WORKFLOW:
            return None
        if job.get("state") == "awaiting_paper_reset":
            self.ledger.set_job(job["id"], "awaiting_paper_reset", "Back pass finished. Remove printed output and load blank paper, then confirm in CLC.")
            artifact = next((item for item in job["artifacts"] if item["id"] == (job.get("backRequest") or {}).get("artifactId")), None)
            if artifact:
                self.notify_stage("paper_reset", job, artifact)
            return "awaiting_paper_reset"
        if job.get("state") == "backs_pending":
            entries = self.ledger.passes(job["id"])
            if any(entry["phase"] == "fronts" and entry["state"] not in PASS_TERMINAL for entry in entries):
                raise StationError("CLC parked backs before every front was resolved")
            if any(entry["state"] not in {"pending", *PASS_TERMINAL} for entry in entries):
                raise StationError("A disputed physical pass cannot be parked as saved backs")
            self.ledger.set_job(job["id"], "backs_pending", "Fronts printed; matching backs saved for later")
            self.notify_stage("fronts_completed", job)
            return "backs_pending"
        return None

    def alert_result(self, notice):
        if self.management and notice.get("message") and notice.get("level"):
            self.management.event(notice["level"], notice["message"])

    def notify_stage(self, method, *args):
        try:
            self.alert_result(getattr(self.alerts, method)(*args))
        except Exception:
            # The physical state is committed first; an alert/log failure cannot
            # hold up ordinary fronts or authorize reloaded paper.
            pass

    def cancel_entries(self, job):
        scope = job.get("cancelRequested")
        return [entry for entry in self.ledger.passes(job["id"])
                if entry["state"] not in PASS_TERMINAL and (scope == "all" or (scope == "backs" and entry["phase"] == "backs"))]

    def cancellation_observations(self, job, allow_missing_history=False):
        """Never cancel by owner/all-jobs. Match the exact saved title and ID."""
        targets = self.cancel_entries(job)
        history = None
        observed = []
        for entry in targets:
            if entry["cups_started"] == 0 and not entry["spooler_id"]:
                observed.append((entry, None))
                continue
            if history is None:
                history = self.cups.jobs(require_complete=True) if allow_missing_history else self.cups.jobs()
            matches = [item for item in history if item["title"] == entry["title"] or item["id"] == entry["spooler_id"]]
            if not matches and allow_missing_history and self.acknowledged_cancellation_pass(job, entry):
                observed.append((entry, None))
                continue
            if (len(matches) != 1 or matches[0]["title"] != entry["title"]
                    or (entry["spooler_id"] and matches[0]["id"] != entry["spooler_id"])
                    or matches[0]["state"] not in {3, 4, 5, 6, 7, 8, 9}):
                raise StationError("Cannot identify the exact CUPS cancellation outcome. Inspect its queue and reconcile before clearing this batch.")
            observed.append((entry, matches[0]))
        return observed

    def acknowledged_cancellation_pass(self, job, entry):
        remote = next((step for step in job["steps"] if step["artifactId"] == entry["artifact_id"]
                       and step["phase"] == entry["phase"]), {})
        return (entry["spooler_id"] and re.fullmatch(re.escape(self.config["queue"]) + r"-[1-9]\d*", entry["spooler_id"])
                and remote.get("spoolerId") == entry["spooler_id"] and remote.get("attemptId") == entry["attempt_id"]
                and remote.get("state") in {"submitted", "uncertain"})

    def missing_cancellation_spooler(self, job):
        if job.get("cancelRequested") not in {"all", "backs"}:
            return None
        observations = self.cancellation_observations(job, allow_missing_history=True)
        missing = [entry["spooler_id"] for entry, observed in observations if observed is None and entry["spooler_id"]]
        if len(missing) == 1 and not any(observed and observed["state"] < 7 for _, observed in observations):
            return missing[0]
        return None

    def handle_cancel(self, job):
        if job.get("cancelRequested") not in {"all", "backs"}:
            return None
        self.ledger.set_job(job["id"], "awaiting_clearance", "Cancellation requested. Clear the indicated printed paper before continuing.")
        for entry, observed in self.cancellation_observations(job):
            if observed and observed["state"] in {3, 4, 5, 6}:
                self.cups.cancel(observed["id"])
                # Save its identity even if the original lp receipt was lost.
                self.ledger.set_pass(entry, entry["state"], spooler_id=observed["id"])
            elif observed and observed["state"] == 9:
                # Cancellation arrived after physical completion. Preserve what
                # actually printed; never pretend those sheets were canceled.
                self.observe(job, entry)
        self.ledger.set_job(job["id"], "awaiting_clearance", "Check canceled output, remove printed paper and load blanks; confirm in CLC")
        pending = self.ledger.pending(job)
        artifact_id = pending["artifact_id"] if pending else (job.get("backRequest") or {}).get("artifactId")
        artifact = next((item for item in job["artifacts"] if item["id"] == artifact_id), job["artifacts"][0])
        self.notify_stage("cancellation", job, artifact)
        return "awaiting_clearance"

    def clear_paper(self, job_id, expected_clearance, missing_spooler_id=None, command_id=None):
        checked_id(job_id, "job ID")
        current = self.ledger.current()
        if not current or current["id"] != job_id or current["state"] not in {"awaiting_clearance", "awaiting_paper_reset"}:
            raise StationError("This batch is not waiting for paper clearance")
        if not expected_clearance or clearance_id(json.loads(current["payload"])) != expected_clearance:
            raise StationError("Paper confirmation belongs to a different packet or cancellation")
        job = self.refresh_job(json.loads(current["payload"]))
        if clearance_id(job) != expected_clearance:
            raise StationError("Paper confirmation belongs to a different packet or cancellation")
        self.sync_steps(job)
        missing_entry = None
        if missing_spooler_id is not None:
            checked_id(command_id, "paper-clearance command ID")
            if current["state"] != "awaiting_clearance" or not job.get("cancelRequested"):
                raise StationError("Only a canceled batch can be cleared after losing its CUPS history")
            if current["recipe_hash"] != recipe_fingerprint(self.config, job["recipeId"]):
                raise StationError("Restore the original local queue and recipe before clearing this job")
        if job.get("cancelRequested"):
            observations = self.cancellation_observations(job, allow_missing_history=missing_spooler_id is not None)
            if missing_spooler_id is not None:
                missing = [entry for entry, observed in observations if observed is None and entry["spooler_id"]]
                if len(missing) != 1 or missing[0]["spooler_id"] != missing_spooler_id:
                    raise StationError("Missing CUPS history no longer matches the exact canceled pass")
                missing_entry = missing[0]
            for _entry, observed in observations:
                if observed and observed["state"] < 7:
                    raise StationError("The canceled CUPS pass is still active. Wait for it to stop before clearing the paper.")
                if observed and observed["state"] == 9:
                    self.observe(job, _entry)
            job = self.refresh_job(job)
            self.sync_steps(job)
            if clearance_id(job) != expected_clearance:
                raise StationError("Paper confirmation belongs to a different cancellation")
            if missing_entry and self.missing_cancellation_spooler(job) != missing_spooler_id:
                raise StationError("Missing CUPS history no longer matches the exact canceled pass")
            entry = missing_entry or next(iter(self.cancel_entries(job)), None)
            if entry is None:
                entry = self.ledger.passes(job_id)[-1]
            evidence = {"missingCupsHistory": True, "spoolerId": missing_spooler_id, "commandId": command_id} if missing_entry else {}
            reply = self.report(job, entry, "canceled", paperCleared=True, clearanceId=expected_clearance, **evidence)
            fresh = reply["job"]
            remote = {(step["artifactId"], step["phase"]): step for step in fresh["steps"]}
            for entry in self.ledger.passes(job_id):
                if remote.get((entry["artifact_id"], entry["phase"]), {}).get("state") == "canceled" and entry["state"] != "completed":
                    self.ledger.set_pass(entry, "canceled", "Cancellation confirmed after clearing paper")
        elif current["state"] == "awaiting_paper_reset" and job.get("state") == "awaiting_paper_reset":
            selected = (job.get("backRequest") or {}).get("artifactId")
            entry = next((entry for entry in self.ledger.passes(job_id) if entry["artifact_id"] == selected and entry["phase"] == "backs"), None)
            if entry is None or entry["state"] != "completed":
                raise StationError("The selected back pass is not confirmed completed")
            fresh = self.report(job, entry, "paper_ready", paperCleared=True, clearanceId=expected_clearance)["job"]
        else:
            raise StationError("The paper-clearance request no longer matches this batch")
        if fresh.get("state") == "completed":
            self.complete_job(fresh, "All print passes resolved and paper cleared")
        elif fresh.get("state") in TERMINAL:
            self.ledger.set_job(job_id, fresh["state"], "Canceled remaining printing; paper clearance confirmed")
        elif not self.deferred_transition(fresh):
            self.ledger.set_job(job_id, "active", "Paper cleared; remaining fronts may continue")

    def complete_job(self, job, detail):
        # Notify only on this durable transition, never by scanning old completed
        # jobs on startup. The alert reserves its own attempt before delivery.
        self.ledger.set_job(job["id"], "completed", detail)
        try:
            notice = self.alerts.job_completed(job)
            if self.management and notice.get("message") and notice.get("level"):
                self.management.event(notice["level"], notice["message"])
        except Exception:
            # Completion is already committed. A notification/logging failure
            # must not block the next job or change what physically printed.
            if self.management:
                try:
                    self.management.event("warning", "Completion notification unavailable. The completed batch remains in CLC.")
                except Exception:
                    pass
        return "completed"

    def uncertain(self, job, entry, detail):
        self.ledger.set_pass(entry, "uncertain", detail)
        self.ledger.set_job(job["id"], "uncertain", detail)
        try:
            self.report(job, entry, "uncertain", detail=detail)
        except (StationError, OSError):
            pass  # Durable local state still blocks every later physical job.

    def recovery_summary(self, job=None, entry=None):
        """Read-only identity and physical print order; never infer progress from CUPS counters."""
        current = self.ledger.current()
        if current is None or current["state"] in {"awaiting_clearance", "awaiting_paper_reset"}:
            return None
        job = job or json.loads(current["payload"])
        entry = entry if entry is not None else self.ledger.pending(job)
        if (not entry or not entry["spooler_id"] or job.get("cancelRequested")
                or entry["state"] not in {"submitted", "uncertain", "failed", "intent"}):
            return None
        matches = [item for item in self.cups.jobs() if item["title"] == entry["title"]]
        if len(matches) != 1 or matches[0]["id"] != entry["spooler_id"] or matches[0]["state"] not in {3, 4, 5, 6, 7, 8}:
            return None
        artifact = next(item for item in job["artifacts"] if item["id"] == entry["artifact_id"])
        pages = json.loads(entry["pages_json"]) if entry["pages_json"] else artifact["backPages" if entry["phase"] == "backs" else "frontPages"]
        order = (self.config["ordinary_output_order"] if artifact["kind"] == "ordinary"
                 else self.config["dfc_back_output_order" if entry["phase"] == "backs" else "dfc_front_output_order"])
        physical = sorted(pages, reverse=order == "reverse")
        mode = "resume" if matches[0]["state"] in {3, 4, 5} else "reprint_remaining"
        identity = [job["id"], entry["artifact_id"], entry["phase"], entry["title"], entry["spooler_id"],
                    matches[0]["state"], entry["attempt_id"], physical]
        boundary = "recover-" + hashlib.sha256(json.dumps(identity, separators=(",", ":")).encode()).hexdigest()[:24]
        return {"recoveryId": boundary, "artifactId": entry["artifact_id"], "phase": entry["phase"],
                "spoolerId": entry["spooler_id"], "mode": mode, "cupsState": matches[0]["state"],
                "physicalPages": physical, "totalSheets": len(physical), "attemptId": entry["attempt_id"]}

    def recover_print(self, request):
        """Resume an existing held job or explicitly submit only inspected remaining sheets."""
        if request.get("paperReady") is not True or self.ledger.paused():
            raise StationError("Confirm paper is ready and the station is unpaused")
        current = self.ledger.current()
        if not current or current["id"] != request.get("jobId"):
            raise StationError("Recovery belongs to a different active batch")
        original = json.loads(current["payload"])
        job = self.refresh_job(original)
        if job.get("cancelRequested") or job.get("state") in TERMINAL:
            raise StationError("This batch has ended or has an explicit cancellation pending")
        if current["recipe_hash"] != recipe_fingerprint(self.config, job["recipeId"]):
            raise StationError("Local queue/options changed during this job; restore its original recipe before continuing")
        require_loaded_paper(self.config, job["recipeId"])
        entry = self.ledger.pending(job)
        boundary = self.recovery_summary(job, entry)
        if not boundary or any(boundary.get(key) != request.get(key) for key in ("recoveryId", "artifactId", "phase", "spoolerId")):
            raise StationError("Printer recovery no longer matches the exact interrupted pass")
        if job["recipeId"] in {A4_RECIPE, *CROWNED_RECIPES}:
            artifact = next(item for item in job["artifacts"] if item["id"] == entry["artifact_id"])
            require_recipe_proof(self.config, job["recipeId"], artifact)
        if entry["phase"] == "backs" and request.get("paperReloaded") is not True:
            raise StationError("Confirm only the matching front sheet is flipped and reloaded for this back pass")
        # Device-only health excludes the old terminal job's canceled reason.
        health = self.cups.status()
        if not health.get("ok") or health.get("known") is not True:
            raise StationError("The printer still reports a fault. Clear it on the printer before continuing.")
        if boundary["mode"] == "resume":
            if request.get("firstUnprintedSheet") is not None:
                raise StationError("An existing CUPS job must resume in place without a new sheet range")
            if job["recipeId"] in CROWNED_RECIPES:
                self.cups.verify_crowned_ticket(entry["spooler_id"], entry["title"], boundary["cupsState"], job["recipeId"])
            if boundary["cupsState"] == 4:
                self.cups.resume_held(entry["spooler_id"])
            self.observe(job, entry)
            return "Existing printer job continues with its original spooler ID"
        first = request.get("firstUnprintedSheet")
        if type(first) is not int or not 1 <= first <= boundary["totalSheets"]:
            raise StationError("Choose the first unprinted sheet in the displayed physical print order")
        remaining = sorted(boundary["physicalPages"][first - 1:])
        if boundary["cupsState"] == 6:
            # A stopped backend can restart from page one when enabled. End only
            # this exact attempt before creating the explicitly selected range.
            self.cups.cancel(entry["spooler_id"])
            matches = [item for item in self.cups.jobs() if item["title"] == entry["title"]]
            if len(matches) != 1 or matches[0]["id"] != entry["spooler_id"] or matches[0]["state"] not in {7, 8}:
                raise StationError("Wait until the stopped print pass is confirmed canceled before trying recovery again")
        command_id = checked_id(request.get("id"), "recovery command ID")
        # Authorization is durable on the server before changing the local
        # attempt. A lost reply is reconciled from that exact command on restart.
        try:
            fresh = self.report(job, entry, "recovery", commandId=command_id,
                                oldSpoolerId=entry["spooler_id"], pages=remaining,
                                detail="Operator inspected output and selected the first unprinted physical sheet")["job"]
        except (StationError, OSError):
            fresh = self.refresh_job(job)
            saved = next(item for item in fresh["steps"] if item["artifactId"] == entry["artifact_id"] and item["phase"] == entry["phase"])
            if saved.get("attemptId") != command_id:
                raise
        step = next(item for item in fresh["steps"] if item["artifactId"] == entry["artifact_id"] and item["phase"] == entry["phase"])
        self.adopt_recovery_attempt(fresh, entry, step)
        return "Selected remaining sheets are ready as a separate print attempt"

    def adopt_recovery_attempt(self, job, entry, step):
        attempt_id = checked_id(step.get("attemptId"), "print attempt ID")
        if entry["attempt_id"] == attempt_id:
            return
        if (step.get("state") != "pending" or not step.get("pages") or not step.get("attempts")
                or step["attempts"][-1].get("spoolerId") != entry["spooler_id"]):
            raise StationError("Recovery attempt does not preserve the exact original receipt")
        title = "CLC-" + hashlib.sha256((job["id"] + "/" + entry["artifact_id"] + "/" + entry["phase"] + "/" + attempt_id).encode()).hexdigest()[:32]
        with self.ledger.db:
            self.ledger.db.execute("INSERT OR IGNORE INTO pass_attempts VALUES(?,?,?,?,?)",
                (job["id"], entry["artifact_id"], entry["phase"], entry["attempt_id"] or "original", json.dumps(dict(entry))))
            self.ledger.db.execute("UPDATE passes SET attempt_id=?,pages_json=?,state='pending',title=?,spooler_id=NULL,detail=NULL,cups_started=0 WHERE job_id=? AND artifact_id=? AND phase=?",
                (attempt_id, json.dumps(step["pages"]), title, job["id"], entry["artifact_id"], entry["phase"]))
            self.ledger.db.execute("UPDATE jobs SET payload=?,state='active',detail=?,updated=? WHERE id=?",
                (json.dumps(job), "Operator selected remaining sheets for recovery", time.time(), job["id"]))

    def observe(self, job, entry):
        remote = next((step for step in job.get("steps", []) if step["artifactId"] == entry["artifact_id"]
                       and step["phase"] == entry["phase"]), {})
        matches = [item for item in self.cups.jobs() if item["title"] == entry["title"]]
        if len(matches) != 1:
            self.uncertain(job, entry, "No unique CUPS title match. History may have expired; do not automatically reprint.")
            return
        match = matches[0]
        if entry["spooler_id"] and entry["spooler_id"] != match["id"]:
            self.uncertain(job, entry, "CUPS title and recorded spooler ID disagree")
            return
        state_value = match["state"]
        if state_value in {7, 8}:
            detail = "CUPS canceled or aborted " + match["id"] + "; inspect printed output and select remaining sheets in Printer to recover"
            self.ledger.set_pass(entry, "failed", detail, match["id"])
            self.ledger.set_job(job["id"], "uncertain", detail)
            # Even a confirmed cancellation may have left partially printed
            # paper. Keep the local station held if reporting fails, too.
            self.report(job, entry, "uncertain" if remote.get("state") in {"submitting", "uncertain"} else "failed",
                        spoolerId=match["id"], detail=detail)
            return
        if state_value not in {3, 4, 5, 6, 9}:
            self.uncertain(job, entry, "Unrecognized CUPS job state")
            return
        recovering = entry["state"] in {"intent", "uncertain"} or remote.get("state") == "uncertain"
        if recovering:
            self.ledger.set_pass(entry, entry["state"], spooler_id=match["id"])
            self.report(job, entry, "reconciled", spoolerId=match["id"],
                        resolution="completed" if state_value == 9 else "submitted", detail="Exact unique CUPS title and job ID observed")
        else:
            if remote.get("state") not in {"submitted", "completed"} or remote.get("spoolerId") != match["id"]:
                self.report(job, entry, "submitted", spoolerId=match["id"])
        if state_value == 9:
            if not recovering:
                self.report(job, entry, "completed", spoolerId=match["id"])
            self.ledger.set_pass(entry, "completed", spooler_id=match["id"])
            self.ledger.set_job(job["id"], "active")
        else:
            self.ledger.set_pass(entry, "submitted", spooler_id=match["id"])
            self.ledger.set_job(job["id"], "active", "Waiting for spooler completion: " + match["id"])

    def poll_once(self, allow_submit=True):
        current = self.ledger.current()
        if not current:
            if allow_submit:
                self.refresh_parked()
            if self.ledger.paused():
                return "paused"
            if not allow_submit:
                return "waiting for station management connection"
            recipe_id = loaded_recipe(self.config)
            legacy_proof = recipe_id == CROWNED_LANDSCAPE_RECIPE and recipe_proof(self.config, CROWNED_LANDSCAPE_V1_RECIPE)
            if not (recipe_proof(self.config, recipe_id) or legacy_proof or self.config.get("allow_unverified_printing") is True):
                return "waiting for local printer and cutting proof"
            job = self.client.claim()
            if job is None:
                return "idle"
            self.adopt(job)
            current = self.ledger.current()
            if current is None:
                # A replay of a locally completed/failed job is never a reprint.
                return "already processed"
        job = json.loads(current["payload"])
        recipe_id = job["recipeId"]
        if current["recipe_hash"] != recipe_fingerprint(self.config, recipe_id):
            raise StationError("Local queue/options changed during this job; restore its original recipe before continuing")
        pending = self.ledger.pending(job)
        # A legacy local front completion still surfaces its existing flip hold
        # offline. Deferred sheets only ask for reload after explicit reservation.
        if job.get("workflow") != DEFERRED_WORKFLOW:
            self.waiting_for_refeed(job, pending)
        fresh = self.refresh_job(job)
        if self.retire_canceled_before_cups(job, fresh):
            return "canceled before submission"
        job = fresh
        self.sync_steps(job)
        canceled = self.handle_cancel(job)
        if canceled:
            return canceled
        transitioned = self.deferred_transition(job)
        if transitioned:
            return transitioned
        pending = self.ledger.pending(job)
        unresolved = [entry for entry in self.ledger.passes(job["id"]) if entry["state"] not in PASS_TERMINAL]
        if pending is None and not unresolved:
            if job.get("state") == "canceled":
                self.ledger.set_job(job["id"], "canceled", "Remaining print passes were canceled")
                return "canceled"
            return self.complete_job(job, "All passes confirmed completed or deliberately canceled")
        if job.get("state") in TERMINAL or job.get("state") == "expired":
            if all(entry["state"] == "pending" for entry in self.ledger.passes(job["id"])):
                self.ledger.set_job(job["id"], "canceled", "Job ended on CLC before local submission")
                return "canceled before submission"
            self.ledger.set_job(job["id"], "uncertain", "CLC job ended after printing began; check output and clear paper")
            return "paper clearance required"
        if pending is None:
            raise StationError("No eligible pass in the active saved workflow; reconcile its server state")
        self.heartbeat(job)
        if pending["state"] in {"intent", "submitted", "uncertain"}:
            self.observe(job, pending)
            return "reconciled"
        if pending["state"] == "failed":
            return "paper clearance required"
        if self.waiting_for_refeed(job, pending):
            return "awaiting_refeed"
        if self.ledger.paused():
            return "paused"
        if not allow_submit:
            return "waiting for station management connection"
        artifact = next(item for item in job["artifacts"] if item["id"] == pending["artifact_id"])
        require_loaded_paper(self.config, recipe_id)
        require_recipe_proof(self.config, recipe_id, artifact)
        if pending["phase"] == "backs":
            remote = next((step for step in job.get("steps", []) if step["artifactId"] == pending["artifact_id"]
                           and step["phase"] == "backs"), {})
            if not remote.get("refeedConfirmed"):
                self.report(job, pending, "refeed", detail="Operator explicitly confirmed flip/reload on this Mac")
            self.ledger.set_job(job["id"], "active")
        self.cups.doctor()
        health = self.cups.status()
        if not health.get("ok") and health.get("known") is True:
            self.ledger.set_job(job["id"], "active", "Waiting for printer paper or another device fault to be cleared; no submission was made")
            return "waiting for printer attention"
        directory = private_directory(self.ledger.directory / job["id"])
        path = directory / (artifact["id"] + ".pdf")
        if not path.exists() and shutil.disk_usage(directory).free < artifact["size"] + 64 * 1024 * 1024:
            raise StationError("Not enough free disk space for the verified PDF")
        def download_heartbeat():
            self.heartbeat(job)
            if self.management:
                self.management.sync(check_printer=False)
        self.client.download(artifact, path, download_heartbeat)
        self.heartbeat(job)
        # A large PDF may take several minutes to download. Refresh operator
        # controls immediately before any submission intent is committed.
        if self.management:
            self.management.sync(check_printer=False)
        if self.ledger.paused():
            return "paused"
        health = self.cups.status()
        if not health.get("ok") and health.get("known") is True:
            return "waiting for printer attention"
        # This transaction commits before the network submission authorization,
        # and both are durable before the local spooler is contacted.
        self.ledger.set_pass(pending, "intent")
        try:
            reply = self.report(job, pending, "submitting", detail="Durable local intent recorded before lp")
            if reply.get("replayed"):
                self.uncertain(job, pending, "Submission authorization was replayed; reconcile CUPS before proceeding")
                return "uncertain"
            # Commit before calling lp. A crash or timeout after this point is
            # always a possible physical attempt, even without a spooler ID.
            self.ledger.write("UPDATE passes SET cups_started=1 WHERE job_id=? AND artifact_id=? AND phase=?",
                              (job["id"], pending["artifact_id"], pending["phase"]))
            selected = {**artifact, "_selected_pages": json.loads(pending["pages_json"])} if pending["pages_json"] else artifact
            spooler_id = self.cups.submit(selected, pending["phase"], pending["title"], path, recipe_id=recipe_id)
            self.ledger.set_pass(pending, "submitted", spooler_id=spooler_id)
        except (StationError, OSError, subprocess.TimeoutExpired) as error:
            if all(entry["cups_started"] == 0 for entry in self.ledger.passes(job["id"])):
                try:
                    if self.retire_canceled_before_cups(job, self.client.get_job(job["id"])):
                        return "canceled before submission"
                except (StationError, OSError, ValueError):
                    pass  # A failed lookup cannot establish that nothing printed.
            self.uncertain(job, pending, "Submission outcome uncertain: " + str(error))
            return "uncertain"
        # A reporting failure leaves the local submitted ID durable. The next
        # poll reconciles it and retries the same event, without calling lp again.
        self.report(job, pending, "submitted", spoolerId=spooler_id)
        return "submitted " + spooler_id

    def resume(self, job_id):
        checked_id(job_id, "job ID")
        row = self.ledger.db.execute("SELECT state FROM jobs WHERE id=?", (job_id,)).fetchone()
        if not row or row["state"] != "awaiting_refeed":
            raise StationError("This job is not waiting for an operator refeed")
        saved = self.ledger.db.execute("SELECT payload FROM jobs WHERE id=?", (job_id,)).fetchone()
        job = json.loads(saved["payload"])
        entry = self.ledger.pending(job)
        if not entry or entry["phase"] != "backs" or entry["state"] != "pending":
            raise StationError("No unsubmitted back pass is eligible for refeed")
        require_loaded_paper(self.config, job["recipeId"])
        self.ledger.write("UPDATE passes SET resume_requested=1 WHERE job_id=? AND artifact_id=? AND phase='backs'",
                          (job_id, entry["artifact_id"]))

    def release(self, job_id, paper_cleared):
        checked_id(job_id, "job ID")
        row = self.ledger.current()
        if not paper_cleared or not row or row["id"] != job_id or row["state"] != "uncertain":
            raise StationError("Only a blocked uncertain job can be released after clearing paper and unsafe CUPS jobs")
        original = json.loads(row["payload"])
        job = self.client.get_job(job_id)
        if (not isinstance(job, dict) or job.get("id") != job_id
                or job.get("manifestSha256") != original["manifestSha256"] or job.get("claimToken") != original["claimToken"]):
            raise StationError("Server job identity changed; refusing to release")
        if job.get("cancelRequested"):
            raise StationError("Finish this saved cancellation through its exact paper-clearance controls in CLC")
        detail = "Operator checked output, cleared paper and unsafe CUPS jobs; abandon without automatic reprint"
        if job.get("state") not in TERMINAL and job.get("state") != "expired":
            entry = self.ledger.pending(job)
            remote = next((step for step in job.get("steps", []) if entry is not None
                           and step["artifactId"] == entry["artifact_id"] and step["phase"] == entry["phase"]
                           and step["state"] not in PASS_TERMINAL), None)
            if remote is None:
                raise StationError("CLC has no remaining pass to release")
            if remote["state"] in {"submitting", "submitted", "uncertain"}:
                job = self.report(job, entry, "reconciled", resolution="abandoned", paperCleared=True, detail=detail)["job"]
            elif remote["state"] == "pending":
                # Authorization may have been rejected before lp was called.
                # There is no disputed server intent to reconcile in that case.
                job = self.report(job, entry, "failed", detail=detail)["job"]
                if job.get("state") == "uncertain":
                    # Earlier passes may already have printed. CLC deliberately
                    # holds their paper until this same explicit clearance is
                    # recorded as an abandoned reconciliation.
                    job = self.report(job, entry, "reconciled", resolution="abandoned", paperCleared=True, detail=detail)["job"]
            else:
                raise StationError("CLC pass is not eligible for release")
        if job.get("state") not in TERMINAL and job.get("state") != "expired":
            raise StationError("CLC has not confirmed release; this station remains blocked")
        self.ledger.set_job(job_id, "failed", detail)

    def cleanup(self):
        # Cap legacy retention settings without rewriting private configuration.
        cutoff = time.time() - min(self.config["retention_days"], PDF_RETENTION_DAYS) * 86400
        # Visit only present job folders. Permanent receipts can outlive their PDFs
        # by years. Never infer a terminal state from age, pass dates or CUPS.
        for directory in self.ledger.directory.iterdir():
            job_id = directory.name
            if (not ID.fullmatch(job_id) or job_id.lower() in {"app", "proofs"}
                    or directory.is_symlink() or not directory.is_dir()):
                continue
            row = self.ledger.db.execute("SELECT state,payload,updated FROM jobs WHERE id=?", (job_id,)).fetchone()
            if row is None or row["state"] not in TERMINAL:
                continue
            try:
                payload = json.loads(row["payload"])
            except ValueError:
                continue
            if not isinstance(payload, dict) or payload.get("id") != job_id:
                continue
            generated = payload.get("generatedAt")
            if generated is not None:
                try:
                    stamp = datetime.datetime.fromisoformat(generated.replace("Z", "+00:00"))
                    if stamp.tzinfo is None or stamp.timestamp() > cutoff:
                        continue
                except (AttributeError, ValueError, OverflowError):
                    continue
            # Only remove recorded PDF downloads. Leave receipts, proofs and any
            # unfamiliar files untouched, even if they share the job directory.
            names = {entry["artifact_id"] + ".pdf" for entry in self.ledger.passes(job_id)}
            descriptor = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                removed = False
                for name in names.intersection(os.listdir(descriptor)):
                    info = os.stat(name, dir_fd=descriptor, follow_symlinks=False)
                    if not stat.S_ISREG(info.st_mode):
                        continue
                    # Older servers omitted generatedAt. Both the download and
                    # the terminal transition occurred after generation.
                    if generated is None and min(info.st_mtime, row["updated"]) > cutoff:
                        continue
                    os.unlink(name, dir_fd=descriptor)
                    removed = True
                if removed and not os.listdir(descriptor):
                    directory.rmdir()
            finally:
                os.close(descriptor)


def dry_run(config, job):
    checked_job(job, config)
    cups = Cups(config)
    commands = []
    for artifact in job["artifacts"]:
        for phase in (["fronts", "backs"] if artifact["kind"] == "dfc" else ["fronts"]):
            path = Path(config["state_dir"]).expanduser() / job["id"] / (artifact["id"] + ".pdf")
            commands.append({"artifact": artifact["id"], "phase": phase,
                             "requires_operator_refeed": phase == "backs",
                             "argv": cups.args(artifact, phase, "CLC-DRY-RUN", path, recipe_id=job["recipeId"])})
    if job.get("sheetPacking") == DOUBLE_FACED_FIRST:
        commands.sort(key=lambda entry: entry["requires_operator_refeed"])
    return {"dry_run": True, "claimed_jobs": 0, "spooler_submissions": 0, "commands": commands}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version", action="version", version=COMPANION_VERSION)
    parser.add_argument("--config", default="~/.config/clc-print-station/config.json")
    commands = parser.add_subparsers(dest="action", required=True)
    commands.add_parser("self-check", help="Check runtime imports and in-memory SQLite; never load config or contact CLC/CUPS")
    commands.add_parser("doctor", help="Read queue/options and reconciliation support; never print")
    run = commands.add_parser("run", help="Report station health and poll jobs; only verified, unpaused recipes can print")
    run.add_argument("--once", action="store_true")
    commands.add_parser("status", help="Show local durable job states")
    commands.add_parser("pause", help="Stop accepting/submitting new passes; do not cancel CUPS jobs")
    commands.add_parser("unpause", help="Allow the worker to accept/submit passes again")
    resume = commands.add_parser("resume", help="Confirm the DFC paper has been flipped and reloaded")
    resume.add_argument("job_id")
    release = commands.add_parser("release", help="Release a blocked job after checking output and clearing the paper")
    release.add_argument("job_id")
    release.add_argument("--paper-cleared", action="store_true", required=True)
    dry = commands.add_parser("dry-run", help="Preview a local claimed-job fixture; makes no network/CUPS calls")
    dry.add_argument("--manifest", required=True)
    launch = commands.add_parser("write-launch-agent", help="Write a launchd plist; do not install/load it")
    launch.add_argument("--output", required=True)
    token = commands.add_parser("set-token", help="Store the server's station token via a hidden prompt")
    token.add_argument("--file", required=True)
    args = parser.parse_args(argv)
    os.umask(0o077)
    if args.action == "self-check":
        import ssl
        from clc_station_control import StationControl
        managed = False
        try:
            import clc_station_manager
            managed = callable(clc_station_manager.managed_status)
        except ImportError:
            pass
        ssl.create_default_context()
        with sqlite3.connect(":memory:") as connection:
            connection.execute("CREATE TABLE runtime_check(id INTEGER PRIMARY KEY)")
            connection.execute("INSERT INTO runtime_check VALUES(1)")
            if connection.execute("SELECT id FROM runtime_check").fetchone()[0] != 1:
                raise StationError("SQLite runtime check failed")
        if not callable(StationControl):
            raise StationError("Station controls are unavailable")
        print(json.dumps({"version": COMPANION_VERSION, "protocolVersion": 1,
                          "managedRuntime": managed, "networkRequests": 0, "printerSubmissions": 0}))
        return
    if args.action == "set-token":
        import getpass
        secret = getpass.getpass("CLC station token: ").strip()
        if len(secret) < 32 or any(c.isspace() for c in secret):
            raise StationError("Token must contain at least 32 characters and no whitespace")
        path = Path(args.file).expanduser()
        private_directory(path.parent)
        descriptor = os.open(str(path), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(descriptor, "w") as stream:
            stream.write(secret + "\n")
            stream.flush()
            os.fsync(stream.fileno())
        print("Token stored privately; no printer settings changed.")
        return
    config = load_config(args.config)
    if args.action == "dry-run":
        job = json.loads(Path(args.manifest).expanduser().read_text())
        print(json.dumps(dry_run(config, job.get("job", job)), indent=2))
        return
    if args.action == "doctor":
        print(json.dumps(Cups(config).doctor(), indent=2))
        return
    if args.action == "write-launch-agent":
        state = private_directory(config["state_dir"])
        plist = {"Label": "local.clc.print-station", "RunAtLoad": True, "KeepAlive": True,
                 "ProgramArguments": [str(Path(sys.executable).resolve()), str(HERE / "clc_print_station.py"),
                                      "--config", str(Path(args.config).expanduser().absolute()), "run"],
                 "ThrottleInterval": 15, "StandardOutPath": str(state / "worker.log"),
                 "StandardErrorPath": str(state / "worker-error.log")}
        output = Path(args.output).expanduser()
        with output.open("xb") as stream:
            plistlib.dump(plist, stream)
        print("Wrote " + str(output) + "; launchd was not loaded.")
        return
    station = Station(config)
    if args.action == "status":
        jobs = [dict(row) for row in station.ledger.db.execute("SELECT id,state,detail,updated FROM jobs ORDER BY updated DESC LIMIT 20")]
        print(json.dumps({"paused": station.ledger.paused(), "jobs": jobs}, indent=2))
    elif args.action in {"pause", "unpause"}:
        station.ledger.write("INSERT OR REPLACE INTO settings(key,value) VALUES('paused',?)", ("1" if args.action == "pause" else "0",))
        print("Station " + ("paused" if args.action == "pause" else "unpaused") + "; existing CUPS jobs are unchanged.")
    elif args.action == "resume":
        station.resume(args.job_id)
        print("Refeed confirmed. The worker may submit this batch's back pass.")
    elif args.action == "release":
        with station.ledger.worker_lock():
            station.release(args.job_id, args.paper_cleared)
            print("Station released. This job will never be automatically reprinted.")
    elif args.action == "run":
        if sys.platform != "darwin":
            raise StationError("Physical station runs require macOS; use dry-run or tests on other platforms")
        with station.ledger.worker_lock():
            from clc_station_control import StationControl
            station.management = StationControl(station, COMPANION_VERSION)
            last_status = None
            while True:
                connected = False
                try:
                    station.management.sync()
                    connected = True
                except (StationError, OSError, ValueError, subprocess.TimeoutExpired) as error:
                    station.management.event("error", "Station connection: " + str(error))
                if station.management.restart_needed:
                    # Receipts remain durable if the final acknowledgement is
                    # lost. launchd's stable managed launcher selects the version.
                    try:
                        station.management.exchange(station.management.snapshot(), process=False)
                    except (StationError, OSError, ValueError, subprocess.TimeoutExpired):
                        pass
                    return 75
                try:
                    status_text = station.poll_once(allow_submit=connected)
                    station.management.record_poll_error(None)
                    station.cleanup()
                except (StationError, OSError, ValueError, subprocess.TimeoutExpired) as error:
                    station.management.record_poll_error(error)
                    status_text = "Waiting: " + str(error)
                if status_text != last_status:
                    station.management.event("error" if status_text.startswith("Waiting:") else "info", status_text)
                    print(station.management.safe_message(status_text), flush=True)
                    last_status = status_text
                if args.once:
                    break
                time.sleep(config["poll_seconds"])


if __name__ == "__main__":
    # The control module imports shared types; keep one identity when this file
    # is invoked as a script rather than imported by the fake-printer tests.
    sys.modules.setdefault("clc_print_station", sys.modules[__name__])
    try:
        sys.exit(main() or 0)
    except (StationError, OSError, ValueError) as error:
        print("CLC print station: " + str(error), file=sys.stderr)
        sys.exit(1)
    except KeyboardInterrupt:
        sys.exit(0)
