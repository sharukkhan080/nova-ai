# Security

NOVA is a personal project and a local-first prototype. It is not deployed as a hosted service.

## Reporting a vulnerability

Please do not open a public issue. Use GitHub's private vulnerability reporting for this repository
(**Security → Report a vulnerability**). I will acknowledge reports within a week.

## Security model

| Concern            | How NOVA handles it                                                                                                                         |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Accounts           | Argon2 password hashing; server-side sessions in an `httpOnly`, `SameSite=Lax` cookie; CSRF token on every write; login rate limiting       |
| Data isolation     | Every query is scoped to the session's user; database triggers reject cross-user ownership on memories and tasks                            |
| Model actions      | Tools declare a risk level. Anything that changes data waits for the user's approval and expires if ignored                                 |
| Audit trail        | `action_events` rows cannot be updated, and actions cannot be deleted directly (database triggers)                                          |
| Local-only privacy | Enforced by the provider registry, a CHECK constraint and a trigger on messages, not by the UI                                              |
| Untrusted content  | Tool, MCP and calendar output reaches the model as data; calendar text is reduced to titles, locations and times                            |
| Outbound requests  | Calendar and MCP URLs must be HTTPS on public hosts (private and loopback addresses are refused unless explicitly allowed)                  |
| Secrets            | MCP tokens are encrypted at rest with AES-256-GCM (`NOVA_ENCRYPTION_KEY`); API keys stay in the server's `.env` and never reach the browser |

## Known limitations

- Conversations are stored unencrypted in PostgreSQL.
- Rate limits are kept in memory and assume a single API process.
- A local model server (Ollama) is trusted to be what it claims; NOVA cannot inspect it.
