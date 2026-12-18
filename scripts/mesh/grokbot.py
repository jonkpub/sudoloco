"""Manual Grok Bot bridge. Only synthetic challenge data crosses the chat boundary."""
import hashlib
import json
import re
import secrets
import sys

from mesh import compact, make_prompt, plan, require

NODES = ["edge", "edge2", "edge3"]
OBJECTIVE = "Compare Grok Bot's SHA-256 challenge result with three Workers"


def prompt(challenge):
    return (f"Calculate SHA-256 of the exact ASCII string {challenge} with no newline "
            "using Python in your runtime. Then follow these planning instructions "
            "and add challengeSha256 (lowercase hex) alongside tasks in the JSON. "
            + make_prompt(OBJECTIVE, NODES))


def validate(challenge, response):
    require(re.fullmatch("[0-9a-f]{32}", challenge), "Expected 128-bit hex challenge.")
    require(isinstance(response, dict) and response.get("challengeSha256") ==
            hashlib.sha256(challenge.encode("ascii")).hexdigest(), "Digest mismatch.")
    proposal = plan(OBJECTIVE, NODES, "grokbot", challenge, {"tasks": response.get("tasks")})
    require(all(t["dependsOn"] == ["edge"] for t in proposal["tasks"][1:]),
            "Expected parallel checks after the baseline.")
    return proposal


if __name__ == "__main__":
    if len(sys.argv) == 1:
        print(prompt(secrets.token_hex(16)))
    elif len(sys.argv) == 2:
        try:
            print(compact(validate(sys.argv[1], json.loads(sys.stdin.buffer.read(16385)))))
        except (TypeError, ValueError, RecursionError):
            sys.exit("Rejected Grok Bot response. Check the challenge and proposed graph.")
    else:
        sys.exit("Usage: grokbot.py [challenge < response.json]")
