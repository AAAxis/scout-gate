# Connecting an agent to Scout Web

Scout Web is driven through its **desktop app**, which ships a local MCP server. Nothing
is installed separately: the server runs from inside the app bundle and talks to the
app's loopback API (`127.0.0.1:39219`). So the app must be installed, open and signed in
on the same machine as the agent.

## The easy way: let the app write the config (recommended)

1. Open the Scout Web desktop app and sign in.
2. Go to the **Integrations** tab and pick **Claude Code**, **Codex**, or another client.
3. Under *Grant access to*, choose **All folders** (needed to create or edit automations)
   or limit the key to some folders.
4. Click **Connect**. The app mints an API key and writes it straight into the client's
   config. The key is not shown in chat and the agent never needs to see it.
5. Restart the agent (a new Claude Code session, or restart Codex) so it loads the server.

Where it writes:

- Claude Code: `~/.claude.json`, under `mcpServers.scout`
- Codex: `~/.codex/config.toml`, under `[mcp_servers.scout]`
- Cursor, Gemini CLI, Windsurf, VS Code: their own `mcpServers` files

The same tab lists each key's *Can reach*, *Created* and *Last used*, and revokes keys.

## Manual config

Use this only when the app can't write the file (a different user account, a custom
location). In the Integrations tab pick **Any other MCP client**: the app shows the key
**once**. The user pastes it into the config themselves. An agent must not ask the user
to paste the key into chat, and must not print it or write it into a repository.

### Claude Code (`~/.claude.json`, or a project's `.mcp.json`)

```json
{
  "mcpServers": {
    "scout": {
      "type": "stdio",
      "command": "/Applications/Scout Web.app/Contents/MacOS/Scout Web",
      "args": ["/Applications/Scout Web.app/Contents/Resources/app.asar/electron/mcp/server.cjs"],
      "env": {
        "ELECTRON_RUN_AS_NODE": "1",
        "SCOUT_API_BASE": "http://127.0.0.1:39219",
        "SCOUT_API_TOKEN": "<paste the key here>"
      }
    }
  }
}
```

On Windows the command is the installed `Scout Web.exe` and the script is
`resources\app.asar\electron\mcp\server.cjs` beside it. The Integrations tab shows the
exact paths for the machine.

Check it: run `claude mcp list` and look for `scout … connected`.

### Codex (`~/.codex/config.toml`)

```toml
[mcp_servers.scout]
command = "/Applications/Scout Web.app/Contents/MacOS/Scout Web"
args = ["/Applications/Scout Web.app/Contents/Resources/app.asar/electron/mcp/server.cjs"]

[mcp_servers.scout.env]
ELECTRON_RUN_AS_NODE = "1"
SCOUT_API_BASE = "http://127.0.0.1:39219"
SCOUT_API_TOKEN = "<paste the key here>"
```

Check it: `codex mcp list`.

## Checking the connection without exposing the key

Call `scout_list_profiles`. If it returns profiles, you are connected.

Without MCP, `scripts/check-connection.sh` pings the local API using
`$SCOUT_API_TOKEN` from the environment and prints only the status and profile count.

## Keys on scoutweb.one

The web dashboard (scoutweb.one → Dashboard → API keys) also mints org keys. Today
nothing outside the dashboard accepts them, so **an agent cannot use a web key yet**. Use
the desktop Integrations key above. See the gaps list in the repo's `skills/README.md`.
