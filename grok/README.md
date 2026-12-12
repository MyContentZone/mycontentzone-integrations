# Use MyContentZone from Grok

Grok can schedule and manage posts for you once it is connected to MyContentZone. You create a key in MyContentZone, then give that key to Grok. After the connection is on, you can say something like: "Schedule a post to my X account for Friday at 9am."

That does not work yet. MyContentZone's connection point for Grok is not switched on. It will live at <https://app.mycontentzone.io/mcp>. The server still has to be merged and turned on. Until then, Grok has nothing to call.

Grok reaches MyContentZone through that address, using a remote MCP server. MCP is a common way for an assistant to call tools on a service you own. The key is sent on each request as `Authorization: Bearer <key>`. The public REST API is a different address, <https://app.mycontentzone.io/api/public/v1>. Grok does not call that REST API. Media upload tools are not part of this connection yet, so Grok cannot attach images or video until those tools exist.

## Create a key

1. Open <https://app.mycontentzone.io> and sign in.
2. Go to Settings, then API keys.
3. Create a key and copy it.

Keep the key private. Do not put it in this repository, in a chat, or in a screenshot. The examples below read it from an environment variable named `MYCONTENTZONE_API_KEY`. Nothing in this folder contains a real key.

## What Grok can do with the key

Once the server is on and the key is connected, Grok can:

- List the social accounts you have connected
- List posts, and open one post
- Create a post, schedule it, or publish it now
- Move a scheduled post to a new time
- Cancel a post

## Where you can connect it

People use Grok in more than one place. Official xAI documentation does not give every place the same way to send a key. Use the section that matches how you use Grok. The links at the bottom are the pages these steps come from.

### grok.com

This is the consumer app at [grok.com/connectors](https://grok.com/connectors).

The connectors guide says:

1. Go to [grok.com/connectors](https://grok.com/connectors).
2. Click New Connector, then select Custom.
3. Enter the server address `https://app.mycontentzone.io/mcp`.
4. Complete any authentication the page asks for.

On a Business or Enterprise team, an admin has to add the connector before members can use it. The admin guide says to sign in at [console.x.ai](https://console.x.ai), open the team, go to Grok Business, then Connectors, choose Add Connector, select Other, and enter the same server address.

The grok.com guides do not say that this screen has a box for a custom header, or a box where you paste a MyContentZone API key. They say to complete "any required authentication", and the tunneling page says an API key or a browser sign-in is finished in Grok, without showing the fields. If the page only offers a browser login and there is nowhere to paste the key or set an `Authorization` header, this app cannot send the key with what xAI has published. Use Grok Bot, the Grok command line, or the API example below instead. Do not invent a field the page does not show.

You do not need a tunnel. The hosted address is already on the public internet. The tunneling page is only for a server running on your own machine.

### Grok Bot (desktop)

Grok Bot's app guide documents a custom connector with headers. This is a different product from the grok.com connectors page above.

1. Open Connect apps.
2. At the bottom, choose Add a custom connector.
3. Enter a name such as MyContentZone.
4. Set the type to Remote HTTPS.
5. Set the server URL to `https://app.mycontentzone.io/mcp`.
6. In the optional HTTP headers, add a header named `Authorization`. The value is the word `Bearer`, then a space, then your MyContentZone key.
7. Leave the OAuth client id empty. MyContentZone's connection uses the key, and this guide does not set up an OAuth app.
8. Choose Add plugin.

The MCP support page for Grok Bot lists static bearer tokens and custom HTTP headers as supported, configured through those custom connector headers. If the form you see has no HTTP headers field, it does not match that guide. Stop and use the command line or the API example.

### Grok command line

The Grok terminal app can store the header itself. From the MCP servers guide, with `MYCONTENTZONE_API_KEY` already set in the environment:

```bash
grok mcp add --transport http mycontentzone https://app.mycontentzone.io/mcp \
  --header "Authorization: Bearer ${MYCONTENTZONE_API_KEY}"
```

That writes your user config. The same guide shows the file form. Copy the stanza in [`config.toml.example`](config.toml.example) into `~/.grok/config.toml`. Grok expands `${MYCONTENTZONE_API_KEY}` when it loads the file, so the key stays in the environment and not in the file. Do not paste the key into a config file you might commit.

`grok mcp doctor mycontentzone` checks that the config loads. It will fail until the server is switched on.

### From a program (xAI API)

The xAI API can call the same remote server while it answers a request. You need an xAI key as well, from the [xAI console API keys page](https://console.x.ai). The quickstart names that variable `XAI_API_KEY`.

Two examples do the same thing. Both ask Grok to list connected accounts and posts, and both tell it not to create, change, or cancel anything, so a first run does not publish a post. Edit the prompt in the file when you want Grok to schedule something.

Python, using the official `xai-sdk` package:

```bash
pip install -r grok/requirements.txt
export XAI_API_KEY="your xAI key"
export MYCONTENTZONE_API_KEY="your MyContentZone key"
python grok/ask.py
```

curl against `https://api.x.ai/v1/responses`:

```bash
export XAI_API_KEY="your xAI key"
export MYCONTENTZONE_API_KEY="your MyContentZone key"
bash grok/ask.sh
```

The request shape is in [`mcp-tool.example.json`](mcp-tool.example.json). The `authorization` value there is a placeholder. The scripts do not read that file. They build the same object from the environment.

The remote MCP guide says `authorization` is a token that will be set in the `Authorization` header. Its own samples call a public server and do not show a token. The speech-to-speech guide uses the same field and shows the value as `Bearer your-token-here`, so these examples pass `Bearer` plus the MyContentZone key. The Python SDK forwards that string as you give it. `headers` (and `extra_headers` in the Python SDK) are for extra headers. These examples do not also put `Authorization` there, so the key is not sent twice.

The examples do not set `allowed_tools`. The tool names come from the server, and this repository does not hard-code them. The prompt asks Grok not to change anything. That is a request, not a hard limit. After the server is on, you can add the read-only tool names to `allowed_tools` if you want Grok blocked from creating or canceling posts.

`require_approval` and `connector_id` are listed on the API and are not supported.

The model name in the examples is `grok-4.7`, which is the model in the current remote MCP samples. Set `XAI_MODEL` if you need a different one.

## Check the server without Grok

[`smoke_test.py`](smoke_test.py) talks only to MyContentZone. It does not call xAI and does not spend xAI credits.

```bash
export MYCONTENTZONE_API_KEY="your MyContentZone key"
python grok/smoke_test.py
```

It sends `initialize`, then `notifications/initialized`, then `tools/list`, then one read-only call that lists posts. It prefers a tool named `list_posts`, `list-posts`, or `listPosts`. If none of those exist, it uses a tool whose name contains both "list" and "post". Set `MYCONTENTZONE_SMOKE_TOOL` to the exact tool name if the server uses another one. The script refuses to call a tool whose name looks like create, schedule, publish, reschedule, or cancel unless you set that variable yourself.

The default address is `https://app.mycontentzone.io/mcp`. `MYCONTENTZONE_MCP_URL` can point at another `https://` address. `http://` is allowed only for `localhost`, `127.0.0.1`, or `::1`, so the key is not sent in the clear to a remote server. The script reads keys only from the environment.

When this guide was written, a request to that address still returned the normal website rather than MCP. The script reports that and stops.

If the server speaks the July 2026 MCP revision, which no longer starts with `initialize`, the script says so and continues with `tools/list` and the same read-only call. That revision is documented as a change from the `initialize` handshake used by the 2025 revisions.

## Files

| File | What it is |
| --- | --- |
| `README.md` | This guide |
| `mcp-tool.example.json` | The xAI API tool object, with a placeholder instead of a key |
| `config.toml.example` | The Grok command-line config, with the key left in the environment |
| `ask.py` | Python example using `xai-sdk` |
| `ask.sh` | The same request with curl |
| `requirements.txt` | The Python package the example imports |
| `smoke_test.py` | Initialize, list tools, and list posts against the live server |

There is no marketplace listing and no published package. grok.com does not publish a file format for a custom connector. The JSON file is the API tool object. The TOML file is the command-line config.

## Sources

These are the official xAI pages used above. `docs.x.ai` redirects to `docs.grok.com`.

- Remote MCP tools (xAI API and SDKs): <https://docs.x.ai/developers/tools/remote-mcp>
- Speech-to-speech guide, which shows `authorization` as `Bearer your-token-here`: <https://docs.x.ai/developers/model-capabilities/audio/speech-to-speech>
- API quickstart (`XAI_API_KEY`, `pip install xai-sdk`): <https://docs.x.ai/developers/quickstart>
- grok.com connectors, including custom MCP: <https://docs.x.ai/grok/connectors>
- Custom MCP tunneling (public address required; API keys still completed in Grok): <https://docs.x.ai/grok/connectors/custom-mcp-tunneling>
- Business and Enterprise connector admin: <https://docs.x.ai/grok/connector-management>
- Grok command-line MCP servers and headers: <https://docs.x.ai/build/features/mcp-servers>
- Grok Bot custom connector, including HTTP headers: <https://docs.x.ai/grok-bot/computer-and-apps>
- Grok Bot MCP support (bearer tokens and custom headers): <https://docs.x.ai/grok-bot/mcp>
