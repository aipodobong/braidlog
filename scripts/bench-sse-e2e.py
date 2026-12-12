#!/usr/bin/env python3
"""End-to-end check of GET /api/v1/events/stream against a deployed Braidlog.

Opens one SSE stream, creates a note through POST /api/v1/ingest, and reports the milliseconds
between the write and the frame that announces it, plus which channel delivered it:

  - no `via`  -> the in-isolate `changeFeed.publish()` push (write and stream on one isolate)
  - `via=poll`-> the D1 1s cursor fallback (the write was handled by another isolate)

Usage:
  python3 scripts/bench-sse-e2e.py [--runs 3] [--base URL] [--token TOKEN] [--keep]

The token defaults to $BRAIDLOG_TOKEN, then /workspace/.braidlog-staging-rina.json.
`--keep` leaves the temp notes in place (by default each `bench-sse-fix-test` note is purged).
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import threading
import time
import uuid

import requests

TITLE = "bench-sse-fix-test"
TOKEN_FILE = "/workspace/.braidlog-staging-rina.json"


def load_target(args) -> tuple[str, str]:
    base, token = args.base, args.token
    if (not base or not token) and os.path.exists(TOKEN_FILE):
        with open(TOKEN_FILE, encoding="utf-8") as fh:
            cfg = json.load(fh)
        base = base or cfg.get("url", "")
        token = token or cfg.get("token", "")
    base = (base or os.environ.get("BRAIDLOG_URL", "")).rstrip("/")
    token = token or os.environ.get("BRAIDLOG_TOKEN", "")
    if not base or not token:
        sys.exit("no base url / token (pass --base/--token or set BRAIDLOG_URL/BRAIDLOG_TOKEN)")
    return base, token


class StreamReader(threading.Thread):
    """Reads SSE frames into memory so the main thread can wait on any of them."""

    def __init__(self, response):
        super().__init__(daemon=True)
        self.response = response
        self.frames: list[dict] = []
        self.raw: list[str] = []
        self.closed = False
        self._lock = threading.Lock()

    def run(self):
        event_type, data_lines, frame_id = None, [], None
        try:
            for line in self.response.iter_lines(decode_unicode=True):
                if line is None:
                    continue
                if line == "":
                    if data_lines:
                        payload = "\n".join(data_lines)
                        try:
                            data = json.loads(payload)
                        except json.JSONDecodeError:
                            data = {"_raw": payload}
                        with self._lock:
                            self.frames.append({"type": event_type, "id": frame_id, "data": data, "at": time.time()})
                            self.raw.append(f"event: {event_type}\ndata: {payload}")
                    event_type, data_lines, frame_id = None, [], None
                    continue
                if line.startswith(":"):
                    with self._lock:
                        self.raw.append(line)
                    continue
                if line.startswith("event:"):
                    event_type = line[6:].strip()
                elif line.startswith("data:"):
                    data_lines.append(line[5:].strip())
                elif line.startswith("id:"):
                    frame_id = line[3:].strip()
        except Exception as exc:  # the caller cancels the stream at the end
            with self._lock:
                self.raw.append(f"__reader_error__ {type(exc).__name__}: {exc}")
        finally:
            self.closed = True

    def snapshot(self) -> list[dict]:
        with self._lock:
            return list(self.frames)

    def wait_for(self, predicate, timeout: float):
        deadline = time.time() + timeout
        while time.time() < deadline:
            for frame in self.snapshot():
                if predicate(frame):
                    return frame
            if self.closed:
                raise TimeoutError("stream closed before the frame arrived")
            time.sleep(0.01)
        return None


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base")
    ap.add_argument("--token")
    ap.add_argument("--runs", type=int, default=3)
    ap.add_argument("--timeout", type=float, default=8.0, help="seconds to wait for each frame")
    ap.add_argument("--keep", action="store_true", help="do not purge the temp notes")
    ap.add_argument(
        "--settle",
        type=float,
        default=1.6,
        help="seconds to keep listening after a frame, to catch a duplicate from the other channel",
    )
    args = ap.parse_args()
    base, token = load_target(args)

    auth = {"Authorization": f"Bearer {token}", "User-Agent": "BraidlogClient/1.0"}
    sse_headers = {**auth, "Accept": "text/event-stream", "Cache-Control": "no-cache"}

    health = requests.get(f"{base}/api/v1/health", headers=auth, timeout=20)
    print(json.dumps({"step": "health", "status": health.status_code, "body": health.json()}, ensure_ascii=False))

    created: list[dict] = []
    results: list[dict] = []
    with requests.get(
        f"{base}/api/v1/events/stream",
        headers=sse_headers,
        stream=True,
        timeout=(10, 90),
    ) as stream:
        print(json.dumps({"step": "stream", "status": stream.status_code, "content_type": stream.headers.get("content-type")}))
        if stream.status_code != 200:
            print(stream.text[:400])
            return 1
        reader = StreamReader(stream)
        reader.start()
        hello = reader.wait_for(lambda f: f["type"] == "hello", 8.0)
        print(json.dumps({"step": "hello", "received": hello is not None, "t": time.time()}))

        for run in range(1, args.runs + 1):
            body = f"# {TITLE}\n\nrun {run} {uuid.uuid4().hex}\n"
            started = time.time()
            post = requests.post(
                f"{base}/api/v1/ingest",
                headers={**auth, "Content-Type": "application/json"},
                json={"content": body},
                timeout=30,
            )
            posted_at = time.time()
            if post.status_code not in (200, 201):
                results.append({"run": run, "error": post.status_code, "body": post.text[:200]})
                continue
            note = post.json()
            created.append(note)
            frame = reader.wait_for(
                lambda f, note_id=note["id"]: f["data"].get("memo_id") == note_id
                or (f["data"].get("title") == TITLE and f["data"].get("memo_id") == note_id),
                args.timeout,
            )
            if frame is None:
                results.append({"run": run, "id": note["id"], "received": False, "waited_ms": args.timeout * 1000})
                continue
            # Keep listening past one poll tick: a frame that arrived by the local push must not
            # be sent again by the cursor fallback.
            time.sleep(args.settle)
            frames_for_id = [f for f in reader.snapshot() if f["data"].get("memo_id") == note["id"]]
            results.append(
                {
                    "run": run,
                    "id": note["id"],
                    "frames_for_id": len(frames_for_id),
                    "channels": [
                        (f["data"].get("data") or {}).get("via") if isinstance(f["data"].get("data"), dict) else None
                        for f in frames_for_id
                    ],
                    "dedup": note.get("dedup", 0),
                    "received": True,
                    "event": frame["data"].get("type") if "type" in frame["data"] else frame["type"],
                    "channel": frame["data"].get("data", {}).get("via") if isinstance(frame["data"].get("data"), dict) else None,
                    "version": frame["data"].get("version"),
                    "latency_ms": round((frame["at"] - started) * 1000),
                    "post_ms": round((posted_at - started) * 1000),
                    "since_post_ms": round((frame["at"] - posted_at) * 1000),
                }
            )
        stream.close()

    for row in results:
        print(json.dumps({"step": "measure", **row}, ensure_ascii=False))

    if args.keep:
        return 0

    for note in created:
        note_id = note["id"]
        # `?hard=true` is the documented purge and needs an admin key; a write key is refused.
        purge = requests.delete(f"{base}/api/v1/pages/{note_id}?hard=true", headers=auth, timeout=20)
        print(json.dumps({"step": "purge", "id": note_id, "status": purge.status_code, "body": purge.text[:120]}, ensure_ascii=False))
    ids = [note["id"] for note in created]
    print(json.dumps({"step": "purge_ids", "ids": ids}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
