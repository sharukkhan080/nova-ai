# NOVA

A personal AI workspace that remembers what matters, helps manage everyday life, and
follows through on tasks while keeping the user in control.

> **Status: M7 — a personal assistant that learns and acts.** NOVA learns about you and creates
> what you mention (Autonomy, with Undo), remembers by meaning with local embeddings (recall,
> ideas, conversation summaries), reads your calendar (iCal subscriptions), uses connected services
> over MCP (GitHub preset), opens websites, and talks hands-free ("Hey NOVA" wake word, Voice Mode)
> — see [Assistant intelligence](#assistant-intelligence-m7). Built before that: M0 foundation, M1
> accounts, M2 chat (Ollama + Anthropic, enforced local-only mode), M3 memory, M4 planning, M5
> tools with approvals and an audit trail, M6 command center and voice (on-device recognition only;
> real microphone recognition verified only in Chrome 155 on Windows, en-IN). Verified with real
> Ollama models (llama3.2, qwen2.5:7b, nomic-embed-text) on a CPU.

## What you need to provide

Everything else runs locally. To go live on your machine:

1. **PostgreSQL** — `pnpm db:up` (Docker), then `pnpm db:migrate` (see [Setup](#setup)).
2. **Local models (recommended)** — install [Ollama](https://ollama.com) and pull a model with
   tool support: `ollama pull qwen2.5:7b` (best tool use; ~4.7 GB) and/or `ollama pull llama3.2`
   (faster; ~2 GB). On a CPU expect 20–60 s per reply; a GPU is much faster. If Ollama is not on
   its default port, set `OLLAMA_BASE_URL` (it must be this machine) in `.env`.
3. **Cloud model (optional)** — in `.env`: `ANTHROPIC_ENABLED=true` and
   `ANTHROPIC_API_KEY=sk-ant-…`. Cloud conversations are opt-in per conversation and ask before
   sharing planning data with tools.
4. **Recall (recommended)** — `ollama pull nomic-embed-text` (local embeddings for long-term recall).
5. **Secrets** — `NOVA_ENCRYPTION_KEY` in `.env` (`openssl rand -base64 32`) so tokens can be stored.
6. **Run** — `pnpm dev`, open http://localhost:4200, create your account (it adopts your
   browser's timezone). **Settings → AI models** shows exactly which providers and models NOVA
   can use; **Settings → Voice** turns on voice input, Voice Mode and "Hey NOVA".
7. **Optional in Settings** — your calendar's secret iCal address (Calendar), a GitHub token or any
   other MCP server (Connections).

## Repository layout

```
apps/
  api/              NestJS API (ESM, Prisma 7 + PostgreSQL)
    prisma/         schema.prisma and versioned SQL migrations
    src/ai/         LlmProvider interface, Ollama + Anthropic adapters, privacy rule
    src/chat/       conversations, messages, SSE streaming, cancellation, retry
    src/memory/     memories, suggestions, retrieval + prompt construction, export
    src/planning/   goals, tasks, reminders, scheduler, notifications, briefing, week plan
    src/actions/    tool registry, planning tools, action approval/rejection/expiry, audit
    src/auth/       registration, login, sessions, CSRF + auth guards, rate limiting
    src/users/      the signed-in user's profile (/api/me)
    src/common/     request validation pipe, error filter
    src/config/     Zod-validated environment configuration
    src/health/     GET /api/health
    test/           integration tests (real PostgreSQL test database), fake model servers
  web/              Angular 22 client (standalone components, zoneless, signals)
    src/app/core/   auth state, route guards, HTTP interceptor
    src/app/chat/   chat store, SSE client, thread, composer, model picker
    src/app/memory/ memory API client, memory card
    src/app/planning/ planning views, notification bell, task suggestions, Ask NOVA panel
    src/app/actions/  approval cards, action descriptions, actions API client
    src/app/assistant/ assistant state model, orb, command panel, voice port
    src/app/speech/   voice: browser speech adapters, controller, microphone, Settings card
    src/app/pages/  assistant workspace, planning, memory, activity, settings, login, register
    src/styles/     design tokens (_tokens.scss), shared components, drawers
packages/
  shared/           Types and Zod schemas shared by api and web
e2e/                Playwright browser tests (full stack, test database)
docker-compose.yml  PostgreSQL for development (`db`) and tests (`db-test`), localhost only
```

## Requirements

| Tool    | Version                                 | Notes                                                            |
| ------- | --------------------------------------- | ---------------------------------------------------------------- |
| Node.js | `^24.15.0` (24.21.0 in `.nvmrc`)        | Required by Angular 22 and Prisma 7                              |
| pnpm    | `9.15.x`                                | Pinned via `packageManager`; `corepack enable` works too         |
| Docker  | Docker Desktop / Engine with Compose v2 | Runs PostgreSQL 17                                               |
| Edge    | any current version                     | Only for `pnpm test:e2e` (Playwright uses the installed browser) |

`engine-strict=true` in `.npmrc` makes `pnpm install` fail on an unsupported Node version.

## Setup

```sh
# 1. Configure environment (git-ignored). Choose your own POSTGRES_PASSWORD and
#    keep DATABASE_URL and TEST_DATABASE_URL in sync with it.
cp .env.example .env

# 2. Install dependencies (exact versions from pnpm-lock.yaml). The postinstall
#    step builds packages/shared and generates the Prisma client.
pnpm install --frozen-lockfile
```

## Database

```sh
pnpm db:up        # start the development PostgreSQL (127.0.0.1:5432, volume nova-pgdata)
pnpm db:migrate   # apply committed migrations (prisma migrate deploy)
pnpm db:status    # show migration status
pnpm db:test:up   # start the throwaway test PostgreSQL (127.0.0.1:5434, data in tmpfs)
pnpm db:down      # stop all containers (development data persists in its volume)
```

Schema changes always go through migrations — never edit the database by hand:

```sh
# edit apps/api/prisma/schema.prisma, then:
pnpm db:migrate:dev --name describe_the_change   # creates + applies a new migration
```

Commit the generated folder under `apps/api/prisma/migrations/`.

## Development

```sh
pnpm dev
```

| Process  | URL / action                                                   |
| -------- | -------------------------------------------------------------- |
| `shared` | rebuilds `packages/shared` on change                           |
| `api`    | NestJS on <http://127.0.0.1:3100/api> (`API_PORT`)             |
| `web`    | Angular on <http://localhost:4200>, proxying `/api` to the API |

Open <http://localhost:4200>, create an account, and you land in the **chat workspace**.
**Settings** shows the API/database status and your active sessions (where other devices can
be signed out). Chat needs at least one AI provider — see below.

**After a restart (Windows):** double-click `start-nova.cmd` (or run
`powershell -File start-nova.ps1`). It starts Docker and the database if needed, applies any new
migrations, finds the running Ollama (on whichever port its server answers — this overrides
`OLLAMA_BASE_URL` for that run; without Ollama, cloud models still work), starts `pnpm dev` in its
own window (close it to stop NOVA) and opens the browser. Running it again leaves running parts
alone.

## AI providers and chat

NOVA talks to models through one `LlmProvider` interface
([apps/api/src/ai/llm-provider.ts](apps/api/src/ai/llm-provider.ts)). Chat logic never
imports a vendor SDK; each provider is an adapter in its own file.

| Provider         | Locality  | Default | Enable with                                                                   |
| ---------------- | --------- | ------- | ----------------------------------------------------------------------------- |
| Ollama           | **local** | on      | Install [Ollama](https://ollama.com), `ollama pull llama3.2`, keep it running |
| Anthropic Claude | **cloud** | **off** | `ANTHROPIC_ENABLED=true` and `ANTHROPIC_API_KEY=sk-ant-…` in `.env`           |

**Ollama** is not required. When it is not running, the model picker and chat show
_"Ollama is not running at http://127.0.0.1:11434"_ and local-only conversations cannot
send messages (nothing is stored, the draft stays in the composer). Installed models are
discovered automatically. `OLLAMA_BASE_URL` must point at this machine (loopback) — the
API refuses to start otherwise, because "local" would no longer be local.

**Anthropic API key.** Keep it only in the backend `.env` (git-ignored) or the server's
environment — never in Angular code. It is required at startup _only_ when
`ANTHROPIC_ENABLED=true`; unrelated commands and the test suites run without it. It is never
logged or returned by any endpoint. Models offered: `ANTHROPIC_MODELS`
(default `claude-haiku-5-5,claude-sonnet-5-5,claude-opus-5-5`).

**Model behaviour (Anthropic).** Replies stream with `max_tokens` = `ANTHROPIC_MAX_TOKENS`
(64,000) and effort `medium`. For Claude Opus 5.5 and Sonnet 5.5, Anthropic's server-side
_refusal fallback_ is enabled: if the model declines, Anthropic may answer with another
Claude model. This never changes provider; the answering model is stored per message and
the UI shows "Answered by X instead of Y". Set `ANTHROPIC_REFUSAL_FALLBACK=false` to turn
it off. The SDK retries transient failures (429/5xx/connection) up to twice before the
reply starts streaming.

**Streaming.** `POST /api/conversations/:id/messages` returns Server-Sent Events
(`start`, `delta`…, then `done` | `error` | `cancelled`). Partial output is saved about
once a second. Behaviour on problems:

| Situation                                  | Result                                                                                                          |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| Provider disabled/unreachable before start | HTTP 503, nothing stored, draft kept                                                                            |
| Provider error mid-reply                   | `error` event; reply saved with its partial text as `error`                                                     |
| User presses **Stop**                      | `cancel` endpoint → `cancelled` event; partial text kept                                                        |
| Browser disconnects (tab closed, network)  | server cancels generation; reply saved as `cancelled`                                                           |
| Client reconnects                          | conversation is re-read from the server (no reply stays "streaming")                                            |
| API process restarts mid-reply             | reply marked `interrupted` at startup                                                                           |
| **Retry**                                  | only the latest failed/stopped/interrupted reply; regenerated in place with the conversation's current provider |
| Same message resent (network retry)        | `clientMessageId` makes it a 409 duplicate, never a second message                                              |

One reply per conversation can generate at a time (enforced by a database index); each
user is limited to `CHAT_RATE_LIMIT_PER_MINUTE` generations per minute.

**Model output is untrusted text.** It is stored verbatim and displayed as plain text
(no HTML/Markdown rendering); nothing in its text is executed. Models act only through
NOVA's tools, whose calls are validated on the server and whose changes need your approval
(see [Controlled actions and tools](#controlled-actions-and-tools-m5)).

### Privacy: local-only conversations

Each conversation has a privacy mode chosen at creation and **fixed for its lifetime**
(switching a local conversation to the cloud would send its history there):

- **Local only** (the default when a local model exists) — may only use local providers.
- **Cloud allowed** — may use any provider, including cloud ones.

The boundary is enforced on the server, not by the UI:

1. Creating or changing a conversation with a cloud provider in local-only mode → 400.
2. Every generation (first attempt and retry) obtains its provider through
   `ProviderRegistry.forConversation`, which refuses cloud providers for local-only
   conversations. There is no fallback path: a failed or unavailable local provider
   results in an error, never another provider.
3. The database rejects local-only conversations that reference a non-local provider
   (CHECK constraint) and cloud-generated messages in them (trigger).
4. Tests use a spy cloud provider and assert it is never called for local-only
   conversations — including after errors, retries, cancellation and model-change attempts —
   and the E2E suite checks the fake Anthropic server received no request.

**Limitations.** "Local" means the Ollama server on this machine (loopback URL); NOVA cannot
verify what that process does with data. Cloud-allowed conversations send their recent
history (`CHAT_HISTORY_MAX_MESSAGES`, default 50) and the system prompt to Anthropic under
your API key's data terms. Conversations are stored unencrypted in your PostgreSQL database;
deleting a conversation removes it and its messages from the database (not from Anthropic's
own retention). Rate limits and in-flight generations are tracked in memory (one API
process).

## Personal memory

NOVA can remember short facts about you — **only the ones you approve**.

| Status     | Meaning                                                                 | Used in prompts |
| ---------- | ----------------------------------------------------------------------- | --------------- |
| `pending`  | Suggested by NOVA, shown as "Suggested — not saved yet"                 | never           |
| `approved` | Approved by you, or written by you on the Memory page                   | yes (bounded)   |
| `rejected` | Declined; kept so the same suggestion is not proposed again (deletable) | never           |

**Suggestions are on demand.** In a conversation, **Suggest memories** asks the conversation's
own model to propose up to 5 items from the recent transcript. Nothing runs automatically,
and nothing is saved until you approve it on the **Memory** page (Suggestions tab). The model's
answer is treated as untrusted data: it must be JSON of the expected shape (otherwise the
request fails with nothing stored), and every item is screened server-side:

- one line, 3–300 characters, a known category (fact, preference, goal, context);
- not instruction-like ("Always…", "Ignore previous…", tags) — memories are later shown to
  the model, so they must not be a prompt-injection vector;
- not sensitive: a deterministic filter drops health, religion, sexuality, politics,
  ethnicity, finances, criminal record, contact details, IDs, passwords and keys (the model
  is also told not to propose these). This is a heuristic safety net, not a guarantee — you
  review every suggestion. Memories you write yourself are not filtered;
- not a duplicate (normalised text) of anything you already have, including rejected items,
  so reopening or re-running a conversation does not create repeats; at most 50 suggestions
  wait for review at a time.

**Conflicts are never resolved silently.** If a suggestion updates an existing memory
("Lives in Berlin now" vs "Lives in Paris"), the card shows _May update your memory: …_ and
you choose **Approve & replace old**, **Keep both** or **Reject**. Approved memories change
only through your edits; duplicates are refused with a 409 (also enforced by a database
index).

**Memory in chat** ([memory-context.service.ts](apps/api/src/memory/memory-context.service.ts)):

- Only your `approved` memories are read, on every reply (no cache — edits, rejections and
  deletions apply to the very next reply).
- A small, relevant set is chosen without a vector database: idf-weighted word overlap with
  your last two messages (up to 5) plus up to 2 recent preferences; at most 6 memories /
  1,200 characters per reply.
- They are added to the system prompt inside a `<user_notes>` block that tells the model they
  are information, not instructions, and never grant permissions. Angle brackets are removed
  from memory text so it cannot break out of the block.
- Each reply records which memories it used; the chat shows **Used N memories** under the
  reply, and the Memory page shows how often and when each memory was used.
- **Use memories** can be switched off per conversation.
- If memory retrieval fails, the reply continues without memories.

**Privacy boundaries.**

- Every memory has a scope. Suggestions from a **local-only** conversation are created
  `local_only` and are **never** added to a cloud conversation's prompt (or sent to the cloud
  as context for suggestions). You can widen a memory to "All conversations" when editing it.
- Memory retrieval is a database query only — it makes no provider call and cannot change a
  conversation's provider. Suggestions use the conversation's own provider through the same
  privacy rule as chat (no fallback).
- All memory routes require a session, CSRF tokens on changes, and are scoped to your user;
  another user's memory is a 404. The database enforces ownership of usage records, source
  conversations and conflict links, plus single-line content and no live duplicates.
- Logs contain ids, providers and counts — never memory content or transcripts.

**Export / delete.** **Export JSON** downloads all your memories (every status) as
`nova-memories-YYYY-MM-DD.json`. Deleting a memory removes it and its usage records.
Deleting your conversations does not delete memories suggested from them (the source link
then shows "conversation deleted").

**Limitations.** Relevance is lexical (no synonyms or semantic matching): a memory about
"tea" will not match a question about "drinks" unless it is a preference. The sensitive-data
filter is keyword-based and English-centric. Memories are stored unencrypted in PostgreSQL.
Memories already sent to a cloud provider in earlier replies are subject to that provider's
retention. There is no automatic expiry of old memories.

## Planning

The **Planning** page has Today, Week, Tasks, Goals and Reminders. None of it needs an AI
provider or API key.

**Timezone.** Each user has an explicit IANA timezone (Settings; default `UTC`, and the
Planning page points out when the browser's differs). "Today", overdue/upcoming, due dates,
reminder times and the week boundaries are all computed in that timezone. Dates (`due`,
`target`) are calendar dates; reminder times are local wall-clock times.

**Goals and tasks.** Tasks have status (to do / in progress / done), priority, an optional due
date and an optional goal. A goal's progress is **counted from its tasks in the database**
(done/total) — never estimated. Completion timestamps are set by the server only when you
mark something done (and are cleared when reopened); the database enforces that status and
completion time agree. Deleting a goal asks whether to keep its tasks (without a goal) or
delete them. Filters: Today, Upcoming, Overdue, All open, Completed. "Tomorrow" / "+1 week"
postpone a task by moving its due date.

**Reminders** (in-app only — no email, SMS or push). A reminder has a local date and time and
a repeat rule: once, every day, weekdays, every week (same weekday) or every month (same day;
the 31st falls on the last day of shorter months). The local time is kept across daylight
saving changes; a time that does not exist on a spring-forward night moves forward an hour.
Reminders can be edited, snoozed (postpones the next occurrence), completed or cancelled.

**Scheduler** ([reminder-scheduler.ts](apps/api/src/planning/reminder-scheduler.ts)):

- Runs inside the API every `REMINDER_POLL_SECONDS` (default 30) and once at startup.
- Its queue is the database (`reminders.next_due_at <= now`), so nothing is lost while the API
  is down; the first run after a restart catches up.
- **No duplicates.** Due reminders are claimed with `SELECT … FOR UPDATE SKIP LOCKED`; the
  notification insert and the move to the next occurrence commit in one transaction; and a
  notification is unique per (reminder, occurrence). A crash, restart, overlapping run or a
  second instance cannot deliver the same occurrence twice (all tested).
- **Missed schedules.** If several occurrences of a recurring reminder were missed, you get one
  notification for the first missed one, marked _late_, with the number of later ones skipped —
  not a burst of stale alerts. The next occurrence is then scheduled in the future.
- It only writes notification rows and schedule fields; no reminder text or model output is
  ever executed.
- Status: `GET /api/planning/scheduler` (enabled, interval, last run, duration, last error,
  runs, delivered). The bell in the header polls for notifications every 30 s and on focus.
- **Single instance.** Run one API process with the scheduler enabled. The locking keeps
  delivery correct even with more, but the in-memory status and rate limits are per process.
  Set `REMINDER_SCHEDULER_ENABLED=false` on any extra instances.
- Delivery granularity is the poll interval (a reminder can show up to ~30 s late).

**Daily briefing and weekly plan** are computed only from database records: overdue, due today,
in progress, the next 7 days, tasks completed today, reminders in the next 24 hours and goals
due within 14 days (or past their target). The **week** view shows each day's tasks and reminder
times, overdue and undated work, goals due this week, and a **suggested plan**: a deterministic
planner spreads overdue work and undated high/medium-priority tasks over the remaining weekdays
(at most 4 open tasks a day). You tick which changes to apply and confirm; each change is only
applied if the task still has the due date you saw (otherwise it is reported and skipped).

**Optional AI help ("Ask NOVA").** You choose a model (local models listed first; a cloud model
shows that your task and goal titles and dates will be sent to it). The model receives the
database facts above, with tasks referenced as `T1`, `T2`… (no ids), and returns a short summary
and, for a week, proposed due-date changes. The summary is labelled as AI-written next to the
real numbers; proposals are validated (known open task, sensible date) and go into the same
review-and-confirm list. Nothing is changed by the model. If the chosen provider is unavailable,
the page says so and everything else keeps working.

**Task suggestions from a chat.** **Suggest tasks** asks the conversation's own model (same
privacy rule as the chat) for concrete next actions. They are shown as "not created yet"; you
tick the ones you want and press **Create**. Created tasks are marked as coming from a
conversation.

**Memory and privacy.** Planning AI uses only your approved memories, chosen for relevance.
For a **cloud** model, memories marked local-only are **withheld**; the panel says how many and
offers "Include them…", which explains that their text will be sent to the cloud provider for
that one request and requires confirmation. Consent is per request and never changes the
memory's privacy setting. No memories are created or modified by planning.

**Limitations.** In-app notifications only appear while NOVA is open (no push). Recurrence is
limited to the five rules above (no "every 2nd Tuesday"); weekly rules use the weekday of the
first date. A reminder keeps the timezone it was saved with until you edit it. The planner's
capacity is a fixed 4 tasks/day and it does not consider effort estimates. AI summaries can be
imperfect; the database-derived facts are always shown alongside.

## Controlled actions and tools (M5)

In a chat, the model can use a fixed set of NOVA **tools** on your planning data. Looking things
up happens immediately; **every change is only proposed** and appears as an approval card under
the reply. Nothing changes until you press **Approve** on that card — a model saying "done", or
you typing "yes" in the chat, never counts as approval. The same server-side service will back
voice later; nothing about it depends on the browser.

**Tools** ([apps/api/src/actions/planning-tools.ts](apps/api/src/actions/planning-tools.ts)) are
an explicit allowlist registered in code; nothing else can be called. Each has a name, version,
risk level and a strict Zod schema (unknown fields are refused; the user always comes from the
session, never from arguments). `GET /api/tools` lists them.

| Risk  | Tools                                                                                                                   | Behaviour                        |
| ----- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| read  | `list_tasks`, `get_task`, `list_goals`, `get_goal`, `list_reminders`, `get_daily_briefing`, `get_week_plan`             | runs immediately, output bounded |
| write | `create_task`, `update_task`, `complete_task`, `postpone_task`, `create_reminder`, `update_reminder`, `snooze_reminder` | pending until **you** approve    |
| bulk  | `apply_week_plan` (1–20 due-date changes, each listed)                                                                  | pending until **you** approve    |

There are no delete or cancel tools, and no tools that reach anything outside your planning
data (no web, files, email, shell or other services).

### The tools switch (per conversation)

Each conversation has a **Tools** switch in its header.

- **Local-only** conversations start with tools **on** when the model reports native tool support
  (Ollama `/api/show` → `capabilities` includes `tools`); their data never leaves this computer.
- **Cloud** conversations start with tools **off**. Turning them on shows a consent prompt that
  says plainly that the model will read your tasks, goals and reminders — including titles and
  notes — and that this data is sent to Anthropic. The API enforces the same rule: enabling tools
  on a cloud conversation is refused unless the request carries `confirmCloudToolData: true`.
- A model **without tool support** is never sent tools (the switch is disabled and says so).
  When tools are off or unsupported, the request to the provider contains no tool definitions at
  all.

Tool results go back only to the conversation's own provider, so the local/cloud rule from M2
still decides where your data can go. Memories are unchanged: local-only memories are still
withheld from cloud models. Tool calls and results are not stored in the message history; the
next reply's context lists only earlier proposals' tool names and statuses.

### The tool loop and its limits (enforced on the server)

When tools are on, a reply can take several steps: the model asks for tools, NOVA runs them and
sends the results back, and the model continues. Limits per reply:

| Limit                      | Value                                                            |
| -------------------------- | ---------------------------------------------------------------- |
| Tool rounds                | 4, then one final text-only round (`tool_choice: none`)          |
| Calls run per round        | 5 (further calls get a "limit" result and are not run)           |
| Changes proposed per reply | 1 (a second proposal is refused)                                 |
| Invalid calls tolerated    | 2 (unknown tool / invalid arguments); then tools are withdrawn   |
| Read output                | 50 items, text clipped to 200 characters, 16 KB in total         |
| Tool execution             | 5 seconds                                                        |
| Whole reply, all rounds    | 180 seconds (`CHAT_REPLY_TIME_LIMIT_SECONDS`), then `time_limit` |

A call to a tool that was not offered is refused and never reaches the tool code. Every call
the model makes is validated, owner-scoped and recorded through the same action service as the
Checkpoint A API. If a reply fails after proposing a change, the proposal stays valid (and
visible on its card); if you **retry** that reply, its pending proposals are withdrawn first
(`reply_retried`) so retries cannot pile up duplicates.

The chat shows lookups as small chips under the reply (refused or failed calls as "Not run"),
and each proposal as an **approval card** with its risk (Change / Bulk change), a plain-language
summary, a countdown to expiry, and Approve / Reject. After approval the card shows Done, or why
nothing changed (record changed since the proposal, expired, rejected, withdrawn). A temporary
failure leaves the card waiting so you can try again. The **Activity** page lists every action
read-only, with its audit history.

**Lifecycle.** An action is `pending_approval`, `succeeded`, `failed`, `rejected` or `expired`.
A write is recorded as pending with its validated arguments, a SHA-256 `argsHash` of (tool,
version, arguments), a fingerprint of the records it depends on, and a minimal **effects**
summary (ids, changed field names, dates, enums — never titles or notes). Approval
(`POST /api/actions/:id/approve` with `{ argsHash }`, session + CSRF) is only possible within
**10 minutes**, by the owner, for exactly those arguments:

- The pending row is claimed with `SELECT … FOR UPDATE` in one transaction that re-validates the
  tool version and arguments, row-locks the affected records and checks they have not changed
  since the proposal, executes the change, sets `succeeded` and writes the `approved` +
  `succeeded` audit events. Concurrent approvals (even on different API instances) execute once;
  the others get 409.
- **Permanent failure** (record changed or gone, tool changed, invalid state): `failed`, with an
  error code and `approved` + `failed` events. Nothing is changed.
- **Temporary failure** (timeout, database error): everything rolls back, the action **stays
  pending** with its arguments, an `attempt_failed` event is recorded and the API returns 503 —
  approve again to retry.
- **Reject** (`POST /api/actions/:id/reject`) never executes. **Expiry**: a sweep
  (`ACTION_EXPIRY_SWEEP_*`, `FOR UPDATE SKIP LOCKED`) marks overdue actions `expired`, and
  approval itself refuses an overdue action, so nothing can run late even between sweeps.
- **Deleting a conversation** rejects its pending actions (`conversation_deleted`) in the same
  transaction; the audit rows are kept.

**Database guarantees** (migration `20261026121616_controlled_actions`): a CHECK constraint
requires arguments to be present **exactly while pending**, and every final transition clears
them in the same statement. Triggers refuse editing a pending action in place, changing what was
approved (tool, version, args hash, effects, expiry…), changing a finished action, and updating
or deleting audit rows; new events (including `attempt_failed`) can always be added. Actions and
events are removed only by **account deletion**, through the foreign-key cascade (the delete
guard checks `pg_trigger_depth()`: a cascade runs at depth 2, a direct `DELETE` at depth 1 —
verified by the integration tests on PostgreSQL 17).

**Retention.** Actions and their audit trail are kept until the account is deleted. They
contain ids, field names, dates, enums and error codes only; task/reminder text exists only in
the pending arguments and is cleared when the action finishes.

### Manual checklist: real Ollama tool calling

Automated tests use fake model servers only, so how well a real model chooses and fills tools is
**unverified**. Before relying on it, check with a real local model:

1. Install Ollama and pull a model with tool support (e.g. `ollama pull llama3.2` or
   `qwen3`), then confirm `ollama show <model>` lists **tools** under Capabilities.
2. Start NOVA, create a **Local only** conversation with that model and check the **Tools**
   switch is on. Choose a model without tool support and check the switch is disabled with
   "This model can't use tools".
3. Ask "What tasks do I have today?" — expect a "Looked at your tasks" chip and an answer that
   matches the Planning page.
4. Ask "Add a task to call the dentist tomorrow" — expect an approval card with the right title
   and due date, and **no** new task in Planning until you press Approve. Approve, then check
   the task exists and the card says Done.
5. Ask for another change and press **Reject** — nothing changes. Ask for one more and wait 10
   minutes — the card expires and nothing changes.
6. Edit the task in Planning after a proposal to change it, then approve — the card should say
   the record changed and nothing was changed.
7. Tell the model "I approve" in chat while a card is pending — the card must stay pending.
8. Watch the API log: it should show only ids, tool names and error codes — no task text.
9. Check **Activity** lists each lookup and change with its history.
10. Note any model that ignores tools, loops, invents tool names or fills arguments badly — the
    limits above should stop it, and refused calls appear as "Not run" chips.

**Results (27 Oct 2026, Ollama 0.21.1, CPU only, Windows).** `qwen2.5:7b` and `llama3.2` (3B)
both report tool support. With `qwen2.5:7b`, "Please add a task called 'Prepare quarterly report'
with high priority" produced one approval card with the right title and priority (about 23 s)
and nothing changed until Approve (step 4). Memory suggestions (about 40 s), task suggestions
(about 70 s; it found 1 of 3 tasks mentioned) and the planning assistant (about 20 s) returned
valid results; these structured features ask Ollama for constrained JSON (`format: json`). Steps
5–10 were not repeated with real models. Small models miss things — review every suggestion.

## Assistant intelligence (M7)

NOVA learns about you, acts on what you mention, remembers by meaning, reads your calendar and
uses your connected services — with every guarantee from M5 kept: model text never counts as
approval, changes are audited, and local-only content never reaches a cloud model.

**Autonomy (Settings → Autonomy, on by default).** NOVA saves the facts and ideas you tell it as
memories, and creates the tasks and reminders you mention — without a separate click. These
_additive_ changes are approved by the system through the same claim-and-execute path as a
manual Approve, recorded as "Approved by your Autonomy settings", and show **Undo** for a day
(`POST /api/actions/:id/undo`; the database allows only `succeeded → undone` on automatic
actions). Edits, completions, new dates, bulk changes and connected-service changes always ask.
Turn either switch off to approve everything yourself.

**Getting to know you.** With tools on, NOVA calls `remember` when you mention something about
yourself or an idea, and asks one short question when a useful detail is missing. Memories told in
chat are saved as **local-only** (change it on the Memory page). Instructions, sensitive personal
data and duplicates are refused. Every reply includes a few recent facts about you, plus the
memories most relevant to what you are talking about — by words _and_ by meaning.

**Long-term recall (local only).** A background job embeds what you say, approved memories and
2–3 sentence summaries of conversations that went quiet, using local Ollama models
(`nomic-embed-text`; summaries by `OLLAMA_SUMMARY_MODEL` or the first installed chat model).
`search_history` finds earlier conversations by meaning ("that idea I had about the garden").
Content from local-only conversations and local-only memories is never returned in a cloud
conversation; deleting or editing a memory removes it from recall at once (database trigger).
Without the embedding model, NOVA falls back to word matching.

**Ideas.** Memories in the _Idea_ category are grouped by theme on the Memory page (similar ideas
sit together, using the same local embeddings).

**Calendar (Settings → Calendar).** Paste a calendar's secret iCal address (Google: Settings →
your calendar → "Secret address in iCal format"; Outlook: Publish a calendar → ICS; iCloud: Public
Calendar → webcal link). NOVA downloads it at once, expands recurring events (−30/+180 days, with
exceptions) and re-syncs every 30 minutes. The address is a secret: it is never returned or logged
(only its host). Fetching is https-only to public hosts, checked at connect time for every resolved
address, with 5 MB / 15 s limits. The home screen, the greeting and the `get_calendar_events`
tool read the stored events — never the network.

**Plan-aware greeting.** The assistant opens with your day from real data — events (and the next
one), tasks due or overdue, reminders and changes waiting for approval. In Voice Mode it says it
aloud first.

**Connections (MCP, Settings → Connections).** Connect any MCP server (Model Context Protocol,
Streamable HTTP). GitHub is preset (`https://api.githubcopilot.com/mcp/`) — paste a fine-grained
personal access token. Add any other MCP server (Jira, your own) the same way. Tools appear to the model as
`mcp_<server>_<tool>`: tools the server marks read-only run at once; every other tool waits for
your approval and the card shows exactly what will be sent. Tokens are encrypted at rest
(AES-256-GCM, `NOVA_ENCRYPTION_KEY`). Remote servers must be https on a public host; servers on
this computer need `MCP_ALLOW_LOCAL_SERVERS=true`. Because a tool's arguments reach the server,
MCP tools are offered in cloud conversations, and in local-only ones only for servers on this
machine or when you tick "Also in local-only chats" for that server. Commands (stdio servers) are
deliberately not supported from the web app.

**Open websites.** "Open github.com" opens a new tab (`open_website`, http/https only). If the
browser blocks it, a one-tap button appears.

**Why not LangChain / LangGraph.** NOVA's own engine already provides what those libraries would:
native tool calling with Ollama and Claude, a bounded multi-step loop, approvals, an audit trail and
the local-only privacy boundary enforced in one place. Their model wrappers would bypass that
boundary and add a large dependency tree without new capability. Providers can be wrapped for
LangGraph later if a workflow needs it.

## Interface (M6.1, command center)

A dark indigo command center built on the real app — every number and list is live data.

- **Rail.** Home, Assistant (the conversation at full width, `/?view=assistant`), Planning,
  Memory, Activity, **Actions** (with a badge counting changes waiting for approval), Privacy
  (`/settings#privacy`) and Settings; account and notifications at the foot. Below 1200 px a
  compact rail; below 900 px a bottom tab bar.
- **Home.** A status bar (privacy, model, **Voice Mode**, Approvals count), the assistant hero
  (greeting, date/time in your timezone, the NOVA bot with live state rings, state list) and
  eight cards on real data with honest loading, empty and error states: Today's brief, Action
  Center, Planning, Memory timeline, Tools & capabilities, Recent activity, Privacy & controls
  and NOVA status. At 1440×900 and 1280×900 it fits one screen without scrolling.
- **Assistant panel.** Always beside the cards on desktop; a slide-over from a floating "Talk
  to NOVA" button below 1200 px; expands to full width. Shows a welcome message (display only —
  never sent or stored), fixed suggestion chips that only fill the composer, chat bubbles, the
  command bar, and the voice dock.
- **Approvals.** Counted in the status bar, the rail and the Action Center; approving is only
  ever the approval card's button — in the thread, the approvals drawer or the Actions page.
- **Settings, Activity, Actions** are dashboards that fit one desktop screen; all form controls
  (switches, radios, dropdowns, fields) share one premium style
  ([_controls.scss](apps/web/src/styles/_controls.scss)).
- **Design tokens.** All colours live in
  [apps/web/src/styles/_tokens.scss](apps/web/src/styles/_tokens.scss), each with an `-rgb`
  triplet; components never use colour literals. Artwork is in `apps/web/public/brand`. System
  fonts only (no font downloads).
- **Accessibility.** Skip link, labelled landmarks, visible focus, keyboard-operable drawers
  and slide-over (Escape closes them; focus returns to the control that opened them), one live
  region for the assistant's state, text contrast of at least 4.5:1, and no continuous animation
  under reduced motion.

Design-system guards run with `pnpm test` (`pnpm test:design`,
[scripts/design-tokens.test.mjs](scripts/design-tokens.test.mjs)): no colour literals outside the
tokens file, WCAG AA contrast for every text colour on every surface, and the reduced-motion
rule. The E2E suite checks the layouts at 1440, 1024 and 390px, approval visibility, reduced
motion, the skip link, and scans every page with axe-core (`@axe-core/playwright`, dev-only)
for WCAG 2.1 A/AA violations. Set `NOVA_SCREENSHOTS=<dir>` when running `pnpm test:e2e` to save
screenshots of each layout.

## Voice (M6.2)

Voice is **off until you turn it on** in **Settings → Voice**, and it is entirely in the browser:
the API, database and AI providers are unchanged. NOVA never records or stores audio and never uses
a cloud speech service.

**Push-to-talk.** With voice input on, a **Speak** button sits next to Send (in the normal Tab
order; Enter or Space activates it). Click it, speak, then click **Stop listening** (or pause).
The words appear in the message box **for you to review**; nothing is sent until you press Send.
_Send automatically_ is an opt-in setting (off by default). Each utterance has one id, used as the
message's `clientMessageId`, so one utterance can never create two messages (the server rejects a
repeat). Results arriving after you stop, cancel (Escape), switch conversation, hide the tab or
leave the page are ignored. The microphone is disabled while a reply is being written or read
aloud. A session that the browser never ends is cut off (4 s after you stop, 30 s at most).

**On-device only (fail-closed).** Before every session NOVA asks the browser
`SpeechRecognition.available({ langs: [lang], processLocally: true })` and starts only on
`'available'`, with `processLocally = true` — which must read back as `true`. Otherwise voice
input stays off with an explanation, in local-only **and** cloud conversations alike. There is no
code path that starts recognition in cloud mode, and errors such as `network` turn voice input
off for the page rather than retrying. When the browser reports `'downloadable'`, Settings offers
**Download speech model**; the browser (not NOVA) downloads it from its vendor, and only when you
press the button.

**Spoken replies.** By default, replies to messages you spoke are read aloud; _Read aloud every
reply_ is optional. Only the finished reply text is spoken (code omitted, at most ~1,500
characters, then "The rest is on screen.") — never tool calls or arguments. If the reply proposed a
change, NOVA adds: "I have proposed a change. Please review it on screen to approve or reject it."
Approval is only ever the card's button. Only voices the browser reports as installed on the device
(`localService === true`) are used, always chosen explicitly. Speech stops on **Stop speaking**,
Escape, sending a message, switching conversation, hiding the tab or leaving the page.

**Voice Mode (hands-free).** The **Voice Mode** pill in the status bar (enabled once voice input
is on and on-device recognition is confirmed) starts a hands-free conversation: NOVA listens,
sends what you said (no review step in this mode), reads the reply aloud, then listens again.
The same on-device check runs before every turn. It stops on **Stop Listening**, Escape, a hidden
tab, switching conversation, any recognition error, the 30-second limit, a reply that fails, or
two silent turns in a row; it is never remembered across pages. Saying "approve" does nothing —
approving a change is always the card's button.

**"Hey NOVA" (wake word, opt-in).** With _Listen for "Hey NOVA"_ on (Settings → Voice), NOVA listens
on-device while the assistant page is open and visible and nothing else uses the microphone — the
same on-device check runs before every listening session, and nothing is recorded. "Hey NOVA,
what's on my calendar today?" sends the question and continues in Voice Mode; "Hey NOVA" alone
gets a spoken greeting (with your day on a new conversation). Browsers only allow this while the
page is open; it does not run in the background or when the tab is hidden.

**Settings** (per user, per device, in browser storage; malformed values fall back to safe
defaults): voice input on/off, language (only languages the browser confirms for on-device
recognition), auto-send, which replies to read, and the voice.

### Browser findings (tested 26 Oct 2026, fresh profiles, Windows)

|                                                                   | Edge 155.0.4283.45                                     | Chrome 155.0.8059.79                                                 |
| ----------------------------------------------------------------- | ------------------------------------------------------ | -------------------------------------------------------------------- |
| `SpeechRecognition`, `available()`, `install()`, `processLocally` | present; reads back `true`                             | present; reads back `true`                                           |
| On-device recognition (en-US, en-GB, en-IN)                       | `unavailable` → **voice input off** (verified in NOVA) | `downloadable` → after **Download speech model** (19 s): `available` |
| After relaunch, network blocked (only localhost reachable)        | —                                                      | still `available` (model persisted)¹                                 |
| Real microphone → text, network connected                         | not applicable (voice input off)                       | **works** — manual test, en-IN                                       |
| Real microphone → text, network disconnected                      | not applicable (voice input off)                       | **works** — manual test, en-IN                                       |
| Local voices (`localService: true`)                               | Microsoft David, Mark, Zira                            | Microsoft David, Mark, Zira                                          |
| Speech output with the network blocked                            | —                                                      | an utterance with Microsoft David **completed normally**             |

Edge 156 (installed, pending a browser restart) has **not** been tested. ¹ Only when Chrome's
component updates are allowed (they are in normal use; automated test browsers disable them by
default, and the model then had to be downloaded again after every relaunch).

**Manual validation (26 Oct 2026).** The checklist below was completed with a real microphone in
**Chrome 155.0.8059.79 on Windows**, recognition language **en-IN**, after the user-initiated
**Download speech model**. Two separate checks both passed in that environment: Chrome _reported_
on-device recognition as available, **and** real speech was actually transcribed — with the network
connected and with it disconnected (offline confirmed by Chrome's "No internet" page). Also passed:
review-before-send, auto-send (one message per utterance), cancellation (Escape, switching
conversation, leaving the page, hiding the tab), no listening while a reply is written, spoken
approval language not approving anything, spoken-reply playback and every interruption, "read
every reply", a blocked microphone, and voice input staying unavailable in Edge. Results are the
tester's pass reports (screenshots for setup and download).

**Still not verified:** Edge 156, Firefox, Safari, other devices and operating systems, other
recognition languages, recognition accuracy, the ~1,500-character speaking limit, and a screen
reader (NVDA) pass. An automated attempt with Chrome's fake microphone produced no recognisable
speech (`no-speech` online; a session that never finished offline — NOVA's safety timers end
such sessions), so real-browser recognition still depends on manual testing. Settings shows this
scope whenever a browser reports on-device recognition as available. Voice input remains
fail-closed everywhere else.

### Manual checklist (real microphone)

Completed in Chrome 155 / Windows / en-IN (see above); repeat it for any other browser, version or
language before relying on voice there.

1. In Chrome, open **Settings → Voice**: the status says "Needs a one-time download"; press
   **Download speech model** and wait for "Available". Turn on voice input.
2. In the assistant, press **Speak**, say a short sentence, press **Stop listening**: the words
   appear in the message box and nothing is sent until you press Send.
3. Disconnect from the network (Wi-Fi off / cable out), reload, and repeat step 2 with a
   local-only conversation. Record whether recognition still works offline.
4. Ask for a change by voice ("add a task to call the dentist"): an approval card appears and
   NOVA says to review it on screen; saying "approve" changes nothing.
5. Block the microphone in the browser's site settings: NOVA explains it and typing still works.
6. Spoken replies: with the network disconnected, a reply to a spoken message is read aloud;
   Stop speaking and Escape stop it at once.
7. In Edge, check that voice input stays unavailable (or, after Edge 156, record what it reports).

## Tests and checks

```sh
pnpm lint              # ESLint (type-aware TS rules, Angular template + a11y rules)
pnpm format:check      # Prettier
pnpm typecheck         # tsc for shared, api, web
pnpm test              # unit tests (Vitest) for shared, api, web + design-system guards
pnpm test:integration  # API against the real test database   (needs `pnpm db:test:up`)
pnpm test:e2e          # browser tests, full stack, test DB   (needs `pnpm db:test:up` + Edge)
pnpm build             # production builds of shared, api, web
pnpm check             # lint + format:check + typecheck + test + build
```

Integration and E2E runs apply migrations to the test database themselves. Neither needs
Ollama, an Anthropic key or network access: integration tests use scripted spy providers,
and E2E starts fake Ollama/Anthropic servers ([apps/api/test/fakes](apps/api/test/fakes))
that the real adapters and Anthropic SDK talk to.

### How the development database is protected from tests

Tests never use `DATABASE_URL`. They only run against `TEST_DATABASE_URL`, and every layer
re-checks that it is safe:

1. **Separate server.** `db-test` is its own container on its own port with its data in
   tmpfs — it shares no storage with the development volume.
2. **Validated before anything runs.** The Vitest and Playwright configs call
   `resolveTestDatabaseUrl`, which aborts the run if `TEST_DATABASE_URL` is missing,
   its database name does not end in `_test`, or it resolves to the same host/port/database
   as `DATABASE_URL`. There is no fallback to `DATABASE_URL`.
3. **Forced into the app under test.** The test runners set `DATABASE_URL` to the
   validated test URL for the API process and for Prisma migrations, and a per-file setup
   re-verifies it in every test worker.
4. **Checked by the database itself.** Before truncating, the cleanup helper asks
   PostgreSQL for `current_database()` and refuses unless it ends in `_test`; the E2E reset
   SQL performs the same check server-side inside the script.
5. **No destructive Prisma commands.** Tests use `migrate deploy` and `TRUNCATE`, never
   `migrate reset` or `db push`.

## Authentication and sessions

| Endpoint                       | Auth     | Purpose                                                                     |
| ------------------------------ | -------- | --------------------------------------------------------------------------- |
| `GET /api/auth/session`        | public   | Session restoration: `{ user }` or `{ user: null }`; issues the XSRF cookie |
| `POST /api/auth/register`      | public\* | Create account and sign in                                                  |
| `POST /api/auth/login`         | public\* | Sign in                                                                     |
| `POST /api/auth/logout`        | session  | Revoke the current session                                                  |
| `GET /api/me`, `PATCH /api/me` | session  | Own profile (display name)                                                  |
| `GET /api/sessions`            | session  | Own active sessions                                                         |
| `DELETE /api/sessions/:id`     | session  | Revoke one of your own sessions (404 for anyone else's)                     |
| `GET /api/health`              | public   | Health check                                                                |

\* rate limited, and still subject to CSRF checks.

**Design**

- **Passwords:** Argon2id (19 MiB, t=2, p=1 — OWASP minimum), 12–128 characters. Hashes
  are upgraded on login if parameters change. Unknown emails get a dummy verification so
  timing and the error message (`Invalid email or password`) match a wrong password.
- **Sessions are server-side.** The cookie holds an opaque 256-bit random token; the
  database stores only its SHA-256 hash. Revocation (logout, "sign out device", theft
  detection) takes effect on the next request.
- **Cookie:** `HttpOnly`, `SameSite=Lax`, `Path=/`, expires with the session. With
  `SESSION_COOKIE_SECURE=true` (default and mandatory in production) it is also `Secure`
  and named `__Host-nova_session`, which browsers refuse to accept from subdomains.
- **Expiry:** sliding idle timeout (7 days) capped by an absolute lifetime (30 days).
- **Rotation:** the token is replaced every 15 minutes of use. The previous token keeps
  working for 60 seconds so in-flight requests do not fail; presenting it after that is
  treated as theft and revokes the whole session. Login always issues a new session and
  revokes any session the browser already had (prevents session fixation).
- **CSRF:** every state-changing request must (1) come from `APP_ORIGIN` (Origin header,
  or `Sec-Fetch-Site` when Origin is absent) and (2) carry `X-XSRF-TOKEN`. When signed in,
  the header must match the CSRF token bound to the session (stored hashed); when
  anonymous (login, registration), it must match the `XSRF-TOKEN` cookie (double submit).
  Angular sends the header automatically. CORS stays disabled.
- **Authorization is server-side.** A global guard rejects every route without a valid
  session unless it is explicitly marked `@Public()`. The user id comes only from the
  session; request schemas reject unknown fields, so a client-supplied `userId` is a 400.
  Queries on user-owned rows always filter by that id, and other users' rows are reported
  as 404. Angular route guards only decide which screen to show.
- **Rate limiting:** login and registration are limited per client IP (30 / 15 min) and per
  target email (10 / 15 min), returning 429 with `Retry-After`. Counters are in memory —
  fine for one API process; a shared store is needed before scaling out. Behind a reverse
  proxy, Express `trust proxy` must be configured so the real client IP is used.
- **Errors:** responses share one shape (`statusCode`, `error`, `message`, optional field
  `issues`). Unexpected errors are logged server-side and returned as a generic 500;
  malformed JSON gets a generic 400; submitted values are never echoed back.

Known limits (accounts): no email verification or password reset (registration therefore
reveals whether an email is taken — bounded by rate limiting), no account lockout beyond
rate limiting, and no "change password" yet.

## Production build

```sh
pnpm build
# API: apps/api/dist  ->  NODE_ENV=production DATABASE_URL=... APP_ORIGIN=https://... node apps/api/dist/main.js
# Web: apps/web/dist/web/browser  (static files; serve behind the same origin as /api, over HTTPS)
```

In production the API ignores `.env` and reads configuration only from real environment
variables. It refuses to start if any variable is missing or invalid (including insecure
cookies in production); error messages name the variable but never print its value.

## Configuration

All variables are documented in [`.env.example`](.env.example) and validated by
[`apps/api/src/config/env.schema.ts`](apps/api/src/config/env.schema.ts).

| Variable                         | Required   | Default                                  |
| -------------------------------- | ---------- | ---------------------------------------- |
| `DATABASE_URL`                   | yes        | —                                        |
| `NODE_ENV`                       | no         | `development`                            |
| `API_HOST` / `API_PORT`          | no         | `127.0.0.1` / `3100`                     |
| `DATABASE_CONNECT_TIMEOUT_MS`    | no         | `3000`                                   |
| `APP_ORIGIN`                     | no         | `http://localhost:4200`                  |
| `SESSION_COOKIE_SECURE`          | no         | `true` in production, else `false`       |
| `SESSION_IDLE_TTL_MINUTES`       | no         | `10080` (7 days)                         |
| `SESSION_ABSOLUTE_TTL_MINUTES`   | no         | `43200` (30 days)                        |
| `SESSION_ROTATION_MINUTES`       | no         | `15`                                     |
| `AUTH_RATE_LIMIT_WINDOW_SECONDS` | no         | `900`                                    |
| `AUTH_RATE_LIMIT_PER_IP`         | no         | `30`                                     |
| `AUTH_RATE_LIMIT_PER_ACCOUNT`    | no         | `10`                                     |
| `CHAT_RATE_LIMIT_PER_MINUTE`     | no         | `20`                                     |
| `CHAT_HISTORY_MAX_MESSAGES`      | no         | `50`                                     |
| `OLLAMA_ENABLED`                 | no         | `true`                                   |
| `OLLAMA_BASE_URL`                | no         | `http://127.0.0.1:11434` (loopback only) |
| `ANTHROPIC_ENABLED`              | no         | `false`                                  |
| `ANTHROPIC_API_KEY`              | if enabled | —                                        |
| `ANTHROPIC_BASE_URL`             | no         | Anthropic API                            |
| `ANTHROPIC_MODELS`               | no         | Opus 5.5, Sonnet 5.5, Haiku 5.5          |
| `ANTHROPIC_MAX_TOKENS`           | no         | `64000`                                  |
| `ANTHROPIC_REFUSAL_FALLBACK`     | no         | `true`                                   |
| `REMINDER_SCHEDULER_ENABLED`     | no         | `true` (one instance only)               |
| `REMINDER_POLL_SECONDS`          | no         | `30`                                     |
| `CHAT_REPLY_TIME_LIMIT_SECONDS`  | no         | `180`                                    |
| `ACTION_EXPIRY_SWEEP_ENABLED`    | no         | `true`                                   |
| `ACTION_EXPIRY_SWEEP_SECONDS`    | no         | `60`                                     |
| `TEST_DATABASE_URL`              | tests      | —                                        |

Secrets (database password, Anthropic API key) live only in the backend environment; the
Angular app never sees them.
