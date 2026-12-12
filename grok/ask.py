#!/usr/bin/env python3
"""Ask Grok to call MyContentZone's MCP tools.

Reads XAI_API_KEY and MYCONTENTZONE_API_KEY from the environment.
Does not read a key from disk. The prompt is read-only so a first run
does not publish, reschedule, or cancel a post.

https://docs.x.ai/developers/tools/remote-mcp
"""

from __future__ import annotations

import os
import sys

MCP_URL = "https://app.mycontentzone.io/mcp"
DEFAULT_MODEL = "grok-4.7"
PROMPT = (
    "Using the MyContentZone tools, list the social accounts I have connected "
    "and the latest posts you can see. Do not create, schedule, publish, "
    "reschedule, or cancel anything."
)


def env_value(name: str) -> str:
    return os.environ.get(name, "").strip()


def redact_secrets(text: str) -> str:
    """Remove both API keys from text this script prints."""
    secrets = [env_value("XAI_API_KEY"), env_value("MYCONTENTZONE_API_KEY")]
    for secret in sorted((value for value in secrets if value), key=len, reverse=True):
        text = text.replace(secret, "[redacted]")
    return text


def main() -> int:
    xai_key = env_value("XAI_API_KEY")
    content_key = env_value("MYCONTENTZONE_API_KEY")
    if not xai_key or not content_key:
        print("Set XAI_API_KEY and MYCONTENTZONE_API_KEY.", file=sys.stderr)
        return 2

    try:
        from xai_sdk import Client
        from xai_sdk.chat import user
        from xai_sdk.tools import mcp
    except ImportError:
        print(
            "Install the xAI SDK first: pip install -r grok/requirements.txt",
            file=sys.stderr,
        )
        return 2

    model = env_value("XAI_MODEL") or DEFAULT_MODEL
    client = Client(api_key=xai_key)
    chat = client.chat.create(
        model=model,
        tools=[
            mcp(
                server_url=MCP_URL,
                server_label="mycontentzone",
                server_description=(
                    "MyContentZone scheduling. List connected accounts and posts. "
                    "Get one post. Create, schedule, or publish a post. "
                    "Reschedule or cancel a post."
                ),
                # The speech-to-speech guide sets this field to
                # "Bearer your-token-here". The SDK forwards the string.
                authorization=f"Bearer {content_key}",
            )
        ],
    )
    chat.append(user(PROMPT))
    response = chat.sample()

    print(response.content)
    calls = list(response.tool_calls)
    if not calls:
        print("\nGrok did not report a MyContentZone tool call.", file=sys.stderr)
        return 1

    print("\nTool calls:")
    for call in calls:
        function = getattr(call, "function", None)
        name = getattr(function, "name", "") or "(unnamed)"
        arguments = getattr(function, "arguments", "") or ""
        print(f"- {name} {arguments}")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(redact_secrets(f"{type(exc).__name__}: {exc}"), file=sys.stderr)
        raise SystemExit(1) from None
