# Security

Report vulnerabilities privately to the maintainers. Do not open a public
issue containing credentials, private repository metadata, exploit payloads,
or personal data.

AgentMesh must never log raw GitHub webhook bodies, authorization headers,
commit text, source code, prompts, or instruction bodies. A change that adds a
stored field must document its purpose, legal basis, retention period, access
path, deletion path, and migration strategy.

Before public deployment, require installation-scoped authorization, TLS,
encrypted storage, key rotation, audit logging, backups, data-retention jobs,
rate limits, abuse prevention, and an independent privacy/security review.
