# Copyright (c) 2026 JAAB Tech SAS, Uruguay
# SPDX-License-Identifier: BSL-1.1
"""Keywords for the Studio API suite: the calls a browser makes to a Mixer
that serves Studio, with the API token, with a session cookie, or with
neither.

Each call asserts its status here rather than in the suite, so a failure
names the method, the path and what the Mixer answered.
"""

import json
import threading

import requests
from robot.api import logger
from robot.api.deco import keyword, library

SESSION_COOKIE = "fluxrig_session"
STUDIO_HEADER = {"X-Fluxrig-Console": "1"}


def _decode(resp):
    try:
        return resp.json()
    except ValueError:
        return resp.text


def _check(resp, method, path, expect_status):
    logger.info("%s %s -> %d %s" % (method, path, resp.status_code, resp.text[:300]))
    if int(expect_status) != resp.status_code:
        raise AssertionError("%s %s answered %d, expected %s:\n%s"
                             % (method, path, resp.status_code, expect_status, resp.text[:600]))
    return _decode(resp)


class _Stream:
    """One server-sent event stream, read on its own thread."""

    def __init__(self, resp):
        self.resp = resp
        self.events = []
        self.stop = threading.Event()
        self.thread = threading.Thread(target=self._read, daemon=True)
        self.thread.start()

    def _read(self):
        kind, data = None, []
        try:
            # One byte at a time, so an event is seen when it arrives and not
            # when a buffer fills.
            for line in self.resp.iter_lines(chunk_size=1, decode_unicode=True):
                if self.stop.is_set():
                    break
                if line is None:
                    continue
                if line == "":
                    if kind or data:
                        self.events.append((kind or "message", "\n".join(data)))
                    kind, data = None, []
                elif line.startswith(":"):
                    continue
                elif line.startswith("event:"):
                    kind = line[len("event:"):].strip()
                elif line.startswith("data:"):
                    data.append(line[len("data:"):].lstrip())
        except Exception as err:  # the stream ends when it is closed
            logger.debug("the stream ended: %s" % err)
        finally:
            self.resp.close()


@library(scope="GLOBAL")
class StudioLibrary:
    ROBOT_LIBRARY_VERSION = "1.0"

    def __init__(self):
        self.base = None
        self.token = None
        self.browser = requests.Session()
        self.streams = {}

    @keyword
    def use_mixer(self, base, token):
        """Sets the address of the Mixer, such as http://127.0.0.1:8090, and
        its API token."""
        self.base = base.rstrip("/")
        self.token = token

    @keyword
    def call_with_token(self, method, path, body=None, expect_status=200):
        """A call with the API token, as a script makes it."""
        headers = {"Authorization": "Bearer %s" % self.token}
        data = None
        if body is not None:
            data = body if isinstance(body, str) else json.dumps(body)
            headers["Content-Type"] = "application/json"
        resp = requests.request(method, self.base + path, data=data, headers=headers, timeout=60)
        return _check(resp, method, path, expect_status)

    @keyword
    def call_without_credentials(self, method, path, expect_status=200):
        """A call with no token and no cookie. Returns the response, so the
        suite can read its headers."""
        resp = requests.request(method, self.base + path, timeout=60, allow_redirects=False)
        _check(resp, method, path, expect_status)
        return resp

    @keyword
    def sign_in(self, token, expect_status=204):
        """Signs in as Studio's sign-in screen does. Returns the attributes of
        the session cookie the answer sets, or None when it sets none."""
        resp = self.browser.post(self.base + "/api/v1/session", data=json.dumps({"token": token}),
                                 headers={"Content-Type": "application/json"}, timeout=60)
        _check(resp, "POST", "/api/v1/session", expect_status)
        for c in resp.cookies:
            if c.name == SESSION_COOKIE:
                return {
                    "path": c.path,
                    "secure": c.secure,
                    "httponly": c.has_nonstandard_attr("HttpOnly"),
                    "samesite": c.get_nonstandard_attr("SameSite"),
                }
        return None

    @keyword
    def call_with_session(self, method, path, body=None, expect_status=200, studio_header=True):
        """A call with the session cookie, as Studio makes it. Studio sends
        X-Fluxrig-Console: 1 on every call; studio_header=False leaves it
        out, as a page of another origin would."""
        headers = dict(STUDIO_HEADER) if studio_header else {}
        data = None
        if body is not None:
            data = body if isinstance(body, str) else json.dumps(body)
            headers["Content-Type"] = "application/json"
        resp = self.browser.request(method, self.base + path, data=data, headers=headers, timeout=60)
        return _check(resp, method, path, expect_status)

    @keyword
    def keep_session_cookie(self):
        """The value of the session cookie, so the suite can send it again
        after signing out."""
        return self.browser.cookies.get(SESSION_COOKIE)

    @keyword
    def call_with_cookie(self, method, path, cookie, expect_status=200):
        """A call with a given session cookie and the Studio header."""
        resp = requests.request(method, self.base + path, headers=dict(STUDIO_HEADER),
                                cookies={SESSION_COOKIE: cookie}, timeout=60)
        return _check(resp, method, path, expect_status)

    @keyword
    def upload_scenario(self, path):
        """Files a scenario in the content store, without activating it."""
        with open(path, "rb") as f:
            data = f.read()
        resp = requests.post(self.base + "/api/v1/scenarios", data=data, timeout=60,
                             headers={"Content-Type": "application/yaml",
                                      "Authorization": "Bearer %s" % self.token})
        logger.info("POST /api/v1/scenarios -> %d %s" % (resp.status_code, resp.text[:300]))
        if resp.status_code not in (200, 201):
            raise AssertionError("the upload of %s answered %d:\n%s" % (path, resp.status_code, resp.text[:600]))
        return resp.json()

    @keyword
    def rack_should_be_active(self, name):
        for rack in self.call_with_token("GET", "/api/v1/racks"):
            if rack.get("name") == name:
                if rack.get("status") != "active":
                    raise AssertionError("%s is %s" % (name, rack.get("status")))
                return rack
        raise AssertionError("no Rack named %s yet" % name)

    @keyword
    def gear_state(self, rack, gear):
        answer = self.call_with_token("GET", "/api/v1/racks/%s/gears" % rack)
        for g in answer.get("gears", []):
            if g.get("gear") == gear:
                return g["state"]
        raise AssertionError("%s reports no gear %s: %s" % (rack, gear, answer))

    @keyword
    def open_tap_of(self, rack, gear, port):
        """The open tap of one port in the list of the Rack, or None."""
        answer = self.call_with_token("GET", "/api/v1/racks/%s/taps" % rack)
        for t in answer.get("taps") or []:
            if t.get("gear") == gear and t.get("port") == port:
                return t
        return None

    @keyword
    def open_traffic_stream(self, alias, query):
        """Follows /studio/api/traffic/live?<query> with the session, as the
        traffic view does, until Close Traffic Stream."""
        resp = self.browser.get(self.base + "/studio/api/traffic/live?" + query,
                                headers=dict(STUDIO_HEADER), stream=True, timeout=(10, 60))
        if resp.status_code != 200:
            body = resp.text[:600]
            resp.close()
            raise AssertionError("the traffic stream answered %d:\n%s" % (resp.status_code, body))
        self.streams[alias] = _Stream(resp)

    @keyword
    def traffic_events(self, alias, kind):
        """The decoded data of every event of that kind received so far."""
        return [json.loads(d) for k, d in list(self.streams[alias].events) if k == kind]

    @keyword
    def close_traffic_stream(self, alias):
        """Stops following, as a browser that leaves the view. The reader
        stops at the next line and closes the connection."""
        s = self.streams.pop(alias)
        s.stop.set()
        s.thread.join(15)
        s.resp.close()
        if s.thread.is_alive():
            raise AssertionError("the stream %s did not stop within 15s" % alias)
