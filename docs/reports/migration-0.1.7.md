# DSH 0.1.7 migration validation

Current functional audit: [0.101.6 coverage, fixes and remaining limits](migration-0.1.7-audit.md). Earlier results below describe their original scope, not full acceptance of every feature.

Validation date: 2026-09-22. Plugin: 0.101.0. Host: 0.1.7-alpha.1,
source commit `c36a83ff6b`. Production host/profile were not upgraded.
The migration uses a separate plugin worktree and an isolated DSH_HOME.

## Changes

- Replace removed settings registration with volatile Config values, a local
  get/watch/update adapter and official SettingsForms mutations. Preserve the
  plugin's local/remote configuration route policy and whole-value validation.
- Mark stored memory credentials as secrets in native configuration descriptors.
  Use the dedicated `ypuddin-memory` message source for recalled context.
- Run configuration follow-up writes outside the triggering HMR async context;
  updating one setting must not produce “HMR transactions cannot be nested”.
- Track the selected view through `uiSession.adapter.current`; read pending
  interactions from `sessionStatus`. Refresh subscriptions on generation changes.
- Register the toolbox in `settings.plugins.tab`. Register `yp-lite` explicitly
  because the host no longer scans `.agent-presets`. Preserve user-owned files.
- Apply child model defaults to declarative presets through ConfigEditor, with
  restoration records and failure rollback. New sessions use the new preset;
  existing sessions retain their previous preset revision.
- Decode flattened v4 tool results and legacy nested results. Acquire and release
  a preset scope when presenting cold-session deliverables.
- Skin the new turn-process disclosure without replacing its duration or
  collapse controls. Theme only an *open* native right sidebar: its transparent
  closed container must not acquire an opaque wood-frame fill.

- Move archived-session deletion to the workspace tree, using exact row ids
  and archive-set membership. Keep two-click confirmation and removal guards.

## Verified

| Check | Result |
| --- | --- |
| `pnpm typecheck` | Passed against 0.1.7 packages |
| `pnpm test:migration` | Eight focused tests passed |
| `pnpm bundle` | Host declarations/bundle and browser bundle built |
| Real deck stream | `Ternary-Bonsai-2-27B` emits array-shaped tool_calls with ids/names |
| Real deck in DSH | Read hello.txt, consume tool result, reply; then write deck-result.txt and finish |
| Probe at startup | off/low/medium/xhigh automatically persisted |
| Probe after adding a provider live | A new bare model gained the same effort mapping without slider refresh |
| Live timeout update | Both adapter idle and request timeout reached 900000ms on existing and new routes |
| Toolbox settings | New plugin tab and feature toggles persist; workbench and pet appear |
| Controlled provider | read, write, background bash and a continuable subagent all completed |
| Escalation repair | Full-access schema omits escalation fields; deliberately invalid escalation arguments still allow normal write/bash execution under the standing policy |
| Activity data | Agent/process completion, deliverable and source are present for the controlled run |
| Cold session after restart | All four activity categories and real-deck deliverables remain readable |
| Child defaults | Apply, persist and restore previous preset configuration passed |
| Lite preset | Appears in native preset roster without activation errors |
| Browser | Activity collapse/expand, artifact/source opening, terminal navigation, dark palette and zero-overlap coexistence with workbench checked |
| Archived deletion | A newly created test session was archived, shown by the native filter, deleted through both confirmation clicks, and removed from the session catalog/archive set |
| Git stats | Session-scoped test repository reports 3 changed files, +3/-0 |

The controlled provider is a bounded fixture with unique call ids, separate
from the real deck tests. These checks are not a 468-subagent stress test and do
not establish that every upstream failure is fixed.

## Limits and rollout

- Native historical change-summary loading produced one HTTP 404 at
  `/api/changes.summary` in the test host. The toolbox's own activity and
  deliverable/file routes work. This native display path needs a separate
  upstream investigation before claiming the entire host has zero UI errors.
- This pass did not log into Microsoft, assert Rewards credit, exercise a live
  mem0 server, or repeat image-model/third-party-account acceptance. Those
  integrations retain their implementations; typechecks and settings migration
  alone do not prove external service behavior.
- 0.101.0 requires the 0.1.7 host. Keep 0.100.0 with an old 0.1.6 host. Back up
  the entire DSH_HOME before the real upgrade; use the prepared isolated build
  for review. Do not rebuild the production-linked plugin checkout against new
  host packages while the old host is still serving it.

## 2026-09-23 icon regression follow-up (0.101.5)

The initial migration checks did not cover all native menus. DSH 0.1.7's Agent
preset menu has no icon nodes, and primitive SVG paths have changed. The Plugins
sidebar entry was also left unskinned. The earlier permission workaround hid
icons through shared Menu classes and could affect unrelated menus.

The theme now identifies preset and permission controls by their actual DOM
structure and displayed labels. It uses its own icon attributes instead of SVG
path prefixes or menu position. Workspace menu icons and mode descriptions
were checked as adjacent regressions. Theme disposal removes these attributes.

Historical browser check used isolated port 3196. Current marker-guarded scripts use the 3197 setup in [tests/README.md](../../tests/README.md). The original check used Playwright CLI, an authenticated session,
Chinese locale, an empty Standard-mode session and Stardew enabled:

```sh
playwright-cli run-code --filename=tests/browser/stardew-icons.browser.js
```

Verified on the native 0.1.7 application, with no injected menu/rail fixture:

- Light and dark: five preset icons load and align with their titles (measured
  center difference: 0px); selected check mark remains visible.
- Light and dark: the Plugins icon appears in expanded and collapsed sidebar.
- Select PTC, Lite, Minimal, Creator and Standard; the native selection succeeds
  and the trigger icon follows the selected mode.
- Permission and workspace menus have their own icons, without extra preset
  icons. The View options menu receives no icon overrides.
- Disabling the theme restores native icons; re-enabling restores the skin.
- 13 browser check groups pass without page errors. Screenshots and the CLI
  result are under the ignored `output/playwright/` directory. Typecheck,
  the eight migration tests and bundle also pass.

This is an icon/menu regression report. Earlier HTTP-200 and empty-panel checks
do not establish full acceptance of Git writes, model calls, external accounts,
or every toolbox feature. Those are separate from the checks listed above.
