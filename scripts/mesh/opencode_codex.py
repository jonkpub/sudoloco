"""Loopback OpenCode provider for one approved prompt, using the local Codex CLI."""

import hmac
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import secrets
import threading
import time


def run(prompt, invoke_codex, invoke_opencode):
    key = secrets.token_hex(32)

    class Provider(BaseHTTPRequestHandler):
        used = False

        def setup(self):
            self.request.settimeout(3)
            super().setup()

        def log_message(self, *args):
            pass  # Don't log headers, prompts or raw agent errors.

        def do_POST(self):
            if (self.path != "/v1/chat/completions" or
                not hmac.compare_digest(self.headers.get("Authorization", "").encode(),
                                        ("Bearer " + key).encode())):
                return self.send_error(403)
            try:
                n = int(self.headers["Content-Length"])
                if not 0 < n < 512000:
                    return self.send_error(400)
                request = json.loads(self.rfile.read(n))
                user = [m["content"] for m in request["messages"] if m["role"] == "user"]
                if request["model"] != "planner" or user != [prompt] or Provider.used:
                    return self.send_error(400)
            except (TypeError, ValueError, KeyError):
                return self.send_error(400)
            Provider.used = True
            try:
                content = json.dumps(invoke_codex(user[0]))
            except Exception:
                return self.send_error(502)
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            for delta in [{"role": "assistant", "content": content}, {}]:
                event = {"id": "plan", "object": "chat.completion.chunk",
                         "created": int(time.time()), "model": "planner",
                         "choices": [{"index": 0, "delta": delta,
                                      "finish_reason": None if delta else "stop"}]}
                self.wfile.write(("data: " + json.dumps(event) + "\n\n").encode())
            self.wfile.write(b"data: [DONE]\n\n")

    with HTTPServer(("127.0.0.1", 0), Provider) as server:
        config = {
            "provider": {"local": {
                "npm": "@ai-sdk/openai-compatible", "name": "Codex CLI",
                "options": {"baseURL": f"http://127.0.0.1:{server.server_port}/v1", "apiKey": key},
                "models": {"planner": {"name": "planner", "limit": {"context": 32000, "output": 4000}}}
            }},
            "model": "local/planner", "permission": {"*": "deny"}
        }
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            return invoke_opencode(config)
        finally:
            server.shutdown()
            thread.join()
