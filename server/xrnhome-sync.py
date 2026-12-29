#!/usr/bin/env python3
"""xrnhome sync server: the home server's copy of the inventory, behind a login.

One JSON document per user (the app's backup format, each item's photo named by its file name)
plus the photos themselves, and the laptop version of the app. The phone and the laptop both
write: each sends all its items after a change, with If-Match. A device that loses that race gets
412, fetches what's here, merges it into its own items and tries again, so the merging all happens
in the app and this server only ever holds whole lists. It also means a phone that never synced
(or was reinstalled) can't wipe the copy here by accident: it has to restore it, merge with it, or
say on purpose that its own items replace it (If-Match: *). Made to run on a small home server
next to Radicale, published under a path (/xrnhome) by a reverse proxy such as Tailscale Funnel,
which may or may not strip that prefix.
Standard library only, plus `bcrypt` to read the htpasswd file the other sync servers read.

    GET  /state               200, the document; ETag: "<version>" (0 while there is none);
                              X-Writes: "<version>:<id>, ..." for the last KEEP_WRITES writes
                              that came with an id, oldest first
                              If-None-Match: "<version>" -> 304 when unchanged
    PUT  /state               needs If-Match: "<version>" (or "*"); 200 with the new ETag, or
                              412 if the copy here isn't the one the device last saw.
                              X-Write-Id: an id the device picked for this write (optional)
                              The body may come gzipped (Content-Encoding: gzip), and /state
                              answers say so (Accept-Encoding: gzip) for a device to know it can
    GET  /photos              the names of the photos kept here, as a JSON list
    PUT  /photos/<name>       a photo's bytes; 507 once the user's photos would pass MAX_PHOTOS
                              or MAX_PHOTOS_BYTES
    GET  /photos/<name>       a photo
    GET  /health              200 "ok", no login (for monitoring)
    GET  /update/<file>       releases from scripts/release.mjs, in <data>/update: app.json and
                              the .apk it names; both need the login
    GET  /  (and what it asks for)
                              the laptop version, from `release.mjs --web`, in <data>/web. It
                              needs the login too; without it the page is the sign-in page
                              (401). Its fonts and icon need none
    GET  /sign-in.js          the sign-in page's script, no login
    POST /api/session         with Basic auth and X-Xrn-Client: sets the laptop version's login
                              cookie (below); a device token can't
    DELETE /api/session       signs the browser out, and ends its cookie on every server (below)
    HEAD                      any GET above, answered without its body

Text (the state, the page, its scripts) and the page's fonts go gzipped to a caller that says it
takes that (Accept-Encoding); photos and releases are compressed already and go as they are.

The phone sends Basic auth with every request, or a device token instead of the password,
`Authorization: Bearer xrndev_...`: a login of its own for one device and the services it names,
which the server's owner makes and revokes in device-tokens.json beside the users file (see
DeviceTokens). A token for other services only is answered 403.

The laptop version signs in once, on the sign-in page, and then carries an HttpOnly cookie,
`xrn_session`, so the password is never sent again, nor kept where the browser would send it with
every request. The cookie counts with an `X-Xrn-Client` header, which another site's page can't
send, or alone for what the page's own HTML loads (its files, a photo in an <img>), which can't
send a header; it is SameSite=Strict, so another site's page never carries it. No answer to the
browser asks for Basic, which would bring the browser's own password box back. The cookie is the
one the other sync servers on the host take (xrnhub, xrnloop-sync, xrnrule-sync, xrnimg-sync,
xrnins): signed with `session.key` beside the users file, made by whichever server starts first,
so one sign-in covers them all. A new password ends every session; so does deleting session.key.
Signing out ends that one cookie: its SHA-256 goes on `signed-out.json` beside session.key until
it would have run out, a list every one of those servers writes to and refuses.

Every write keeps the copy it replaces: the last KEEP_VERSIONS of them in history/, and the
first of each day in daily/ for KEEP_DAYS. A photo goes once none of those name it any more, and
it has been here for KEEP_DAYS: the laptop sends a photo as it's picked and the item after, so a
photo nothing names yet may be one whose item is still waiting on a laptop that was shut.

A write's id stays with the copies after it. The server can take a write and its answer still
never reach the device; when the device next fetches, the id tells it which version was its own
write, even once another device has written on top, so it merges against what it sent and doesn't
count what it changed a second time.

    python3 xrnhome-sync.py --data ~/xrnhome-sync/data --users ~/.config/xrn-sync/users
"""
import argparse
import base64
import fcntl
import gzip
import hashlib
import hmac
import ipaddress
import json
import os
import re
import shutil
import sys
import threading
import time
import zlib
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MAX_BODY = 8 * 1024 * 1024
MAX_PHOTO = 15 * 1024 * 1024
# How many lists and objects deep a snapshot may go. The app's own nest a handful; json.dump gives
# up near a thousand (the recursion limit), while json.loads takes thousands, more on Python 3.14.
MAX_DEPTH = 64
# One user's photos, all told. Each copy of the items is capped (MAX_BODY, and only so many are
# kept), but photos weren't: a client could fill the disk every other service on the phone shares.
MAX_PHOTOS = 5000
MAX_PHOTOS_BYTES = 1024 * 1024 * 1024
FAIL_DELAY_S = 2  # after a wrong password, as Radicale does
MAX_HELD = 8  # wrong logins held for FAIL_DELAY_S at once; any more are answered at once
AUTH_CACHE_S = 600  # a bcrypt check costs ~0.3s on a phone; don't pay it per request
FAIL_LIMIT = 10  # different wrong logins from one address within FAIL_WINDOW_S, then 429 until they age out
FAIL_WINDOW_S = 15 * 60
KEEP_VERSIONS = 20
KEEP_DAYS = 60
# What a PUT /state may come in (RFC 7694). A device sends its copy gzipped only to a server that
# says so, as one from before would refuse it.
TAKES_GZIP = {"Accept-Encoding": "gzip"}
KEEP_WRITES = 100  # write ids handed back with the state (see X-Writes)
PRUNE_EVERY_S = 86400  # photos are swept at most this often per user: it reads every kept copy
PHOTO_GRACE_S = KEEP_DAYS * 86400  # a photo this new stays even if nothing names it yet
PREFIX = "/xrnhome"
SESSION_COOKIE = "xrn_session"
SESSION_S = 30 * 86400
USER_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}")
# The same rule as the app's isSafePhotoName: a plain file name, no path, no leading dot.
PHOTO_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,99}")
PHOTO_TYPES = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".heic": "image/heic",
    ".heif": "image/heif",
    ".gif": "image/gif",
}
WRITE_ID = re.compile(r"[A-Za-z0-9._-]{1,64}")
UPDATE_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*\.(?:json|apk)")
UPDATE_TYPES = {
    ".json": "application/json; charset=utf-8",
    ".apk": "application/vnd.android.package-archive",
}
# Plain relative paths, each part a name that doesn't start with a dot.
WEB_PATH = re.compile(r"[A-Za-z0-9_@+~-][A-Za-z0-9._@+~-]*(?:/[A-Za-z0-9_@+~-][A-Za-z0-9._@+~-]*)*")
WEB_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".ico": "image/x-icon",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".svg": "image/svg+xml",
    ".ttf": "font/ttf",
    ".otf": "font/otf",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
}
# What gzip makes about half as big, or less, from GZIP_FROM bytes on: below that the headers cost as
# much as it saves. Photos, the APK and WOFF2 are compressed already.
GZIP_TYPES = ("text/", "application/json", "image/svg+xml", "font/ttf", "font/otf")
GZIP_FROM = 1024
# Whatever the app needs and nothing from anywhere else. Styles are inline because that's how
# react-native-web works; fetching data: and blob: is how a picked photo gets read to be sent.
WEB_CSP = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
           "img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' data: blob:; "
           "base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
# What the sign-in page loads from the laptop version's folder: the family's font and the icon.
PUBLIC_WEB = re.compile(r"fonts/[A-Za-z0-9._-]+\.woff2|favicon\.ico")
# Their names change with their contents, so a copy never goes stale. Behind a login, so never
# in a shared cache.
FOREVER = "private, max-age=31536000, immutable"
SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
}

args = None
lock = threading.Lock()  # state.json, history/ and daily/
photo_lock = threading.Lock()
auth_cache = {}  # sha256(user:password) -> (user, expires, users-file mtime)
refused = {}  # sha256(user:password) -> (expires, users-file mtime) of a login found wrong: see check_login
fail_lock = threading.Lock()
fail_settled = threading.Condition(fail_lock)  # a login being checked has been settled
# client address -> {sha256 of a wrong Authorization: (monotonic time it last came, user name it tried)}
failures = {}
checking = {}  # client address -> how many of its logins are being checked right now
held = threading.BoundedSemaphore(MAX_HELD)
pruned = {}  # user -> time.monotonic() of the last photo sweep
answers = {}  # user -> the StateAnswer their state.json gives as it is now
devices = None  # DeviceTokens, made on first use: see device_tokens()
session_key = b""  # signs the laptop version's login cookies; see load_session_key()
signed_out_lock = threading.Lock()
signed_out_seen = None  # the signed-out.json (path, inode, mtime, size) signed_out_list was read from
signed_out_list = {}  # sha256 of a signed-out cookie -> when it would have run out; see signed_out()


def users_mtime():
    try:
        return os.stat(args.users).st_mtime
    except OSError:
        return 0


def basic_login(header):
    """(user, password) from `Authorization: Basic ...`, or (None, None)."""
    if not header or not header.startswith("Basic "):
        return None, None
    try:
        user, _, password = base64.b64decode(header[6:]).decode("utf-8").partition(":")
    except Exception:
        return None, None
    return user, password


def cached_login(header):
    """The user name for a login already found right (the auth cache), else None: no check."""
    user, password = basic_login(header)
    if user is None:
        return None
    hit = auth_cache.get(hashlib.sha256(f"{user}:{password}".encode()).hexdigest())
    return hit[0] if hit and hit[1] > time.time() and hit[2] == users_mtime() else None


def check_login(header):
    """The user name for a valid `Authorization: Basic ...`, else None."""
    user, password = basic_login(header)
    if user is None or not USER_NAME.fullmatch(user):  # it names a folder here
        return None
    key = hashlib.sha256(f"{user}:{password}".encode()).hexdigest()
    mtime = users_mtime()
    hit = auth_cache.get(key)
    if hit and hit[1] > time.time() and hit[2] == mtime:
        return hit[0]
    # A login already found wrong is wrong still, until the users file changes. A device sending
    # the password from before it was changed counts once against the lockout (settle_guess), but
    # each of its tries ran bcrypt again, a third of a second of the old phone's CPU every time.
    no = refused.get(key)
    if no and no[0] > time.time() and no[1] == mtime:
        return None
    import bcrypt  # only needed once someone logs in

    try:
        checked, spare = False, None
        with open(args.users, encoding="utf-8") as f:
            for line in f:
                name, _, hashed = line.strip().partition(":")
                spare = hashed or spare
                if name == user and hashed:
                    checked = True
                    if bcrypt.checkpw(password.encode(), hashed.encode()):
                        auth_cache[key] = (user, time.time() + AUTH_CACHE_S, mtime)
                        return user
        if not checked and spare:
            # A name that isn't there takes as long as a wrong password for one that is, or
            # the time an answer takes says which names exist. The result is never used.
            bcrypt.checkpw(password.encode(), spare.encode())
        remember_refusal(key, mtime)
    except (OSError, ValueError):
        pass
    return None


def remember_refusal(key, mtime):
    """Notes a login found wrong for the lockout window. Each address gets only FAIL_LIMIT of them
    checked, but many addresses could still fill memory, so past 10,000 the stale ones go, and if
    that isn't enough, all of them (they are only a saving)."""
    now = time.time()
    if len(refused) > 10000:
        for k, (expires, _) in list(refused.items()):
            if expires <= now:
                refused.pop(k, None)
        if len(refused) > 10000:
            refused.clear()
    refused[key] = (now + FAIL_WINDOW_S, mtime)


# ---- the laptop version's sign-in cookie --------------------------------------------------------
# As xrnloop-sync, xrnrule-sync, xrnins and xrnhub (hublib/login.py) have it: the same cookie, key
# and list of sign-outs, so a cookie one of them made signs in here and a sign-out anywhere counts.


def load_session_key():
    """The key that signs login cookies: random, made on first start next to the users file by
    whichever server reading that file gets there first, so each takes the others' cookies."""
    path = os.path.join(os.path.dirname(args.users), "session.key")
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        pass
    else:
        with os.fdopen(fd, "wb") as f:
            f.write(os.urandom(32))
    for _ in range(50):  # another server may be writing it this very moment
        with open(path, "rb") as f:
            key = f.read()
        if len(key) >= 32:
            return key
        time.sleep(0.1)
    raise SystemExit(f"{path} is too short to sign with")


def password_tag(user):
    """A fingerprint of [user]'s password hash, so a new password ends the old sessions."""
    try:
        with open(args.users, encoding="utf-8") as f:
            for line in f:
                name, _, hashed = line.strip().partition(":")
                if name == user and hashed:
                    return hashlib.sha256(hashed.encode()).hexdigest()
    except OSError:
        pass
    return None


def session_mac(body, tag):
    return hmac.new(session_key, f"{body}|{tag}".encode(), hashlib.sha256).hexdigest()


def signed_out_path():
    """The cookies signed out on any server that shares the users file and session.key:
    {sha256 of the cookie: when it would have run out}, beside them."""
    return os.path.join(os.path.dirname(args.users), "signed-out.json")


def read_signed_out(path):
    """signed-out.json's list: {} with no file, None (and a line in the log) for one that can't be read."""
    try:
        with open(path, encoding="utf-8") as f:
            doc = json.load(f)
        if not isinstance(doc, dict):
            raise ValueError("not a JSON object")
    except FileNotFoundError:
        return {}
    except (OSError, ValueError, RecursionError) as e:  # ValueError: also bad UTF-8
        sys.stderr.write(f"{path} can't be read, so the sign-outs read before it hold: {e}\n")
        return None
    return {k: v for k, v in doc.items() if isinstance(k, str) and isinstance(v, (int, float))}


def signed_out():
    """The list as the file has it now, read again only when it has changed, so a sign-out on
    another server counts here from the next request. A file that can't be read keeps the last list."""
    global signed_out_seen, signed_out_list
    path = signed_out_path()
    try:
        st = os.stat(path)
        now = (path, st.st_ino, st.st_mtime_ns, st.st_size)
    except FileNotFoundError:
        now = (path, None)
    except OSError as e:
        now = (path, "unreadable", e.errno)
    with signed_out_lock:
        if now != signed_out_seen:
            signed_out_seen = now
            listed = {} if now[1] is None else read_signed_out(path)
            if listed is not None:
                signed_out_list = listed
        return signed_out_list


def sign_out(token):
    """Puts a cookie on the list, dropping what has run out. Under an flock on signed-out.json.lock,
    with the file read again inside it, so two servers signing out at once both keep theirs; written
    whole to a new file that then takes the old one's place."""
    global signed_out_seen, signed_out_list
    path = signed_out_path()
    lock_fd = os.open(f"{path}.lock", os.O_RDWR | os.O_CREAT, 0o600)
    try:
        fcntl.flock(lock_fd, fcntl.LOCK_EX)
        listed = read_signed_out(path)
        if listed is None:
            listed = dict(signed_out_list)
        listed[hashlib.sha256(token.encode()).hexdigest()] = int(token.split(".")[1])
        now = time.time()
        kept = {k: v for k, v in listed.items() if v >= now}  # run out: refused anyway
        tmp = f"{path}.{os.getpid()}.{threading.get_ident()}.tmp"
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(kept, f, separators=(",", ":"))
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
        st = os.stat(path)
        with signed_out_lock:
            signed_out_seen, signed_out_list = (path, st.st_ino, st.st_mtime_ns, st.st_size), kept
    finally:
        os.close(lock_fd)  # and with it the flock


def make_session(user):
    """A login cookie's value for [user]: who, until when, and a signature over both."""
    who = base64.urlsafe_b64encode(user.encode()).decode().rstrip("=")
    tag = password_tag(user)
    expires = int(time.time()) + SESSION_S
    # A cookie is made from the name, the second it runs out and the password alone, so one made in
    # the second the same one was signed out (here or on another server) would be that cookie. It
    # runs out a second later instead, which keeps the format every server reads.
    listed = signed_out()
    while True:
        body = f"{who}.{expires}"
        token = f"{body}.{session_mac(body, tag)}"
        if hashlib.sha256(token.encode()).hexdigest() not in listed:
            return token
        expires += 1


def session_token(cookie_header):
    """The login cookie's value in a Cookie header, or ""."""
    token = ""
    for part in (cookie_header or "").split(";"):
        name, _, value = part.strip().partition("=")
        if name == SESSION_COOKIE:
            token = value
    return token


def check_session(cookie_header):
    """The user a request's login cookie names, if it's ours, unexpired, not signed out and the
    password unchanged."""
    token = session_token(cookie_header)
    try:
        who, expires, mac = token.split(".")
        user = base64.urlsafe_b64decode(who + "=" * (-len(who) % 4)).decode("utf-8")
        if int(expires) < time.time():
            return None
    except ValueError:  # also a bad base64 or UTF-8
        return None
    if not USER_NAME.fullmatch(user):  # it names a folder here
        return None
    if hashlib.sha256(token.encode()).hexdigest() in signed_out():
        return None
    tag = password_tag(user)
    if tag is None:
        return None
    try:
        return user if hmac.compare_digest(session_mac(f"{who}.{expires}", tag), mac) else None
    except TypeError:  # a mac that isn't ASCII
        return None


def end_session(cookie_header):
    """Signs out the session a request's cookie carries, on every server that takes it, until it
    would have run out anyway. The user it was, or None when it was no session of ours."""
    user = check_session(cookie_header)
    if not user:
        return None
    try:
        sign_out(session_token(cookie_header))
    except OSError as e:
        sys.stderr.write(f"sign-out not kept: {e!r}\n")
    return user


def session_cookie(value, max_age):
    # Path=/: the other servers' pages on the host take the same cookie.
    return f"{SESSION_COOKIE}={value}; Path=/; Max-Age={max_age}; HttpOnly; Secure; SameSite=Strict"


# ---- device logins ----------------------------------------------------------------------------
# The same block is in every xrn sync server that reads the shared users file.

DEVICE_TOKEN = re.compile(r"xrndev_([0-9a-f]{8})_([A-Za-z0-9_-]{43})")
DEVICE_USER = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}")
DEVICE_HASH = re.compile(r"[0-9a-f]{64}")
DEVICE_SEEN_S = 600  # when a device was last here is written down at most this often
DEVICE_SPARE = "0" * 64  # what a token whose id isn't listed is held against, so it takes as long


class DeviceTokens:
    """Device logins: `Authorization: Bearer xrndev_<id>_<secret>`, one per device, each for the
    services it names. The server's owner makes and revokes them in device-tokens.json, beside the
    users file, which no server writes:

        {"tokens": [{"id": "<8 hex>", "user": "alex", "device": "laptop",
                     "services": ["xrnloop", "xrnrule"], "sha256": "<SHA-256 of the secret, hex>",
                     "created": <unix seconds>}]}

    Only the secret's SHA-256 is kept, so a copy of the file signs no one in; the secret is 32
    random bytes, which no guessing reaches, so no bcrypt is paid per request. The file is read
    again whenever it (or the users file) changes, so a revoked token is refused from its next
    request on. One that can't be read lets no token in; the password still works. A token signs
    in as its user only while the users file lists them, and only to the services it names. When
    each was last used here goes to device-seen/<service>.json beside it, at most every
    DEVICE_SEEN_S, never on every request."""

    def __init__(self, users_path, service):
        folder = os.path.dirname(os.path.abspath(users_path))
        self.path = os.path.join(folder, "device-tokens.json")
        self.seen_path = os.path.join(folder, "device-seen", f"{service}.json")
        self.users_path = users_path
        self.service = service
        self.lock = threading.Lock()
        self.stamps = None  # the two files' (inode, mtime, size) [tokens] was read from
        self.tokens = {}  # id -> entry, of users the users file lists
        self.seen = None  # id -> unix seconds, as device-seen/<service>.json has them

    @staticmethod
    def stamp(path):
        try:
            st = os.stat(path)
            return st.st_ino, st.st_mtime_ns, st.st_size
        except FileNotFoundError:
            return None
        except OSError as e:
            return "unreadable", e.errno

    def current(self):
        """The tokens as the files say now, read again only when one of them has changed."""
        stamps = (self.stamp(self.path), self.stamp(self.users_path))
        with self.lock:
            if stamps == self.stamps:
                return self.tokens
        tokens = {}
        if stamps[0] is not None:
            try:
                with open(self.path, encoding="utf-8") as f:
                    doc = json.load(f)
                listed = doc.get("tokens") if isinstance(doc, dict) else None
                if not isinstance(listed, list):
                    raise ValueError("not a list of tokens")
                users = set()
                with open(self.users_path, encoding="utf-8") as f:
                    for line in f:
                        name, _, hashed = line.strip().partition(":")
                        if hashed:
                            users.add(name)
                for t in listed:
                    if not isinstance(t, dict):
                        continue
                    token_id, user, services, digest = t.get("id"), t.get("user"), t.get("services"), t.get("sha256")
                    if (isinstance(token_id, str) and isinstance(digest, str) and DEVICE_HASH.fullmatch(digest)
                            and isinstance(user, str) and DEVICE_USER.fullmatch(user) and user in users
                            and isinstance(services, list)):
                        tokens[token_id] = {"user": user, "sha256": digest,
                                            "services": {s for s in services if isinstance(s, str)}}
            except (OSError, ValueError, RecursionError) as e:  # ValueError: also bad UTF-8
                sys.stderr.write(f"{self.path} can't be read, so no device token signs in: {e}\n")
                tokens = {}
        with self.lock:
            self.stamps, self.tokens = stamps, tokens
        return tokens

    def check(self, header):
        """(user, False) for a device token that signs in here; (None, True) for a right one that
        is for other services only; (None, False) for anything else: no device token, or a wrong
        or revoked one."""
        if not header or not header.startswith("Bearer "):
            return None, False
        m = DEVICE_TOKEN.fullmatch(header[7:].strip())
        if not m:
            return None, False
        token_id, secret = m.groups()
        entry = self.current().get(token_id)
        right = hmac.compare_digest(hashlib.sha256(secret.encode()).hexdigest(),
                                    entry["sha256"] if entry else DEVICE_SPARE)
        if not (entry and right):
            return None, False
        if self.service not in entry["services"]:
            return None, True
        self.note(token_id)
        return entry["user"], False

    def note(self, token_id):
        """Writes down that [token_id] was here now, if it last was DEVICE_SEEN_S ago or more."""
        now = int(time.time())
        with self.lock:
            if self.seen is None:
                try:
                    with open(self.seen_path, encoding="utf-8") as f:
                        doc = json.load(f)
                    self.seen = {k: v for k, v in doc.items() if isinstance(v, int)} if isinstance(doc, dict) else {}
                except (OSError, ValueError, RecursionError):
                    self.seen = {}
            if now - self.seen.get(token_id, 0) < DEVICE_SEEN_S:
                return
            # Revoked ones go; the file holds no more than the tokens there are.
            self.seen = {k: v for k, v in self.seen.items() if k in self.tokens}
            self.seen[token_id] = now
            try:
                os.makedirs(os.path.dirname(self.seen_path), mode=0o700, exist_ok=True)
                tmp = f"{self.seen_path}.{os.getpid()}.tmp"
                fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
                with os.fdopen(fd, "w", encoding="utf-8") as f:
                    json.dump(self.seen, f, separators=(",", ":"))
                    f.flush()
                    os.fsync(f.fileno())
                os.replace(tmp, self.seen_path)
            except OSError as e:  # the login counts all the same
                sys.stderr.write(f"{self.seen_path} not written: {e}\n")


def device_tokens():
    """The device logins beside the users file in use."""
    global devices
    if devices is None or devices.users_path != args.users:
        devices = DeviceTokens(args.users, "xrnhome")
    return devices


def client_address(handler):
    """Who a wrong login is counted for. Behind the local proxy (Funnel) that's the last
    X-Forwarded-For hop, the one the proxy added: anything before it came from the caller, who
    could make up a new address for every guess. The header is only trusted from a loopback peer,
    for the same reason. An IPv6 address counts as its /64: a line comes with at least that many,
    so counted one by one its owner had a new address for every guess and never reached the limit."""
    peer = handler.client_address[0]
    forwarded = handler.headers.get("X-Forwarded-For")
    addr = forwarded.split(",")[-1].strip() if forwarded and peer in ("127.0.0.1", "::1") else peer
    try:
        ip = ipaddress.ip_address(addr)
    except ValueError:
        return addr
    if ip.version == 4:
        return addr
    if ip.ipv4_mapped:
        return str(ip.ipv4_mapped)
    return f"{ipaddress.IPv6Address(int(ip) >> 64 << 64)}/64"


def from_another_site(headers):
    """Whether a request came from another site's page. A browser that was once given the password
    in its own sign-in box sends it again with a form any site posts here, and a text/plain form
    body can be JSON. The browser says where the page was in Sec-Fetch-Site; one too old for that
    still sends Origin with a POST, held against this host's name (or the proxy's X-Forwarded-Host).
    The apps send neither, and the laptop version is this host's own page."""
    origin = (headers.get("Origin") or "").strip().lower()
    if origin.startswith(("chrome-extension://", "moz-extension://")):
        return False
    site = (headers.get("Sec-Fetch-Site") or "").strip().lower()
    if site:
        return site in ("cross-site", "same-site")
    scheme, _, host = origin.partition("://")
    if scheme not in ("http", "https"):
        return False  # no Origin, or "null"
    ours = [headers.get("Host") or "", *(headers.get("X-Forwarded-Host") or "").split(",")]
    return host_key(host) not in {host_key(h) for h in ours if h.strip()}


def host_key(host):
    """A host as Origin and Host both write it: lower case, without the default port."""
    return host.strip().lower().removesuffix(":443").removesuffix(":80")


def recent_failures(addr, now):
    """This address's wrong logins within FAIL_WINDOW_S; older ones are forgotten. Under fail_lock."""
    recent = {k: f for k, f in failures.get(addr, {}).items() if now - f[0] < FAIL_WINDOW_S}
    if recent:
        failures[addr] = recent
    else:
        failures.pop(addr, None)
    return recent


def locked_out(addr):
    """Whether the address has used up its wrong logins."""
    with fail_lock:
        return len(recent_failures(addr, time.monotonic())) >= FAIL_LIMIT


def reserve_guess(addr, header):
    """Waits for a place to check a login from this address in; False once the address has used up
    its wrong logins. A login being checked holds a place until settle_guess: counted only once
    they had failed, a burst of guesses sent at the same moment was all still under the limit when
    it arrived, and every one of them got checked. It isn't a wrong login, though: one that finds
    no place waits for it to be settled rather than being turned away, so two devices signing in at
    once never lock each other out. A wrong login sent again needs no place, since it is counted
    already (see settle_guess)."""
    key = hashlib.sha256(header.encode()).hexdigest()
    with fail_settled:
        now = time.monotonic()
        if len(failures) > 10000:  # a flood from many addresses: forget the stale ones
            for a in [a for a, fs in failures.items() if now - max((f[0] for f in fs.values()), default=0) >= FAIL_WINDOW_S]:
                del failures[a]
        while True:
            recent = recent_failures(addr, time.monotonic())
            if len(recent) >= FAIL_LIMIT:
                return False
            if key in recent or len(recent) + checking.get(addr, 0) < FAIL_LIMIT:
                checking[addr] = checking.get(addr, 0) + 1
                return True
            fail_settled.wait(1)


def settle_guess(addr, header, right):
    """A login reserve_guess let through has been checked. A wrong one counts against the address,
    under the name it tried; the same one again counts once: that's a device still sending the
    password from before it was changed, not someone guessing, and counting each of its tries
    would lock the address out, which behind Funnel can be the whole household's. A right one
    clears that name's mistakes from this address, and no one else's: a device signing in mustn't
    give a guesser behind the same address its guesses back. None (a login already found right, a
    check that broke) settles nothing."""
    name = (basic_login(header)[0] or "")[:64]
    with fail_settled:
        left = checking.get(addr, 1) - 1
        if left > 0:
            checking[addr] = left
        else:
            checking.pop(addr, None)
        if right is False:
            failures.setdefault(addr, {})[hashlib.sha256(header.encode()).hexdigest()] = (time.monotonic(), name)
        elif right:
            kept = {k: f for k, f in failures.get(addr, {}).items() if f[1] != name}
            if kept:
                failures[addr] = kept
            else:
                failures.pop(addr, None)
        fail_settled.notify_all()


def hold_wrong_login():
    """Holds the answer to a wrong login FAIL_DELAY_S, to slow a guesser down. Each held answer is a
    thread, and many connections each sending a bad password parked one apiece on the old phone,
    so at most MAX_HELD are held at a time; past that the lockout is what stops a guesser."""
    if held.acquire(blocking=False):
        try:
            time.sleep(FAIL_DELAY_S)
        finally:
            held.release()


def user_dir(user, *parts):
    return os.path.join(args.data, "users", user, *parts)


def read_doc(path):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def is_state(doc):
    return isinstance(doc, dict) and type(doc.get("version")) is int


def filed_order(history, name):
    """Where a copy in history/ stands, oldest first: when it was filed, then its number. Not the
    number alone: once state.json is put back from an older copy the numbers go backwards, and the
    highest is then the copy that was rolled back from."""
    try:
        filed = os.stat(os.path.join(history, name)).st_mtime_ns
    except OSError:
        filed = 0
    return filed, int(name[:-5])


def newest_kept(user):
    """The newest copy history/ or daily/ keeps, or None."""
    history = user_dir(user, "history")
    for sub, pattern, key in (("history", r"\d+\.json", lambda n: filed_order(history, n)),
                              ("daily", r"\d{4}-\d{2}-\d{2}\.json", lambda n: n)):
        d = user_dir(user, sub)
        names = [n for n in os.listdir(d) if re.fullmatch(pattern, n)] if os.path.isdir(d) else []
        for n in sorted(names, key=key, reverse=True):
            doc = read_doc(os.path.join(d, n))
            if is_state(doc):
                return doc
    return None


def read_state(user):
    """The user's copy: {"version", "updated", "by", "writes", "data"}, version 0 while there is
    none. Under `lock`. One that can't be read (a damaged disk) used to read as "version 0, empty":
    the version count started again, and the next writes took the numbers of the kept copies in
    history/. It is moved aside now, said in the log, and the newest kept copy put in its place,
    older than what the devices have seen, so each of them asks before it follows."""
    path = user_dir(user, "state.json")
    try:
        with open(path, encoding="utf-8") as f:
            doc = json.load(f)
    except FileNotFoundError:
        return {"version": 0, "data": {}}
    except (OSError, ValueError):
        doc = None
    if is_state(doc):
        return doc
    aside = f"{path}.damaged-{datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ')}"
    try:
        os.replace(path, aside)
    except OSError:
        aside = path
    kept = newest_kept(user)
    if kept and aside != path:  # never over the only copy of what couldn't be read
        write_json(path, kept)
    sys.stderr.write(f"{user}: state.json can't be read; kept as {os.path.basename(aside)}, "
                     f"and version {kept['version'] if kept else 0} put in its place\n")
    return kept or {"version": 0, "data": {}}


def nested_within(value, limit):
    """Whether no list or object in [value] sits more than [limit] deep, the outermost being 1.
    Walked with a list of its own, not by recursion, so any depth is measured without a stack."""
    todo = [(value, 1)] if isinstance(value, (dict, list)) else []
    while todo:
        value, depth = todo.pop()
        if depth > limit:
            return False
        for v in value.values() if isinstance(value, dict) else value:
            if isinstance(v, (dict, list)):
                todo.append((v, depth + 1))
    return True


# Half of a UTF-16 pair, as JSON escapes it ("\\ud83d"; a whole emoji may be written so too) or as raw bytes.
MAYBE_HALF = re.compile(rb"\\u[dD][89a-fA-F]|\xed[\xa0-\xbf]")


def whole_text(raw, data):
    """[data], parsed from [raw], with U+FFFD for each half of an emoji. A name cut in the middle of
    one (quick add cuts long lines) is a string to the app and to json.loads, but UTF-8 has no bytes
    for it: writing the file raised, so the device got no answer, then or at any later round."""
    if not MAYBE_HALF.search(raw):
        return data
    whole = json.dumps(data, ensure_ascii=False).encode("utf-16", "surrogatepass").decode("utf-16", "replace")
    return json.loads(whole)


def write_json(path, doc):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


def keep_old(user, cur):
    """Files away the copy a write is about to replace, and drops what's past keeping."""
    if not cur.get("version"):
        return
    history = user_dir(user, "history")
    write_json(os.path.join(history, f"{cur['version']}.json"), cur)
    # The oldest filed go, not the lowest numbers: once state.json is put back from an older copy
    # the numbers go backwards, and the copy just filed was the lowest, so it went at once.
    names = [n for n in os.listdir(history) if re.fullmatch(r"\d+\.json", n)]
    names.sort(key=lambda n: filed_order(history, n))
    for n in names[:-KEEP_VERSIONS]:
        os.remove(os.path.join(history, n))

    daily = user_dir(user, "daily")
    day = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    if not os.path.exists(os.path.join(daily, f"{day}.json")):
        write_json(os.path.join(daily, f"{day}.json"), cur)
    days = sorted(n for n in os.listdir(daily) if re.fullmatch(r"\d{4}-\d{2}-\d{2}\.json", n))
    for n in days[:-KEEP_DAYS]:
        os.remove(os.path.join(daily, n))


def photos_named(doc):
    data = (doc or {}).get("data")
    items = data.get("items") if isinstance(data, dict) else None
    if not isinstance(items, list):
        return set()
    return {i["photo"] for i in items if isinstance(i, dict) and isinstance(i.get("photo"), str)}


def file_stamp(path):
    """What changes whenever the file is written again (they're swapped in by rename), or None."""
    try:
        st = os.stat(path)
        return st.st_ino, st.st_mtime_ns, st.st_size
    except OSError:
        return None


class StateAnswer:
    """What GET /state says while state.json is one file, kept until it is written again. An open
    app or page asks every 30 seconds, and to say that nothing had changed the whole file, most of
    a megabyte, was read and parsed under `lock` each time."""

    def __init__(self, stamp, doc):
        self.stamp = stamp
        self.version = str(doc["version"])
        self.body = json.dumps(doc.get("data") or {}, ensure_ascii=False, separators=(",", ":")).encode()
        self.packed_body = None
        writes = ", ".join(f"{v}:{i}" for v, i in doc.get("writes") or [])
        self.headers = {"ETag": f'"{self.version}"', "X-Updated": doc.get("updated", ""), **TAKES_GZIP,
                        **({"X-Writes": writes} if writes else {})}

    def packed(self):
        """The body gzipped, once however often it is sent."""
        if self.packed_body is None:
            self.packed_body = gzip.compress(self.body, 6)
        return self.packed_body


def state_answer(user):
    """The StateAnswer for the user's copy as the file stands. Any change to the file is seen, also
    one made by hand (an older copy put back)."""
    path = user_dir(user, "state.json")
    with lock:
        kept = answers.get(user)
        if kept is None or kept.stamp is None or kept.stamp != file_stamp(path):
            doc = read_state(user)  # which may put another file there
            kept = answers[user] = StateAnswer(file_stamp(path), doc)
    return kept


def prune_photos(user, force=False):
    """Deletes the photos that no kept copy names (and that aren't brand new). The copies, up to
    eighty of them, are read without `lock`, which every other read and write of this user's waits
    for: each is swapped in whole by rename, so a read gets one version or another. A write that
    lands meanwhile may name a photo they didn't, so then nothing is deleted: the next sweep goes
    by the copies as they are then."""
    if not force and time.monotonic() - pruned.get(user, -PRUNE_EVERY_S) < PRUNE_EVERY_S:
        return
    pruned[user] = time.monotonic()
    folder = user_dir(user, "photos")
    if not os.path.isdir(folder):
        return
    state = user_dir(user, "state.json")
    seen = file_stamp(state)
    named = photos_named(read_doc(state))
    for sub in ("history", "daily"):
        d = user_dir(user, sub)
        if os.path.isdir(d):
            for n in os.listdir(d):
                if n.endswith(".json"):
                    named |= photos_named(read_doc(os.path.join(d, n)))
    now = time.time()
    with lock:
        if file_stamp(state) != seen:
            return
        with photo_lock:
            for n in os.listdir(folder):
                path = os.path.join(folder, n)
                try:
                    if n not in named and now - os.stat(path).st_mtime > PHOTO_GRACE_S:
                        os.remove(path)
                except OSError:
                    pass


def photos_in_use(folder, replacing):
    """(how many, bytes) of the photos in `folder`, apart from `replacing`, which an upload is
    about to take the place of. Uploads still on their way (dot files) don't count."""
    count = size = 0
    try:
        with os.scandir(folder) as entries:
            for e in entries:
                if e.name != replacing and PHOTO_NAME.fullmatch(e.name):
                    try:
                        size += e.stat().st_size
                        count += 1
                    except OSError:
                        pass
    except OSError:
        pass
    return count, size


def etag_version(header):
    return (header or "").strip().removeprefix("W/").strip('"')


# ---- the sign-in page ---------------------------------------------------------------------------
# The laptop version's page in place of the app while the browser isn't signed in. Its script is a
# file of its own (the page's CSP takes no inline script); its font and icon come from the laptop
# version's folder (PUBLIC_WEB). The tile is the app's, assets/icon.svg. Paths start with PREFIX,
# as the laptop version's own do: behind the proxy, /xrnhome and /xrnhome/ are the same page here.

SIGN_IN_PAGE = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>xrnhome</title>
<link rel="icon" href="/xrnhome/favicon.ico">
<style>
@font-face { font-family: "MiSans"; src: url("/xrnhome/fonts/MiSansLatin-Regular.woff2") format("woff2"); font-weight: 100 400; }
@font-face { font-family: "MiSans"; src: url("/xrnhome/fonts/MiSansLatin-Demibold.woff2") format("woff2"); font-weight: 500 900; }
:root { --bg: #F2F2F4; --surface: #FFFFFF; --field: #EBEBEF; --text: #1B1B1E; --text2: #6B6B73;
  --line: #E3E3E8; --accent: #15803D; --on-accent: #FFFFFF; --danger: #B91C1C; }
@media (prefers-color-scheme: dark) {
  :root { --bg: #1F1F23; --surface: #2B2B30; --field: #3A3A40; --text: #F4F4F5; --text2: #AAAAAC;
    --line: #37373C; --accent: #22C55E; --on-accent: #06240F; --danger: #F87171; }
}
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; background: var(--bg); color: var(--text);
  font: 400 15px/1.4 "MiSans", system-ui, sans-serif; }
main { max-width: 380px; margin: 14vh auto 0; padding: 0 16px; }
.tile { display: block; width: 64px; height: 64px; margin: 0 0 18px; }
form { display: grid; gap: 14px; padding: 18px; border-radius: 20px; background: var(--surface);
  box-shadow: inset 0 0 0 1px var(--line); }
label { display: grid; gap: 6px; color: var(--text2); font-weight: 600; font-size: 13px; }
input { height: 44px; padding: 0 14px; border: 0; border-radius: 12px; background: var(--field);
  color: var(--text); font: inherit; font-size: 15px; outline: none; }
input:focus { box-shadow: inset 0 0 0 2px var(--accent); }
button { height: 44px; border: 0; border-radius: 22px; background: var(--accent); color: var(--on-accent);
  font: inherit; font-weight: 600; font-size: 15px; cursor: pointer; }
button:disabled { opacity: 0.6; cursor: default; }
#error { margin: 0; color: var(--danger); font-size: 13px; }
#error:empty { display: none; }
</style>
<script src="/xrnhome/sign-in.js" defer></script>
</head>
<body>
<main>
<svg class="tile" role="img" aria-label="xrnhome" viewBox="0 0 100 100"><clipPath id="xrnhome-tile"><rect width="100" height="100" rx="24"/></clipPath><g clip-path="url(#xrnhome-tile)"><rect width="100" height="100" fill="#6C6104"/><path transform="translate(50 50) scale(0.6) translate(-110 -118)" d="M-40,174 L55,72 C68,58 85,47 98,50 C110,53 112,72 113,95 C114,125 115,150 118,165 C121,182 135,190 150,186 C158,184 163,178 166,170 M-60,301.3 L260,-64.9" fill="none" stroke="#18181B" stroke-width="28.33" stroke-linecap="round" stroke-linejoin="round"/></g><g transform="translate(-2.5 -2.5) scale(1.05)"><rect x="34" y="22" width="32" height="9" rx="3" fill="#FFFFFF"/><path d="M40,34 H60 A12,12 0 0 1 72,46 V66 A12,12 0 0 1 60,78 H40 A12,12 0 0 1 28,66 V46 A12,12 0 0 1 40,34 Z" fill="#FFFFFF"/><path d="M38,40 A4,4 0 0 0 34,44 V50 H66 V44 A4,4 0 0 0 62,40 Z" fill="#6C6104"/></g></svg>
<form id="sign-in" method="post">
<label>User<input name="user" autocomplete="username" autocapitalize="none" spellcheck="false" required autofocus></label>
<label>Password<input name="password" type="password" autocomplete="current-password" required></label>
<p id="error" role="alert"></p>
<button type="submit">Sign in</button>
</form>
</main>
</body>
</html>
"""

# Trades the user name and password for the login cookie (POST api/session), then loads the page
# again, which the cookie now opens. The password goes to the server this once and is kept nowhere.
SIGN_IN_JS = """"use strict";
const form = document.getElementById("sign-in");
const error = document.getElementById("error");
const button = form.querySelector("button");
const basic = (user, password) => {
  const bytes = new TextEncoder().encode(`${user}:${password}`);
  let text = "";
  for (const b of bytes) text += String.fromCharCode(b);
  return `Basic ${btoa(text)}`;
};
const failure = (status) =>
  status === 401 ? "Wrong user name or password."
  : status === 429 ? "Too many wrong passwords. Try again in 15 minutes."
  : status >= 500 ? "The home server had a problem. Try again later."
  : `The home server answered ${status}.`;
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = new FormData(form);
  button.disabled = true;
  error.textContent = "";
  try {
    const res = await fetch("/xrnhome/api/session", {
      method: "POST",
      credentials: "same-origin",
      headers: {
        Authorization: basic(String(data.get("user")).trim(), String(data.get("password"))),
        "X-Xrn-Client": "xrnhome",
      },
    });
    if (res.ok) {
      location.reload();
      return;
    }
    error.textContent = failure(res.status);
  } catch (e) {
    error.textContent = "Can't reach the home server.";
  }
  button.disabled = false;
});
"""


# The request line and X-Forwarded-For come from the caller. Written to the log as they are, a
# control character in them could rewrite the terminal the log is read in, or (a \r) start a line
# of its own for xrnhub's log reader. Escaped as http.server's own log_message, replaced here, does.
LOG_ESCAPES = str.maketrans({**{c: f"\\x{c:02x}" for c in (*range(0x20), *range(0x7F, 0xA0))}, "\\": "\\\\"})


class Handler(BaseHTTPRequestHandler):
    server_version = "xrnhome-sync/1"
    sys_version = ""  # the Server header named the Python version too
    timeout = 120  # seconds of silence before a connection is dropped, so a stalled client can't hold a thread

    def log_message(self, fmt, *a):
        headers = getattr(self, "headers", None)  # none yet on a request line that didn't parse
        who = headers.get("X-Forwarded-For", self.client_address[0]) if headers else "-"
        sys.stderr.write(f"{who} {fmt % a}".translate(LOG_ESCAPES) + "\n")

    def handle(self):
        # A caller hanging up, mid-upload or before the answer is out, is the network, not a fault
        # here: a phone loses its signal, a laptop shuts its lid. One line says so; socketserver
        # printed some 30 lines of traceback for each, which a log reader shows as an error.
        try:
            super().handle()
        except ConnectionError as e:
            self.close_connection = True
            self.log_message("connection dropped: %s", type(e).__name__)

    def parse_request(self):
        if not super().parse_request():
            return False
        # Before the login, which a page elsewhere can have the browser pass for it.
        if self.command not in ("GET", "HEAD", "OPTIONS") and from_another_site(self.headers):
            self.send(403, "refused: sent from another site's page")
            return False
        return True

    def route(self):
        path = self.path.partition("?")[0]
        if path == PREFIX or path.startswith(PREFIX + "/"):
            path = path[len(PREFIX):] or "/"
        return path

    def send(self, code, body=b"", ctype="text/plain; charset=utf-8", headers=None, csp=None, packed=None):
        """[packed]: what gives [body] gzipped, when it is kept that way (StateAnswer)."""
        if isinstance(body, str):
            body = body.encode()
        headers = {"Cache-Control": "no-store", **(headers or {})}
        if len(body) >= GZIP_FROM and ctype.startswith(GZIP_TYPES):
            headers["Vary"] = "Accept-Encoding"
            if "gzip" in (self.headers.get("Accept-Encoding") or "").lower():
                body = packed() if packed else gzip.compress(body, 6)
                headers["Content-Encoding"] = "gzip"
        self.send_response(code)
        for k, v in {**SECURITY_HEADERS, **({"Content-Security-Policy": csp} if csp else {})}.items():
            self.send_header(k, v)
        if code != 304:
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
        for k, v in headers.items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD" and code != 304:
            self.wfile.write(body)

    def send_file(self, path, ctype, cache="no-store", csp=None):
        """A file streamed as is; the big ones are compressed already and run to megabytes. The
        page's text and fonts, which aren't, go through `send`. A browser keeps those for good, so
        each is packed about once a release."""
        try:
            f = open(path, "rb")
        except OSError:
            return self.send(404, "not found")
        with f:
            if ctype.startswith(GZIP_TYPES):
                return self.send(200, f.read(), ctype, {"Cache-Control": cache}, csp)
            # Files are swapped in by rename, so the open file is one whole version.
            size = os.fstat(f.fileno()).st_size
            self.send_response(200)
            self.send_header("Cache-Control", cache)
            for k, v in {**SECURITY_HEADERS, **({"Content-Security-Policy": csp} if csp else {})}.items():
                self.send_header(k, v)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(size))
            self.end_headers()
            if self.command != "HEAD":
                shutil.copyfileobj(f, self.wfile)

    def length(self, limit):
        """The request body's length, or None once an error has been answered."""
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            self.send(400, "bad Content-Length")
            return None
        if length <= 0 or length > limit:
            self.send(413, "body missing or too large")
            return None
        return length

    def unpacked(self, raw):
        """[raw] as the device wrote it, gunzipped if it came so; None once an error has been answered."""
        coding = (self.headers.get("Content-Encoding") or "identity").strip().lower()
        if coding == "identity":
            return raw
        if coding != "gzip":
            self.send(415, "Content-Encoding must be gzip or none")
            return None
        # Unpacked only up to MAX_BODY: a few kilobytes of gzip can unpack to gigabytes.
        unpack = zlib.decompressobj(wbits=16 + zlib.MAX_WBITS)
        try:
            out = unpack.decompress(raw, MAX_BODY + 1)
        except zlib.error:
            out = None
        if out is not None and len(out) > MAX_BODY:
            self.send(413, "body missing or too large")
            return None
        if out is None or not unpack.eof:
            self.send(400, "bad gzip")
            return None
        return out

    def login(self, page=False, sign_in=False):
        """The user a request signs in as, or None once a refusal has been answered. [page]: what
        the laptop version's own HTML loads, its files and a photo in an <img>, which can't send a
        header, so the login cookie counts alone for it. Elsewhere the cookie counts only with the
        X-Xrn-Client header the laptop version's own requests carry. Neither is ever answered with
        a request for Basic auth, which would bring back the browser's own password box; and with
        [sign_in], the page itself, a refusal is the sign-in page."""
        header = self.headers.get("Authorization")
        browser = page or bool(self.headers.get("X-Xrn-Client"))
        if not header and browser:
            # A cookie is no password: one that's wrong, run out or signed out guessed nothing.
            user = check_session(self.headers.get("Cookie"))
            if not user:
                self.refuse(browser, sign_in)
            return user
        addr = client_address(self)
        # A login holds a place in the count while it is checked (reserve_guess).
        # Turned away unchecked, a login guesses nothing, so its 429 isn't held.
        if not (reserve_guess(addr, header) if header else not locked_out(addr)):
            self.send(429, "too many wrong passwords; try again later",
                      headers={"Retry-After": str(FAIL_WINDOW_S)})
            return None
        user, right, elsewhere = None, None, False
        if header:
            try:
                # A login already found right is a device syncing, not someone signing in, and
                # settles nothing: one sending its password with every request cleared the count
                # for its whole address, so a guesser behind the same one never ran out of guesses.
                # Nor does a device token, which is never a password; a wrong one counts as one does.
                user = cached_login(header)
                if not user:
                    user = check_login(header)
                    right = bool(user)
                if not user:
                    user, elsewhere = device_tokens().check(header)
                    right = None if user or elsewhere else False
            finally:
                settle_guess(addr, header, right)
        if elsewhere:
            # Its secret was right, so it guessed nothing; a 401 would say the token is wrong.
            self.send(403, "this device's login doesn't reach xrnhome")
            return None
        if not user:
            # A request with no password guessed nothing, and needn't hold a thread for it.
            if header:
                hold_wrong_login()
            self.refuse(browser, sign_in)
            return None
        return user

    def refuse(self, browser, sign_in):
        """401: the sign-in page in the laptop version's place, a plain refusal to the laptop
        version's own requests, and a request for Basic auth to anything else."""
        if sign_in:
            return self.send(401, SIGN_IN_PAGE, "text/html; charset=utf-8", csp=WEB_CSP)
        self.send(401, "login required", headers={} if browser else {"WWW-Authenticate": 'Basic realm="xrnhome"'})

    def do_GET(self):
        path = self.route()
        if path == "/health":
            return self.send(200, "ok")
        if path == "/sign-in.js":
            return self.send(200, SIGN_IN_JS, "text/javascript; charset=utf-8", csp=WEB_CSP)
        if path.startswith("/update/"):
            name = path[len("/update/"):]
            # The login comes first, so a caller without one can't even tell which releases exist.
            if not self.login():
                return
            if not UPDATE_NAME.fullmatch(name):
                return self.send(404, "not found")
            return self.send_file(os.path.join(args.data, "update", name),
                                  UPDATE_TYPES[os.path.splitext(name)[1]])
        if path not in ("/state", "/photos") and not path.startswith("/photos/"):
            name = path.lstrip("/") or "index.html"
            if PUBLIC_WEB.fullmatch(name):
                return self.send_web(path)
            if self.login(page=True, sign_in=name.endswith(".html")):
                self.send_web(path)
            return
        user = self.login(page=path.startswith("/photos/"))
        if not user:
            return
        if path == "/photos":
            folder = user_dir(user, "photos")
            names = sorted(n for n in os.listdir(folder) if PHOTO_NAME.fullmatch(n)) if os.path.isdir(folder) else []
            return self.send(200, json.dumps(names), "application/json; charset=utf-8")
        if path.startswith("/photos/"):
            name = path[len("/photos/"):]
            if not PHOTO_NAME.fullmatch(name) or ".." in name:
                return self.send(404, "not found")
            ctype = PHOTO_TYPES.get(os.path.splitext(name)[1].lower(), "application/octet-stream")
            return self.send_file(user_dir(user, "photos", name), ctype, cache=FOREVER)
        state = state_answer(user)
        if etag_version(self.headers.get("If-None-Match")) == state.version:
            return self.send(304, headers={"ETag": state.headers["ETag"], **TAKES_GZIP})
        self.send(200, state.body, "application/json; charset=utf-8", state.headers, packed=state.packed)

    def send_web(self, path):
        """A file of the laptop version. The page can change under its one name; the rest are
        named after their contents."""
        name = path.lstrip("/") or "index.html"
        ctype = WEB_TYPES.get(os.path.splitext(name)[1].lower())
        if ctype is None or not WEB_PATH.fullmatch(name):
            return self.send(404, "not found")
        fresh = name.endswith(".html")
        self.send_file(os.path.join(args.data, "web", name), ctype,
                       cache="no-cache" if fresh else FOREVER, csp=WEB_CSP)

    # A GET's answer without its body, as curl -I and monitors ask: http.server answered 501
    # "Unsupported method", which xrnhub's log page shows as an error.
    do_HEAD = do_GET

    def do_POST(self):
        path = self.route()
        if path != "/api/session":
            return self.send(404, "not found")
        if not self.headers.get("X-Xrn-Client"):
            return self.send(400, "X-Xrn-Client required")
        # Only a password signs in: a cookie can't be stretched into a new one, and a device token
        # can't become a cookie, which every page on the host would take for 30 days.
        if not (self.headers.get("Authorization") or "").startswith("Basic "):
            return self.refuse(True, False)
        user = self.login()
        if user:
            self.send(200, '{"ok":true}', "application/json",
                      {"Set-Cookie": session_cookie(make_session(user), SESSION_S)})

    def do_DELETE(self):
        if self.route() != "/api/session":
            return self.send(404, "not found")
        # Emptying the browser's cookie alone left any copy of it signing in for its full 30 days.
        end_session(self.headers.get("Cookie"))
        self.send(200, '{"ok":true}', "application/json", {"Set-Cookie": session_cookie("", 0)})

    def do_PUT(self):
        path = self.route()
        if path != "/state" and not path.startswith("/photos/"):
            return self.send(404, "not found")
        user = self.login()
        if not user:
            return
        if path.startswith("/photos/"):
            return self.put_photo(user, path[len("/photos/"):])
        length = self.length(MAX_BODY)
        if length is None:
            return
        raw = self.rfile.read(length)
        if len(raw) < length:
            # The connection closed part way, as a reverse proxy closes this side when the
            # device's drops. What came is no snapshot, so it isn't read as one.
            self.close_connection = True
            return self.send(400, "the upload stopped short")
        raw = self.unpacked(raw)
        if raw is None:
            return
        try:
            data = json.loads(raw)
            if not isinstance(data, dict) or not isinstance(data.get("items"), list):
                raise ValueError
        except (ValueError, RecursionError):  # nested past the parser's depth: no traceback, a 400
            return self.send(400, 'body must be {"items": [...]}')
        if not nested_within(data, MAX_DEPTH):
            # Parsed, but past what json.dump can write back: it raised RecursionError after the
            # copy before was filed, and the device got no answer. Refused before anything is written.
            return self.send(400, f"body nested deeper than {MAX_DEPTH} levels")
        data = whole_text(raw, data)
        want = (self.headers.get("If-Match") or "").strip()
        if not want:
            return self.send(428, "If-Match required")
        write_id = (self.headers.get("X-Write-Id") or "").strip()
        with lock:
            cur = read_state(user)
            if want != "*" and etag_version(want) != str(cur["version"]):
                return self.send(412, "changed since you read it", headers={"ETag": f'"{cur["version"]}"'})
            keep_old(user, cur)
            version = cur["version"] + 1
            # A write from an app too old to send an id leaves the ids before it as they were.
            writes = list(cur.get("writes") or [])
            if WRITE_ID.fullmatch(write_id):
                writes.append([version, write_id])
            write_json(user_dir(user, "state.json"), {
                "version": version,
                "updated": datetime.now(timezone.utc).isoformat(),
                "by": (self.headers.get("X-Device") or "")[:64],
                "writes": writes[-KEEP_WRITES:],
                "data": data,
            })
        self.send(200, '{"ok":true}', "application/json", {"ETag": f'"{version}"'})
        prune_photos(user)

    def put_photo(self, user, name):
        if not PHOTO_NAME.fullmatch(name) or ".." in name:
            return self.send(400, "bad photo name")
        length = self.length(MAX_PHOTO)
        if length is None:
            return
        folder = user_dir(user, "photos")
        count, size = photos_in_use(folder, name)
        if count >= MAX_PHOTOS or size + length > MAX_PHOTOS_BYTES:
            return self.send(507, "no room for more photos")
        os.makedirs(folder, exist_ok=True)
        tmp = os.path.join(folder, f".{name}.{threading.get_ident()}.part")
        left = length
        try:
            with open(tmp, "wb") as f:
                while left > 0:
                    chunk = self.rfile.read(min(left, 65536))
                    if not chunk:
                        raise OSError("the upload stopped short")
                    f.write(chunk)
                    left -= len(chunk)
                f.flush()
                os.fsync(f.fileno())
            with photo_lock:
                os.replace(tmp, os.path.join(folder, name))
        except OSError:
            try:
                os.remove(tmp)
            except OSError:
                pass
            return self.send(400, "the upload stopped short")
        self.send(201, '{"ok":true}', "application/json")


class Server(ThreadingHTTPServer):
    daemon_threads = True
    # Five, the default, is fewer than the files a page asks for together: the rest waited a second
    # for their next try, or were cut off.
    request_queue_size = 128


def main():
    global args, session_key
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=5236)
    p.add_argument("--data", required=True, help="where the documents and photos live")
    p.add_argument("--users", required=True, help="htpasswd file with bcrypt hashes")
    args = p.parse_args()
    args.data = os.path.expanduser(args.data)
    args.users = os.path.expanduser(args.users)
    session_key = load_session_key()
    srv = Server((args.host, args.port), Handler)
    sys.stderr.write(f"xrnhome-sync on http://{args.host}:{args.port}, data in {args.data}\n")
    srv.serve_forever()


if __name__ == "__main__":
    main()
