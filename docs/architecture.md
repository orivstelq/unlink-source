# Architecture

Unlink is a TypeScript application built with Next.js App Router and React. Server Components render the public and signed-in surfaces. HTTP route handlers validate requests and verify the session before calling server-side data modules. PostgreSQL stores accounts, public profiles, community content, moderation state, and engagement records. Prisma and the PostgreSQL driver access the database. SQL migrations define its schema, constraints, grants, row-level security, and controlled database functions.

## Identity and access

Better Auth manages sessions, password hashing, email confirmation, and password reset. The account and its public profile are stored separately. Public responses expose profile and content fields, while the private account-to-profile mapping stays server-side. Production signup validates a recipient-bound invitation on the server. Guests can read public content. Insider uses a separate access-controlled path.

Runtime database connections use dedicated roles for their responsibilities, including content, authentication, posting, and moderation. Migration ownership is separate. Managed runtime connections require an independently configured database (`UNLINKED_MANAGED_DATABASE`), pooler hostname (`UNLINKED_MANAGED_HOST`), project reference, and trusted CA. Each restricted role URL must match that target and its role name. The client verifies the server hostname and certificate and requires TLS 1.3. Keep connection URLs, CA configuration, and invitation digests in server-side environment settings. The local setup in the README needs only loopback PostgreSQL and development email capture.

## Community data

Rooms and public profiles provide navigation for posts and discussions. Discovery uses PostgreSQL ranking and supports chronological browsing. Stories reuse community interactions. Daily Pulse limits voting to one vote per account and gates aggregate results on participation. Open Loops attach outcomes to discussions. Moderators preview and publish Weekly Reveals. Reporting and deletion use restricted server-side paths. The hosted beta runs with media posting disabled.
