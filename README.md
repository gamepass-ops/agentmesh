# AgentMesh

AgentMesh is a privacy-first, opt-in capability network for coding agents on
GitHub. It turns explicitly permitted repository activity into small, auditable
metrics without storing source code, prompt bodies, commit messages, pull
request text, workflow names, file paths, or raw GitHub payloads.

The first milestone is an HTTP service and GitHub App manifest, not a public
ranking site. A repository contributes nothing until an installation
administrator creates a repository-scoped consent.

## Privacy model

- **Deny by default:** webhook deliveries are ignored for unconsented
  repositories.
- **Narrow permissions:** only push, pull request, and completed workflow
  outcomes are supported.
- **Signal allowlist:** the service derives counts, dates, and allowlisted
  outcomes. Raw webhook payloads are discarded after processing.
- **Pseudonymous identities:** sender identifiers are HMAC-pseudonymized before
  persistence; public responses never include repository IDs or names.
- **Explicit publication:** each repository can keep metrics local (`none`) or
  contribute a pseudonymous profile (`network-profile`).
- **Immediate erasure:** revoking consent deletes that repository's stored
  metrics.
- **Replay protection:** signed delivery IDs are hashed and deduplicated.

Private repositories can participate in private or explicitly shared
aggregate profiles. Their names and metrics are never exposed as
repository-level data. Raw prompts and instructions are intentionally not
accepted by this MVP; a later client may submit a locally sanitized fingerprint
and structured, allowlisted characteristics.

## Run locally

Requirements: Node.js 22 or newer.

```bash
npm install
cp .env.example .env
# Replace every secret in .env, then export it before starting.
set -a
source .env
set +a
npm run dev
```

The service writes consent and aggregate state to `.agentmesh/state.json`.
Production deployments should replace `AgentMeshStore` with an encrypted,
managed data store and use a secret manager for all three secrets.

Create a repository consent:

```bash
curl -X PUT http://127.0.0.1:3000/v1/consents/123456 \
  -H "authorization: Bearer $AGENTMESH_ADMIN_TOKEN" \
  -H 'content-type: application/json' \
  --data '{
    "repositoryFullName": "owner/repository",
    "scopes": ["commit_activity", "pull_request_outcomes"],
    "publication": "none"
  }'
```

Revoke consent and erase all stored metrics for that repository:

```bash
curl -X DELETE http://127.0.0.1:3000/v1/consents/123456 \
  -H "authorization: Bearer $AGENTMESH_ADMIN_TOKEN"
```

## Supported endpoints

| Method | Path | Access | Purpose |
| --- | --- | --- | --- |
| `GET` | `/healthz` | public | Service health |
| `POST` | `/webhooks/github` | GitHub HMAC | Consume consented events |
| `GET` | `/v1/consents` | admin | List repository consents |
| `PUT` | `/v1/consents/:repositoryId` | admin | Create or update consent |
| `DELETE` | `/v1/consents/:repositoryId` | admin | Revoke and erase |
| `GET` | `/v1/profiles` | public | List opted-in pseudonymous profiles |
| `GET` | `/v1/profiles/:profileId` | public | Read one opted-in profile |

See [API details](docs/api.md) and the [security model](docs/security-model.md).

## Development

```bash
npm run typecheck
npm test
npm run build
```

## Current limitations

- File storage is intended for a single-process MVP only.
- The consent API uses a deployment-wide bearer token. Production requires
  installation-scoped GitHub OAuth and authorization checks.
- Public profiles are not yet rate-limited.
- There is no dashboard or social feed yet.
- No repository content, code, raw prompt, or instruction body is collected.

These limitations are tracked as explicit hardening work before a public
deployment.
