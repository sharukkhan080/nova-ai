<p align="center"><img src="docs/assets/banner.svg" alt="EVA — a personal AI assistant that asks before it acts" width="100%" /></p>

EVA is a full-stack personal assistant. It turns conversations into tasks, reminders and answers, remembers what matters, and uses connected services through MCP — but **nothing changes without the user's approval**, every action is recorded, and conversations marked _local only_ never leave the machine.

It is a working prototype built to explore one question: what does an AI agent need before you can trust it with your data and your accounts? The code and parts of the interface still use the project's working name, **NOVA** (for example the "Hey NOVA" wake word and `NOVA_*` settings).

<p align="center"><img src="docs/screenshots/overview.png" alt="EVA's Overview: greeting, assistant state, today's brief, Action Center, planning and the assistant panel" width="100%" /></p>

<table>
<tr>
<td width="72%"><img src="docs/screenshots/approval.png" alt="EVA proposes a new task; the approval card shows exactly what will change, with Approve and Reject" /></td>
<td width="28%"><img src="docs/screenshots/mobile-approvals.png" alt="On a phone, the approvals drawer lists the pending change with Approve and Reject" /></td>
</tr>
</table>

<sub>Captured by the Playwright end-to-end suite with a synthetic user and a fake model server, so the reply text is test output.</sub>

## What it does

|                                     |                                                                                                                                         |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| **Chat with local or cloud models** | Ollama and Anthropic Claude behind one provider interface, streamed over SSE, with cancel and retry                                     |
| **Local-only privacy**              | A conversation's privacy mode is fixed at creation and enforced in four layers, down to the database                                    |
| **Approval-gated tools**            | 27 built-in tools, each with a risk level (`read`, `write`, `bulk`). Reads run at once; changes wait for approval and expire if ignored |
| **Audit trail**                     | Every proposal, approval, rejection and result is an `ActionEvent`; database triggers forbid editing them or deleting them directly     |
| **Memory and recall**               | Facts the user approves, plus semantic recall over local embeddings (`nomic-embed-text`)                                                |
| **Planning**                        | Goals, tasks, reminders, a daily briefing and a week plan; reminders fire from an in-process scheduler                                  |
| **Connected services (MCP)**        | Any Streamable HTTP MCP server (GitHub preset, OAuth or token). Large servers are narrowed to the tools that match the question         |
| **Voice**                           | On-device speech recognition and an offline "Hey NOVA" wake word                                                                        |

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    W["Angular 22 app<br/>signals · zoneless"]
  end
  subgraph API["NestJS API"]
    C["Chat + SSE<br/>tool loop"]
    P["Provider registry<br/>privacy rule"]
    A["Actions<br/>approvals · audit"]
    T["Tools<br/>planning · memory · calendar"]
    M["MCP client<br/>tool selection"]
  end
  DB[("PostgreSQL<br/>Prisma · constraints · triggers")]
  O["Ollama<br/>(this machine)"]
  AN["Anthropic API<br/>(cloud-allowed only)"]
  X["MCP servers<br/>GitHub, Jira, …"]

  W -- "REST + SSE<br/>session cookie + CSRF" --> C
  C --> P
  P --> O
  P -. "never for local-only" .-> AN
  C --> A
  A --> T
  A --> M
  M --> X
  C --> DB
  A --> DB
  T --> DB
```

### How a tool call is handled

```mermaid
sequenceDiagram
  participant U as User
  participant API as NestJS API
  participant LLM as Model
  participant DB as PostgreSQL
  U->>API: "Remind me to renew my passport on Friday"
  API->>LLM: history + tool definitions
  LLM-->>API: create_reminder(...)
  API->>DB: Action (pending) + ActionEvent "proposed"
  API-->>U: approval card: exactly what will change
  U->>API: Approve
  API->>DB: run the change, ActionEvent "succeeded"
  API-->>U: done
```

A read tool (`list_tasks`, `get_calendar_events`) runs immediately and its output goes back to the model as untrusted data. The loop is bounded on the server: at most 4 tool rounds and 5 calls per round per reply, and one proposed change per reply.

## Design decisions

- **Enforce privacy where it cannot be bypassed.** The UI hides cloud models in local-only chats, but the guarantee comes from the server and the database: the provider registry refuses cloud providers for those conversations, a CHECK constraint rejects the combination, and a trigger rejects cloud-generated messages. Tests use a spy provider to assert the cloud is never called, including after errors, retries and cancellation.
- **Approval is the default for anything that changes data.** Tools declare a risk level; only `read` runs without the user. Two opt-in autonomy settings let EVA save memories, or create tasks and reminders, without asking: additive changes only, each one undoable, at most 5 per reply.
- **Treat tool output as untrusted.** MCP and calendar content is passed to the model as data, never as instructions; tool arguments are validated with Zod; remote MCP servers must be HTTPS on a public host.
- **Send fewer tools, not all of them.** Big MCP servers can add tens of thousands of tokens of tool definitions per message. EVA ranks tools by word overlap with the recent questions (with synonyms such as "blocked" → issue status) and offers at most 40.
- **One process, honestly documented.** Rate limits, in-flight generations and the reminder scheduler live in memory. That is fine for a personal assistant and is called out as a limitation, not hidden.

## Tech stack

| Layer   | Technology                                                                            |
| ------- | ------------------------------------------------------------------------------------- |
| Web     | Angular 22 (standalone, zoneless, signals), RxJS, Vosk (offline wake word)            |
| API     | NestJS 12, Zod 4, Server-Sent Events, Argon2 password hashing, cookie sessions + CSRF |
| Data    | PostgreSQL 17, Prisma 7, 17 models, 15 versioned SQL migrations                       |
| AI      | Anthropic SDK, Ollama, MCP TypeScript SDK, local embeddings                           |
| Quality | Vitest, Playwright + axe-core, ESLint, Prettier, Docker Compose test database         |

## Quick start

Requires Node 24, pnpm 9, Docker, and optionally [Ollama](https://ollama.com).

```sh
cp .env.example .env          # set POSTGRES_PASSWORD and NOVA_ENCRYPTION_KEY
pnpm install
pnpm db:up && pnpm db:migrate
ollama pull qwen2.5:7b        # optional: a local model with tool support
ollama pull nomic-embed-text  # optional: local embeddings for recall
pnpm dev                      # http://localhost:4200
```

No paid API key is needed: with Ollama everything runs locally. To use Claude, set `ANTHROPIC_ENABLED=true` and `ANTHROPIC_API_KEY` in `.env`.

## Tests

```sh
pnpm check              # lint, format, typecheck, unit tests, production build
pnpm db:test:up
pnpm test:integration   # API against a real PostgreSQL test database
pnpm test:e2e           # Playwright, with fake model servers and accessibility checks
```

The test suites never touch the development database: the test URL must point at a database whose name ends in `_test`, or the run aborts.

## Project structure

```
apps/api        NestJS API: chat, ai, actions, memory, recall, planning, calendar, mcp, auth
apps/web        Angular client
packages/shared Zod schemas and types shared by API and web
e2e             Playwright tests
docs/GUIDE.md   Full engineering guide: every feature, setting and limitation
```

## Known limitations

- Single API process: rate limits, in-flight replies and the scheduler are in memory.
- Conversations are stored unencrypted in your PostgreSQL database; connection tokens are encrypted (AES-256-GCM).
- "Local" means the Ollama server on this machine; EVA cannot verify what that process does with data.
- Voice recognition has been verified with a real microphone only in Chrome on Windows.
- The desktop layout is tuned for Segoe UI (Windows). With other system fonts the Overview cards can scroll by a few pixels at 1440 × 900.
- Not deployed anywhere; built and tested as a local application.

See [docs/GUIDE.md](docs/GUIDE.md) for the full guide, including manual test checklists.

## Author

Built by [Pathan Sharuk Khan](https://github.com/sharukkhan080) · [Portfolio](https://sharuk-portfolio-ten.vercel.app/) · [LinkedIn](https://www.linkedin.com/in/pathansharukkhan/)
