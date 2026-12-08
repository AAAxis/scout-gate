# Automation patterns

## A minimal, robust automation

```json
{
  "name": "Wikipedia lookup",
  "description": "Search Wikipedia for a term and keep the first paragraph.",
  "closeOnFinish": false,
  "parameters": [
    {"name": "term", "kind": "text", "label": "Search term", "required": true}
  ],
  "steps": [
    {"id": "open", "type": "goto", "url": "https://en.wikipedia.org/wiki/Special:Search?search={{vars.term}}&go=Go", "waitUntil": "domcontentloaded"},
    {"id": "ready", "type": "waitFor", "for": "selector", "selector": "#firstHeading"},
    {"id": "results", "type": "if",
     "condition": {"op": "selectorExists", "left": ".mw-search-result-heading a"},
     "then": [
       {"id": "pick", "type": "click", "selector": ".mw-search-result-heading a"},
       {"id": "article", "type": "waitFor", "for": "selector", "selector": "#mw-content-text p:not(.mw-empty-elt)"}
     ]},
    {"id": "title", "type": "extract", "selector": "#firstHeading", "into": "title"},
    {"id": "intro", "type": "extract", "selector": "#mw-content-text p:not(.mw-empty-elt)", "into": "intro"}
  ]
}
```

Run it: `scout_run_automation {automationId, profileId, vars: {"term": "Anti-detect browser"}}`,
then poll `scout_automation_runs`. (Tested live: with no exact article, Wikipedia shows search
results; the `if` step opens the first one.)

## Rules of thumb

- **`closeOnFinish` defaults to true for API runs**: the browser closes when the run
  ends, even if the session was already open before. Set `closeOnFinish: false` when the
  profile may be in use, or when you want to inspect the page afterwards.
- **Avoid `>` child selectors on content you don't control.** Sites rewrap markup (a
  Wikipedia article's paragraphs sit inside `<section>` on some pages), and a `waitFor`
  on a selector that never matches only fails at its timeout (15 s, or 30 s for
  navigation steps). Test selectors with `scout_eval` first.
- **Plan for the "no exact match" page.** Search flows often land on a results list
  instead of the item; branch on it with `if` + `selectorExists`.

- **Go straight to URLs** when the site supports query parameters. A `goto` with
  `{{vars.x}}` beats typing into a search box and clicking.
- **Wait for the thing, not for time.** After `goto` or a click that navigates, add
  `waitFor` (`selector`, `url` or `text`) before the next interaction. Use `wait` only for
  a short settle before the first click on a freshly loaded page.
- **Selectors only need the element to be the first match.** Prefer stable attributes
  (`[name=q]`, `[aria-label="Search"]`, `[data-testid=…]`) over generated class names. Use
  `nth` on `click` rather than long `:nth-child` chains.
- **Don't rely on visible text that varies by OS or locale.** Titles with access-key
  hints, for example, differ between Windows and macOS.
- **Typing:** `type` pastes the whole string by default. Set `delayMs` (e.g. 40–120) on
  sites that watch key events. Use `pressEnter: true` instead of a separate submit click
  when the form allows it.
- **Sign-in steps** use `{{profile.email}}`, `{{profile.password}}`, `{{profile.login_url}}`.
  The agent never supplies the values; they come from the profile's stored sign-in.
- **`evaluate` gets values as `vars`, not templates.** Inside `script`, read `vars.term`;
  `{{…}}` is never substituted into code.
- **Optional steps:** set `onError: "continue"` on steps that may legitimately miss (a
  cookie banner). Use `onError: "retry"` with `retries` (≤5) for flaky ones.
- **Branching:** `{"type": "if", "condition": {"op": "selectorExists", "left": "#cookie-accept"}, "then": [...]}`.
- **Lists:** a `list` parameter, then `{"type": "loop", "mode": "forEach", "items": "{{vars.urls}}", "body": [{"id": "visit", "type": "goto", "url": "{{loop.item}}"}]}`.
  Keep `maxIterations` sensible and nesting at most 3 levels.
- **Notify / AI steps** need a connector id from `scout_list_connectors`, or leave the
  field blank for the workspace default. If there is no connector, ask the user before
  creating one: its `config` holds credentials.
- **`saveCookies` with a domain filter replaces** the stored cookie set with that subset.
  Don't add one unless the user asked.
- **`httpRequest` and `notify` run from the desktop app**, not the page: no profile proxy
  or cookies.

## Debugging a failed run

1. `scout_automation_runs` shows the failed step `id` and the error.
2. If the profile is still open, `scout_read_page` / `scout_screenshot` it to see what the
   page looked like.
3. Try the failing selector live: `scout_eval` with
   `document.querySelectorAll("<selector>").length`.
4. Fix that one step (`scout_update_automation` with the whole `steps` array), then re-run.

## Running on several profiles

One `scout_run_automation` call is one profile. Loop over profiles yourself, passing each
profile's `vars`, and collect one run id per profile. Ask before fanning out to many
profiles at once.
