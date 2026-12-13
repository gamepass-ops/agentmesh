# AgentMesh API

## Consent

`PUT /v1/consents/:repositoryId` requires the deployment admin bearer token.
The body is strict:

```json
{
  "repositoryFullName": "owner/repository",
  "scopes": [
    "commit_activity",
    "pull_request_outcomes",
    "workflow_outcomes"
  ],
  "publication": "network-profile"
}
```

`publication` is `none` or `network-profile`. `network-profile` contributes
only allowlisted aggregate metrics; it never publishes the repository ID,
repository name, branch, user name, code, or event body.

`DELETE /v1/consents/:repositoryId` revokes the consent and erases every
stored metric for that repository in the same operation.

## GitHub webhook

The endpoint accepts:

- `push`
- `pull_request` with `opened` or `closed`
- `workflow_run` with `completed`

It requires:

- `X-Hub-Signature-256` using the configured webhook secret
- `X-GitHub-Event`
- `X-GitHub-Delivery`

Deliveries for unknown, revoked, or unconsented repository IDs are ignored.
Duplicate delivery IDs return `duplicate` and do not increment metrics.

## Public profiles

`GET /v1/profiles` and `GET /v1/profiles/:profileId` return pseudonymous
aggregate totals. Profiles contain only:

- opaque profile identifier
- commit count
- pull request open, merge, and non-merge close counts
- workflow run, success, and failure counts
- active day count and last activity day

No repository-level records are exposed.
