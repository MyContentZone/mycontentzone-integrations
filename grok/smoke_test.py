#!/usr/bin/env python3
"""Smoke-test the live MyContentZone MCP server.

initialize, then tools/list, then one read-only list-posts call.
Reads MYCONTENTZONE_API_KEY from the environment. Does not call xAI.

The default server is https://app.mycontentzone.io/mcp.
Set MYCONTENTZONE_MCP_URL to another https:// address.
http:// is allowed only for localhost, 127.0.0.1, or ::1.
Set MYCONTENTZONE_SMOKE_TOOL to force a tool name.
"""

from __future__ import annotations

import json
import os
import re
import sys
import urllib.error
import urllib.request
from urllib.parse import urlparse

DEFAULT_URL = "https://app.mycontentzone.io/mcp"
CLIENT_NAME = "mycontentzone-grok-smoke"
CLIENT_VERSION = "0.1.0"
# Last Streamable HTTP revision that still starts with initialize,
# then the earlier revisions a server may negotiate down to.
LEGACY_VERSIONS = ("2025-11-25", "2025-06-18", "2025-03-26")
MODERN_VERSION = "2026-07-28"
PREFERRED_TOOLS = ("list_posts", "list-posts", "listPosts")
WRITE_WORDS = (
    "create",
    "schedule",
    "publish",
    "reschedule",
    "cancel",
    "delete",
    "update",
    "remove",
)
MAX_BODY = 1_000_000
TIMEOUT = 60
LOCAL_HTTP_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})


class SmokeFailure(Exception):
    def __init__(
        self,
        message: str,
        *,
        status: int | None = None,
        code: int | None = None,
        supported: list[str] | None = None,
    ) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.supported = supported or []


def env_value(name: str) -> str:
    return os.environ.get(name, "").strip()


def mcp_url_problem(url: str) -> str | None:
    """Return an error message when the URL would send the key in the clear, or is not http(s)."""
    parsed = urlparse(url)
    host = parsed.hostname
    if parsed.scheme == "https" and host:
        return None
    if parsed.scheme == "http" and host in LOCAL_HTTP_HOSTS:
        return None
    return (
        "MYCONTENTZONE_MCP_URL must use https://. "
        "http:// is allowed only for localhost, 127.0.0.1, or ::1."
    )


def redact(text: str, secret: str) -> str:
    if secret and secret in text:
        return text.replace(secret, "[redacted]")
    return text


class McpClient:
    def __init__(self, url: str, api_key: str) -> None:
        self.url = url
        self.api_key = api_key
        self.session_id = ""
        self.protocol_version = ""
        self._next_id = 1
        self._opener = urllib.request.build_opener(_NoRedirect())

    def request(self, method: str, params: dict | None, *, notify: bool = False) -> dict | None:
        message: dict = {"jsonrpc": "2.0", "method": method}
        if params is not None:
            message["params"] = params
        if not notify:
            message["id"] = self._next_id
            self._next_id += 1

        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
            "Authorization": f"Bearer {self.api_key}",
        }
        if self.protocol_version and self.protocol_version >= "2025-06-18":
            headers["MCP-Protocol-Version"] = self.protocol_version
        if self.session_id:
            headers["Mcp-Session-Id"] = self.session_id
        if self.protocol_version == MODERN_VERSION:
            headers["Mcp-Method"] = method
            if method == "tools/call" and params and params.get("name"):
                headers["Mcp-Name"] = str(params["name"])

        raw = json.dumps(message).encode("utf-8")
        req = urllib.request.Request(self.url, data=raw, headers=headers, method="POST")
        try:
            with self._opener.open(req, timeout=TIMEOUT) as response:
                status = response.status
                content_type = response.headers.get("Content-Type", "")
                session = response.headers.get("Mcp-Session-Id", "")
                body = response.read(MAX_BODY + 1)
        except urllib.error.HTTPError as exc:
            status = exc.code
            content_type = exc.headers.get("Content-Type", "") if exc.headers else ""
            session = exc.headers.get("Mcp-Session-Id", "") if exc.headers else ""
            body = exc.read(MAX_BODY + 1)
        except urllib.error.URLError as exc:
            raise SmokeFailure(f"Could not reach the MCP server: {exc.reason}") from exc

        if session:
            self.session_id = session
        if len(body) > MAX_BODY:
            raise SmokeFailure("The MCP response was larger than this smoke test will read.")

        text = body.decode("utf-8", errors="replace")
        if notify and status in (200, 202, 204) and not text.strip():
            return None
        if "text/html" in content_type.lower() or text.lstrip().startswith("<"):
            hosted = self.url.rstrip("/") == DEFAULT_URL
            extra = " The hosted server is not switched on yet." if hosted else ""
            raise SmokeFailure(
                f"The MCP server returned HTTP {status} as HTML, not a tool response.{extra}",
                status=status,
            )
        if not text.strip():
            if notify and status in (200, 202, 204):
                return None
            raise SmokeFailure(
                f"The MCP server returned HTTP {status} with an empty body.",
                status=status,
            )

        payload = _parse_body(text, content_type)
        code, supported = _error_parts(payload)
        if status >= 400:
            raise SmokeFailure(
                f"HTTP {status}: {_error_text(payload)}",
                status=status,
                code=code,
                supported=supported,
            )
        if isinstance(payload, dict) and payload.get("error"):
            raise SmokeFailure(
                _error_text(payload),
                status=status,
                code=code,
                supported=supported,
            )
        if notify:
            return payload if isinstance(payload, dict) else None
        if not isinstance(payload, dict) or "result" not in payload:
            raise SmokeFailure("The MCP server did not return a JSON-RPC result.")
        result = payload["result"]
        if not isinstance(result, dict):
            raise SmokeFailure("The MCP result was not an object.")
        return result


def _parse_body(text: str, content_type: str) -> dict:
    if "text/event-stream" in content_type.lower() or text.lstrip().startswith("data:") or text.lstrip().startswith("event:"):
        decoded = _parse_sse(text)
        if decoded is None:
            raise SmokeFailure("The MCP event stream did not contain a JSON-RPC message.")
        return decoded
    try:
        parsed = json.loads(text)
    except json.JSONDecodeError as exc:
        raise SmokeFailure(f"The MCP server did not return JSON ({exc.msg}).") from exc
    if not isinstance(parsed, dict):
        raise SmokeFailure("The MCP server returned JSON that was not an object.")
    return parsed


def _parse_sse(text: str) -> dict | None:
    """Return the last JSON-RPC response in an SSE body. Ignore comments and notifications."""
    found: dict | None = None
    data_lines: list[str] = []

    def flush() -> None:
        nonlocal found
        if not data_lines:
            return
        raw = "\n".join(data_lines).strip()
        data_lines.clear()
        if not raw or raw == "[DONE]":
            return
        try:
            parsed = json.loads(raw)
        except json.JSONDecodeError:
            return
        if isinstance(parsed, dict) and ("result" in parsed or "error" in parsed):
            found = parsed

    for line in text.splitlines():
        if line == "":
            flush()
            continue
        if line.startswith(":"):
            continue
        if line.startswith("data:"):
            data_lines.append(line[5:].lstrip())
    flush()
    return found


def _error_text(payload: dict) -> str:
    error = payload.get("error")
    if isinstance(error, dict):
        code = error.get("code")
        message = error.get("message") or "MCP error"
        data = error.get("data")
        extra = ""
        if isinstance(data, dict) and data.get("supported"):
            extra = f" Supported versions: {', '.join(str(item) for item in data['supported'])}."
        if code is None:
            return f"{message}.{extra}"
        return f"{message} ({code}).{extra}"
    return json.dumps(payload)[:500]


def _error_parts(payload: dict) -> tuple[int | None, list[str]]:
    error = payload.get("error") if isinstance(payload, dict) else None
    if not isinstance(error, dict):
        return None, []
    code = error.get("code")
    code_int = code if isinstance(code, int) else None
    data = error.get("data")
    supported: list[str] = []
    if isinstance(data, dict) and isinstance(data.get("supported"), list):
        supported = [str(item) for item in data["supported"] if isinstance(item, str)]
    return code_int, supported


def initialize(client: McpClient) -> str:
    """Run the legacy handshake. Return 'legacy', or 'modern' when the server does not use initialize."""
    attempted: list[str] = []
    versions = list(LEGACY_VERSIONS)
    index = 0
    last_error: SmokeFailure | None = None
    while index < len(versions):
        version = versions[index]
        index += 1
        if version in attempted or version >= MODERN_VERSION:
            continue
        attempted.append(version)
        client.protocol_version = ""
        try:
            result = client.request(
                "initialize",
                {
                    "protocolVersion": version,
                    "capabilities": {},
                    "clientInfo": {"name": CLIENT_NAME, "version": CLIENT_VERSION},
                },
            )
        except SmokeFailure as exc:
            last_error = exc
            if exc.code == -32601:
                break
            if exc.status in (401, 403) or "not switched on" in str(exc):
                raise
            legacy = [item for item in exc.supported if item < MODERN_VERSION]
            if exc.supported and not legacy:
                break
            for advertised in legacy:
                if advertised not in versions and advertised not in attempted:
                    versions.append(advertised)
            if exc.code == -32022 or exc.supported:
                continue
            raise
        if result is None:
            continue
        agreed = str(result.get("protocolVersion") or version)
        client.protocol_version = agreed
        print(f"initialize: ok, protocol {agreed}")
        try:
            client.request("notifications/initialized", {}, notify=True)
            print("notifications/initialized: ok")
        except SmokeFailure as exc:
            print(f"notifications/initialized: skipped ({exc})")
        return "legacy"

    if last_error and last_error.code != -32601 and not last_error.supported:
        raise last_error
    print(
        "initialize: the server did not accept the initialize handshake. "
        f"Trying the {MODERN_VERSION} protocol, which calls tools directly."
    )
    return "modern"


def modern_params(params: dict | None) -> dict:
    body = dict(params or {})
    meta = dict(body.get("_meta") or {})
    meta["io.modelcontextprotocol/protocolVersion"] = MODERN_VERSION
    meta["io.modelcontextprotocol/clientInfo"] = {
        "name": CLIENT_NAME,
        "version": CLIENT_VERSION,
    }
    meta["io.modelcontextprotocol/clientCapabilities"] = {}
    body["_meta"] = meta
    return body


def list_tools(client: McpClient, era: str) -> list[dict]:
    tools: list[dict] = []
    cursor = None
    for _ in range(20):
        params: dict = {}
        if cursor:
            params["cursor"] = cursor
        if era == "modern":
            client.protocol_version = MODERN_VERSION
            params = modern_params(params)
        result = client.request("tools/list", params)
        if result is None:
            break
        batch = result.get("tools") or []
        if not isinstance(batch, list):
            raise SmokeFailure("tools/list did not return a tool list.")
        tools.extend(item for item in batch if isinstance(item, dict))
        cursor = result.get("nextCursor")
        if not cursor:
            break
    return tools


def name_tokens(name: str) -> set[str]:
    spaced = re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", name)
    return {part.lower() for part in re.split(r"[^a-zA-Z0-9]+", spaced) if part}


def looks_like_write(name: str) -> bool:
    return bool(name_tokens(name) & set(WRITE_WORDS))


def choose_tool(tools: list[dict], override: str) -> dict:
    by_name = {str(tool.get("name") or ""): tool for tool in tools}
    if override:
        tool = by_name.get(override)
        if tool is None:
            names = ", ".join(sorted(by_name)) or "(none)"
            raise SmokeFailure(
                f"MYCONTENTZONE_SMOKE_TOOL={override} is not in tools/list. Tools: {names}"
            )
        if looks_like_write(override):
            print(f"warning: {override} looks like a write. Calling it because you named it.")
        return tool

    for name in PREFERRED_TOOLS:
        if name in by_name and not looks_like_write(name):
            return by_name[name]

    matches = []
    for tool in tools:
        name = str(tool.get("name") or "")
        compact = name.lower().replace("-", "").replace("_", "")
        if "list" in compact and "post" in compact and not looks_like_write(name):
            annotations = tool.get("annotations")
            hint = annotations.get("readOnlyHint") if isinstance(annotations, dict) else None
            matches.append((hint is not True, len(name), tool))
    if matches:
        matches.sort(key=lambda item: (item[0], item[1]))
        return matches[0][2]

    names = ", ".join(sorted(name for name in by_name if name)) or "(none)"
    raise SmokeFailure(
        "No read-only list-posts tool was found. "
        f"Set MYCONTENTZONE_SMOKE_TOOL to the tool name. Tools: {names}"
    )


def call_readonly(client: McpClient, tool: dict, era: str) -> dict:
    name = str(tool.get("name") or "")
    schema = tool.get("inputSchema") if isinstance(tool.get("inputSchema"), dict) else {}
    required = schema.get("required") if isinstance(schema, dict) else None
    if isinstance(required, list) and required:
        joined = ", ".join(str(item) for item in required)
        raise SmokeFailure(
            f"{name} requires arguments ({joined}). "
            "This smoke test only calls a tool that accepts an empty argument object."
        )
    params: dict = {"name": name, "arguments": {}}
    if era == "modern":
        client.protocol_version = MODERN_VERSION
        params = modern_params(params)
    result = client.request("tools/call", params)
    if result is None:
        raise SmokeFailure(f"{name} returned an empty result.")
    return result


def preview(result: dict, secret: str) -> str:
    if result.get("isError"):
        text = json.dumps(result)[:400]
        raise SmokeFailure(f"The list-posts call returned an error: {redact(text, secret)}")
    content = result.get("content")
    chunks: list[str] = []
    if isinstance(content, list):
        for item in content:
            if isinstance(item, dict) and item.get("type") == "text":
                chunks.append(str(item.get("text") or ""))
    if not chunks and result.get("structuredContent") is not None:
        chunks.append(json.dumps(result["structuredContent"]))
    shown = redact("\n".join(chunks).strip(), secret)
    if len(shown) > 400:
        shown = shown[:400] + "..."
    return shown or "(empty result)"


def main() -> int:
    sys.stdout.reconfigure(line_buffering=True)
    sys.stderr.reconfigure(line_buffering=True)
    api_key = env_value("MYCONTENTZONE_API_KEY")
    if not api_key:
        print("Set MYCONTENTZONE_API_KEY.", file=sys.stderr)
        return 2
    url = env_value("MYCONTENTZONE_MCP_URL") or DEFAULT_URL
    problem = mcp_url_problem(url)
    if problem:
        print(problem, file=sys.stderr)
        return 2

    client = McpClient(url, api_key)
    try:
        era = initialize(client)
        tools = list_tools(client, era)
        names = [str(tool.get("name") or "") for tool in tools]
        print("tools/list: " + (", ".join(name for name in names if name) or "(none)"))
        tool = choose_tool(tools, env_value("MYCONTENTZONE_SMOKE_TOOL"))
        name = str(tool.get("name") or "")
        print(f"calling: {name}")
        result = call_readonly(client, tool, era)
        print(f"{name}: ok")
        print(preview(result, api_key))
    except SmokeFailure as exc:
        print(redact(str(exc), api_key), file=sys.stderr)
        return 1
    return 0


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: ARG002
        return None


if __name__ == "__main__":
    raise SystemExit(main())
