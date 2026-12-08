"""HTTP wrapper around the VROOM solver.

POST /solve   body: a VROOM problem (https://github.com/VROOM-Project/vroom/blob/master/docs/API.md)
              that carries its own cost matrices ("matrices": {"<profile>": {"durations": ...}}).
              Response: VROOM's solution JSON. 200 when solved, 400 for an invalid problem,
              413/429/503/504 for the limits below, 500 for solver errors.
GET  /health  200 {"status":"ok","vroom":"<version>"}

Environment:
  PORT              listen port                                  (3000)
  MAX_BODY_BYTES    largest request body                         (5000000)
  MAX_TASKS         jobs + 2 x shipments per problem             (500)
  MAX_VEHICLES      vehicles per problem                         (50)
  MAX_CONCURRENT    problems solved at once; more get 429        (4)
  SOLVE_TIMEOUT_S   VROOM time limit; the process is killed 5 s later (10)
  VROOM_THREADS     threads per solve                            (2)
  VROOM_EXPLORE     exploration level 0-5                        (5)
"""
import json
import os
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

E = os.environ.get
PORT = int(E("PORT", "3000"))
MAX_BODY = int(E("MAX_BODY_BYTES", "5000000"))
MAX_TASKS = int(E("MAX_TASKS", "500"))
MAX_VEHICLES = int(E("MAX_VEHICLES", "50"))
TIMEOUT = float(E("SOLVE_TIMEOUT_S", "10"))
THREADS = E("VROOM_THREADS", "2")
EXPLORE = E("VROOM_EXPLORE", "5")
slots = threading.BoundedSemaphore(int(E("MAX_CONCURRENT", "4")))


VERSION = E("VROOM_VERSION", "unknown")


def problem_error(p):
    """Return why the problem is refused, or None."""
    if not isinstance(p, dict):
        return 400, "body must be a JSON object"
    vehicles, jobs, shipments = p.get("vehicles"), p.get("jobs", []), p.get("shipments", [])
    if not isinstance(vehicles, list) or not vehicles:
        return 400, "vehicles must be a non-empty array"
    if not isinstance(jobs, list) or not isinstance(shipments, list) or not (jobs or shipments):
        return 400, "jobs and/or shipments must be non-empty arrays"
    if len(vehicles) > MAX_VEHICLES:
        return 413, f"too many vehicles ({len(vehicles)} > {MAX_VEHICLES})"
    if len(jobs) + 2 * len(shipments) > MAX_TASKS:
        return 413, f"too many tasks ({len(jobs) + 2 * len(shipments)} > {MAX_TASKS})"
    if not isinstance(p.get("matrices"), dict) or not p["matrices"]:
        return 400, "matrices are required: this solver does not call a routing engine"
    return None


class Handler(BaseHTTPRequestHandler):
    server_version = "jalat-vroom"
    protocol_version = "HTTP/1.1"

    def send(self, status, body):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def fail(self, status, message):
        self.send(status, {"code": status, "error": message})

    def do_GET(self):
        if self.path == "/health":
            self.send(200, {"status": "ok", "vroom": VERSION})
        else:
            self.fail(404, "not found")

    def do_POST(self):
        if self.path != "/solve":
            return self.fail(404, "not found")
        try:
            length = int(self.headers.get("Content-Length", ""))
        except ValueError:
            return self.fail(411, "Content-Length required")
        if length > MAX_BODY:
            self.close_connection = True
            return self.fail(413, f"body larger than {MAX_BODY} bytes")
        raw = self.rfile.read(length)
        try:
            problem = json.loads(raw)
        except ValueError:
            return self.fail(400, "body is not valid JSON")
        err = problem_error(problem)
        if err:
            return self.fail(*err)
        if not slots.acquire(blocking=False):
            return self.fail(429, "solver busy, retry later")
        try:
            proc = subprocess.run(
                ["vroom", "-t", THREADS, "-x", EXPLORE, "-l", str(TIMEOUT)],
                input=raw, capture_output=True, timeout=TIMEOUT + 5)
        except subprocess.TimeoutExpired:
            return self.fail(504, "solver timed out")
        finally:
            slots.release()
        try:
            out = json.loads(proc.stdout)
        except ValueError:
            return self.fail(500, "solver failed: " + proc.stderr.decode(errors="replace")[:500])
        # VROOM codes: 0 ok, 1 internal error, 2 input error, 3 routing error.
        self.send({0: 200, 2: 400}.get(out.get("code"), 500), proc.stdout)

    def log_message(self, fmt, *args):
        sys.stderr.write("%s %s\n" % (self.address_string(), fmt % args))


if __name__ == "__main__":
    print(f"vroom wrapper on :{PORT} ({VERSION})", file=sys.stderr, flush=True)
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
