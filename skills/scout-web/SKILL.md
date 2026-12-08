---
name: scout-web
description: Drive Scout Web (scoutweb.one), an anti-detect browser, through its desktop app's `scout` MCP server. Use when the user wants to list, open or manage their Scout browser profiles, browse a site inside a profile, build, run or debug Scout automations, check automation runs, set up notify or AI connectors, or connect Claude Code / Codex to Scout Web.
---

# Scout Web

Scout Web manages **profiles**: isolated browser identities, each with its own proxy,
fingerprint and cookie jar. **Automations** are JSON step lists that the desktop app runs
on a profile. An agent drives all of it through the `scout` MCP server that ships inside
the Scout Web desktop app (tools named `scout_*`).

## 0. Check the connection

Call `scout_list_profiles`. If the `scout_*` tools are missing or the call fails, read
[references/connect.md](references/connect.md) and walk the user through it. In short: open
the desktop app → **Integrations** → Claude Code or Codex → **Connect** → restart the agent.
Never ask the user to paste the API key into chat.

## Guardrails (always)

- **No credentials into a session.** A launched profile is an anonymous identity. Never
  type, paste, `scout_eval` or navigate passwords, API keys, tokens, card numbers or the
  user's personal details into it. Sign-ins belong in automations that use
  `{{profile.email}}` / `{{profile.password}}`, which the app fills in at run time.
- **Never print secrets.** Don't echo `SCOUT_API_TOKEN`, connector `config` values, proxy
  passwords or Telegram bot tokens back to the user, and don't write them into files you
  commit.
- **Ask before anything destructive or identity-changing:** `scout_delete_profile`,
  `scout_delete_automation`, `scout_delete_connector`, `scout_update_fingerprint`,
  `scout_assign_proxy` or changing `proxyMode`, `scout_launch_profile` with
  `relaunch: true`, `scout_test_connector` (it sends a real message), and creating
  profiles or connectors. Say exactly what will change, then wait for a yes.
- **Read before you touch** an unfamiliar profile: `scout_get_profile` and
  `scout_profile_notes`. After you change something, leave a short
  `scout_add_profile_note` saying what and why.
- **Don't disturb a person's session:** call `scout_profile_session` before launching. If
  it is already open, reuse it; don't relaunch it.
- A **403** means the key is folder-scoped (it can't see that profile, or can't edit
  automations). Don't retry; tell the user.

## Browse in a profile

1. `scout_list_profiles`, then pick by name or tag. Confirm with the user if more than
   one fits.
2. `scout_profile_session`, then `scout_launch_profile` (reuses an open session).
3. `scout_navigate` → `scout_read_page` (prefer text; pass `selector` to read one region)
   → `scout_screenshot` only when layout matters.
4. `scout_close_profile` when done, unless the user wants it left open. It only closes
   sessions this key opened.

Stay read-only unless the user asked you to act on the site. Respect the site's terms.

## Build and run an automation

1. `scout_automation_schema` for the step vocabulary. Offline copy:
   [references/step-schema.md](references/step-schema.md).
2. Look for an existing one first (`scout_list_automations`, `scout_get_automation`).
3. Write the steps. Each step is flat (`{"id": "s1", "type": "goto", "url": "…"}`),
   every `id` is unique, and inputs that vary are `parameters` read as `{{vars.name}}`.
   Patterns and pitfalls: [references/workflows.md](references/workflows.md).
4. `scout_create_automation` (or `scout_update_automation`). If validation fails, the
   error names the exact path. Fix that path and resend.
5. `scout_run_automation` with `automationId`, `profileId`, `vars`. It returns a run id at
   once. API runs close the browser when they finish unless the automation has
   `closeOnFinish: false`. Set that if the profile was already open.
6. Poll `scout_automation_runs` until the status is no longer `running`. Report `ok`, or
   the failed step and its error. While it runs you can `scout_read_page` /
   `scout_screenshot` the same profile to see where it is.
7. **Runs don't return extracted values.** `scout_automation_runs` gives status only, not
   the `vars` that `extract` / `aiPrompt` wrote. To get output back: keep
   `closeOnFinish: false` and `scout_read_page` the result afterwards, or end the
   automation with a `notify` step (or `httpRequest` to an endpoint the user names).

Creating, editing or deleting automations needs a key with **All folders** access.

## Leads

Lead search (scoutweb.one → Dashboard → Leads) is queued on the website and run by the
desktop app's lead finder. **No MCP tool or API reads or queues leads yet.** Send the user
to the dashboard for their lead list. If they want ad-hoc research, browse in a suitable
profile as above, read only, and return what you found in chat.

## More

- All tools, their HTTP equivalents and error meanings: [references/tools.md](references/tools.md)
- Connection and config for Claude Code, Codex and others: [references/connect.md](references/connect.md)
