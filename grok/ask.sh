#!/usr/bin/env bash
# Ask Grok, through the xAI API, to call MyContentZone's MCP tools.
# Reads XAI_API_KEY and MYCONTENTZONE_API_KEY from the environment.
# The prompt is read-only so a first run does not publish a post.
# https://docs.x.ai/developers/tools/remote-mcp

set -euo pipefail

if [[ -z "${XAI_API_KEY:-}" || -z "${MYCONTENTZONE_API_KEY:-}" ]]; then
  echo "Set XAI_API_KEY and MYCONTENTZONE_API_KEY." >&2
  exit 2
fi

model="${XAI_MODEL:-grok-4.7}"

python3 - "$model" <<'PY' | curl --silent --show-error --fail-with-body \
  "https://api.x.ai/v1/responses" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer ${XAI_API_KEY}" \
  --data-binary @-
import json
import os
import sys

model = sys.argv[1]
key = os.environ["MYCONTENTZONE_API_KEY"].strip()
payload = {
    "model": model,
    "input": [
        {
            "role": "user",
            "content": (
                "Using the MyContentZone tools, list the social accounts I have "
                "connected and the latest posts you can see. Do not create, "
                "schedule, publish, reschedule, or cancel anything."
            ),
        }
    ],
    "tools": [
        {
            "type": "mcp",
            "server_url": "https://app.mycontentzone.io/mcp",
            "server_label": "mycontentzone",
            "server_description": (
                "MyContentZone scheduling. List connected accounts and posts. "
                "Get one post. Create, schedule, or publish a post. "
                "Reschedule or cancel a post."
            ),
            "authorization": f"Bearer {key}",
        }
    ],
}
json.dump(payload, sys.stdout)
PY
echo
