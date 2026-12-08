# Agent skills

`scout-web/` is an agent skill that teaches Claude (Claude Code, Claude apps) and OpenAI
Codex to drive Scout Web through the desktop app's `scout` MCP server
(`electron/mcp/server.cjs`). Both tools use the same format: a folder with `SKILL.md`
(YAML frontmatter `name` + `description`) plus `references/` and `scripts/`.

The skill does not ship inside the app, and nothing here changes a release.

## Install

The agent also needs the MCP server: in the desktop app, open **Integrations** →
Claude Code or Codex → **Connect**. See `scout-web/references/connect.md`.

### Claude Code

Personal (all projects):

```bash
mkdir -p ~/.claude/skills && cp -R skills/scout-web ~/.claude/skills/
```

Or for one project, copy it to `<project>/.claude/skills/scout-web`. Start a new session.
`/skills` should list `scout-web`, and Claude loads it when you ask about Scout profiles
or automations.

### Claude apps (claude.ai / desktop)

Zip the folder (`cd skills && zip -r scout-web.zip scout-web`), then upload it under
Settings → Capabilities → Skills. The `scout` MCP server is local, so the workflows only
run where the desktop app is reachable: Claude Code or Claude Desktop on the same
machine.

### Codex

```bash
mkdir -p ~/.codex/skills && cp -R skills/scout-web ~/.codex/skills/
```

Or for one repo, copy it to `<repo>/.agents/skills/scout-web` (Codex discovers project
skills there; verified with codex-cli 0.154). Restart Codex. For a repo that should always know about Scout, also add to its
`AGENTS.md`:

```md
## Scout Web
Browser profiles and automations are driven through the `scout` MCP server.
Follow ~/.codex/skills/scout-web/SKILL.md: check the connection with scout_list_profiles,
never send credentials into a launched profile, never print keys, and ask before
deleting or changing a profile's proxy or fingerprint.
```

## Keeping it in sync

`scout-web/references/step-schema.md` is generated from
`electron/automation/step-schema.json`. After changing step types:

```bash
node skills/scout-web/scripts/build-step-reference.cjs
```

`--check` exits 1 if the file is stale. When adding or renaming an MCP tool
(`electron/mcp/tools.cjs`, `electron/api/routes.json`), update
`scout-web/references/tools.md` too.

## Known gaps (not built)

These block or limit workflows an agent might be asked for:

1. **Leads aren't reachable by an agent.** Lead jobs and results live in Supabase
   (`lead_jobs`, `leads`) and the scoutweb.one dashboard. No MCP tool or API lists leads
   or queues a search. Smallest fix: `scout_list_leads` / `scout_queue_lead_search` tools
   in the desktop MCP server, reading through the app's signed-in Supabase session.
2. **Web API keys do nothing yet.** scoutweb.one → Dashboard mints `api_tokens` (stored
   hashed), but no route verifies them. A cloud agent with no desktop app has no way in.
   A remote MCP endpoint on scoutweb.one authenticated by these keys would close this.
3. **Everything needs the desktop app running** on the agent's machine (loopback API on
   127.0.0.1:39219). Claude on the web and Codex Cloud can't reach it.
4. **Run output isn't readable.** `scout_automation_runs` returns status, timing and the
   failed step, but not the variables the run extracted. An agent has to re-read the
   page (with `closeOnFinish: false`) or route output through a `notify` step. Smallest
   fix: include the run's final `vars` (secrets masked) in `/v1/automations/runs`, or a
   `scout_get_run` tool.
5. **No restore / permanent delete** of profiles or automations over the API: Trash is
   app-only (by design).
6. **Recording an automation** (desktop 1.0.92) is app-only. The agent writes steps by
   hand from the schema.
