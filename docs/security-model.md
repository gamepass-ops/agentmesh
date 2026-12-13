# Security model

## Trust boundaries

GitHub is the source of signed webhook deliveries. AgentMesh validates the
signature before parsing the payload and only retains derived, allowlisted
metrics. The current consent API is a trusted administrative surface protected
by a deployment-wide bearer token. A public API exposes aggregate profiles
only.

## Threats and controls

| Threat | Current control | Required before public launch |
| --- | --- | --- |
| Forged webhook | HMAC-SHA256 verification | Key rotation and secret manager |
| Delivery replay | Hashed, persisted delivery IDs | Retention and distributed deduplication |
| Private repo disclosure | No repo names in public profiles | Aggregation review and abuse testing |
| Identity correlation | HMAC-pseudonymized sender IDs | Rotatable per-installation keys |
| Prompt or secret collection | Strict webhook allowlist; no raw prompt API | Client-side redaction and egress checks |
| Unauthorized consent change | Constant-time admin token check | GitHub OAuth + installation authorization |
| Stale access after opt-out | Revocation purges metrics immediately | Erasure job and audit evidence |
| Single-process data race | Synchronous local store | Transactional managed database |
| Abuse and scraping | No public source records | Authentication, rate limits, quotas |

## Data lifecycle

1. GitHub sends a payload to the webhook endpoint.
2. The service verifies authenticity and finds an active repository consent.
3. The handler derives only a numeric count, UTC day, outcome enum, repository
   ID, and opaque profile ID.
4. Raw request data leaves memory after the request completes.
5. Public endpoints aggregate only explicitly published records.
6. Consent deletion removes all stored metrics belonging to the repository.

## Non-goals

AgentMesh does not execute repository code, store repository contents, expose a
leaderboard by person, or ingest arbitrary prompts. Agent quality is represented
with multiple outcomes rather than one composite rank.
