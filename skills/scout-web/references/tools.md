# Scout Web tools and local API

The MCP server is named `scout`. In Claude Code the tools appear as
`mcp__scout__<name>`; in Codex as `scout.<name>` or similar. Same tools either way.
`*` marks a required argument.

Every tool is a thin wrapper over the desktop app's loopback API at
`http://127.0.0.1:39219` (`Authorization: Bearer $SCOUT_API_TOKEN`). The HTTP column is
for clients without MCP.

## Profiles

| Tool | Args | HTTP | Notes |
|---|---|---|---|
| `scout_list_profiles` | folder | GET /v1/profiles | Start here. |
| `scout_get_profile` | profileId* | POST /v1/profiles/get | Proxy, status, tags, folder, fingerprint. |
| `scout_profile_notes` | profileId*, limit | POST /v1/profiles/notes | Read before acting on an unfamiliar profile. |
| `scout_add_profile_note` | profileId*, body* | POST /v1/profiles/notes/add | Filed as written by an agent. Append-only. |
| `scout_create_profile` | name*, folderId, status, tags, proxyMode, proxyId, startUrl, fingerprintOs, … | POST /v1/profiles/create | Ask first. |
| `scout_update_profile` | profileId*, name, status, tags, folderId, proxyMode, startUrl, loginUrl, automationId, automationVars, … | POST /v1/profiles/update | Ask before changing proxyMode. Use `scout_list_statuses` for valid status labels. |
| `scout_update_fingerprint` | profileId*, fingerprint* | POST /v1/profiles/update-fingerprint | Ask first. Changing identity on a logged-in profile can get the account flagged. |
| `scout_delete_profile` | profileId* | POST /v1/profiles/delete | Ask first. Moves to Trash (restorable in the app). |
| `scout_list_statuses` | | GET /v1/statuses | |
| `scout_list_folders` | | GET /v1/folders | Four separate namespaces: profiles, proxies, cookies, automations. |

## Sessions (a launched browser)

| Tool | Args | HTTP | Notes |
|---|---|---|---|
| `scout_profile_session` | profileId* | POST /v1/profiles/cdp | Check before launching, so you don't disturb a running session. |
| `scout_launch_profile` | profileId*, relaunch | POST /v1/profiles/launch-automation | Reuses an open session. `relaunch: true` closes and reopens it: ask first if a person may be using it. |
| `scout_list_tabs` | profileId* | (CDP) | |
| `scout_navigate` | profileId*, url* | (CDP) | Waits for the page to settle. |
| `scout_read_page` | profileId*, selector, maxChars | (CDP) | Visible text + title + URL. Prefer this over screenshots. |
| `scout_screenshot` | profileId*, fullPage, png | (CDP) | JPEG by default. |
| `scout_eval` | profileId*, expression* | (CDP) | Runs JS in the page. Read-only expressions only unless the user asked. |
| `scout_close_profile` | profileId* | POST /v1/profiles/close-automation | Only closes sessions this key opened. |

## Proxies

| Tool | Args | HTTP | Notes |
|---|---|---|---|
| `scout_list_proxies` | | GET /v1/proxies | |
| `scout_assign_proxy` | profileId*, proxyId* | POST /v1/profiles/assign-proxy | Ask first. |
| `scout_check_proxy` | host*, port*, username, password, type | POST /v1/proxies/check | Takes credentials: only with values the user gave for this purpose. |

## Automations

| Tool | Args | HTTP | Notes |
|---|---|---|---|
| `scout_list_automations` | | GET /v1/automations | |
| `scout_automation_schema` | | GET /v1/automations/schema | Call before writing steps. |
| `scout_get_automation` | automationId* | POST /v1/automations/get | Full step tree, same shape create takes. |
| `scout_create_automation` | name*, steps*, description, tags, parameters, schedule, timeoutMs, closeOnFinish, notifyOn, notifyConnectorId, folderId, … | POST /v1/automations/create | Validated before storing; the error names the failing path. Needs an unscoped key. |
| `scout_update_automation` | automationId*, any field above | POST /v1/automations/update | Only sent fields change; `steps` replaces the whole tree. |
| `scout_delete_automation` | automationId* | POST /v1/automations/delete | Ask first. Trash for 30 days. |
| `scout_run_automation` | automationId*, profileId*, vars | POST /v1/automations/run | Returns a run id at once; the run continues in the background. One profile per call. |
| `scout_automation_runs` | automationId*, limit | POST /v1/automations/runs | Newest first: status `running` / `ok` / `partial` / `failed` / `cancelled`, failed step, error. |

## Connectors (notify / AI) and Telegram

| Tool | Args | HTTP | Notes |
|---|---|---|---|
| `scout_list_connectors` | | GET /v1/connectors | Ids for `notify`, `aiPrompt`, `aiCheck` steps. |
| `scout_create_connector` | name*, kind*, config, isDefault | POST /v1/connectors/create | `config` holds credentials. Only if the user supplies them for this; never echo them back. |
| `scout_update_connector` | connectorId*, name, config, isDefault | POST /v1/connectors/update | |
| `scout_delete_connector` | connectorId* | POST /v1/connectors/delete | Ask first: steps naming it start failing. |
| `scout_test_connector` | connectorId* | POST /v1/connectors/test | Sends a real test message. Ask first. |
| `scout_telegram_status` | | GET /v1/telegram | Personal notifications. |
| `scout_set_telegram_pref` | automationId*, notifyOn | POST /v1/telegram/pref | |
| `scout_set_telegram_bot` | botName*, botToken* | POST /v1/telegram/bot | Write-only token. |

## App layout

| Tool | Notes |
|---|---|
| `monti_table_columns`, `monti_set_table_columns` | Columns on the app's Profiles / Proxies / Cookies tables. |

## Errors worth knowing

- **401**: the key is wrong or revoked. Reconnect from the app's Integrations tab.
- **403**: the key is folder-scoped and can't see that profile, or it tried to create,
  change or delete an automation (automations span all folders). Don't retry; tell the user.
- **Connection refused on 127.0.0.1:39219**: the Scout Web desktop app isn't running, or
  isn't signed in.
- A run that stays `running` for long: the profile window may be waiting on a page. Read
  the page or take a screenshot of the session before you retry.
