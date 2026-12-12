# MyContentZone Integrations

Public plugins, MCP manifests, a CLI, and a JavaScript SDK for [MyContentZone](https://mycontentzone.io).

MyContentZone is a content hub: compose a post once and publish it to the networks you choose, with scheduling and a calendar.

This repository will hold:

- Agent plugins and manifests for Claude, Grok, ChatGPT, Cursor, and others
- A command-line tool
- A JavaScript SDK for the public API

The public API and hosted MCP server are part of the MyContentZone product. Status: **coming soon**.

## Grok

Connect Grok to MyContentZone with the guide in [grok/README.md](grok/README.md). It covers creating an API key in Settings under API keys, and connecting that key in Grok. Once the hosted MCP server is on, you can ask Grok to schedule a post. The server is not switched on yet, so the connection will not answer until then.

## Documentation

Developer guides will live at [mycontentzone.io/developers](https://mycontentzone.io/developers) (planned).

To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Pull requests are checked for internal hostnames, cloud identifiers, and secrets.

## License

MIT. See [LICENSE](LICENSE).
