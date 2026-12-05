# Unlink

Unlink is a text-first, pseudonymous community for talking about work. It brings professional discussions, interview experiences, and career decisions into a responsive web app. The hosted beta uses invitation-only registration. Visitors can browse content published to public surfaces.

## Features

- **Rooms and Feed** bring together professional discussions, replies, reactions, and saved posts.
- **Explore** supports chronological and ranked discovery across professions. Company and Interview pages provide additional ways to browse career information.
- **Stories and Open Loops** support short professional experiences and follow-ups on decisions or outcomes.
- **Daily Pulse and Weekly Reveal** provide scheduled polls and moderated recaps. Poll results use participation thresholds.
- **Insider** provides a separate access-controlled publishing surface. Reporting, moderation, and account deletion are built in.

## Architecture and security

Unlink runs as a TypeScript application using Next.js App Router and React. Server-side handlers and data modules use PostgreSQL through Prisma and the PostgreSQL driver. SQL migrations define row-level security, database functions, and the schema. Runtime connections use restricted roles for their specific responsibilities, separate from migration credentials. Discovery ranking runs in PostgreSQL.

Better Auth handles password hashing, sessions, email verification, and password reset. Hosted signup requires an invitation bound to the recipient's email address. Public profile responses keep private authentication and ownership fields separate. The app checks sessions and permissions server-side for protected actions. The text-first beta keeps uploads disabled. The hosted stack uses Railway, Supabase PostgreSQL, and Resend.

Pseudonymity limits what the app publishes about an account. Public posts and profiles remain visible to visitors, and details a person shares can identify them.

See [Architecture](docs/architecture.md) for the request and database boundaries.

## Screenshots

![Unlink Feed in the desktop layout, with navigation and a discovery sidebar around an empty feed](docs/screenshots/feed-desktop.png)

[View the mobile landing page](docs/screenshots/home-mobile.png). Both screenshots show guest views without member content.

## Run locally

Use Node.js 24 and a dedicated local PostgreSQL 17 server initialized with UTF-8, with `psql` installed. Use an authorized local PostgreSQL administrator for initial database and role provisioning. The repository's migration and grant scripts set up development and test databases separately.

```sh
npm ci
node --input-type=module <<'JS'
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const template = readFileSync('.env.example', 'utf8');
const env = template.replace(/REPLACE_WITH_[A-Z_]+/g, () => randomBytes(32).toString('hex'));
writeFileSync('.env', env, { flag: 'wx', mode: 0o600 });
JS
```

Supply the local administrator connection as `UNLINKED_ADMIN_URL` for `db:setup` only. Use your local credential manager or authenticated Unix socket so passwords stay out of shell history. Match the host and port in `.env` to your local server.

```sh
npm run db:setup
npm run db:migrate
npm run db:migrate -- test
npm run db:grants
npm run db:privacy-key
npm run db:privacy-key -- test
npm run dev -- --hostname 127.0.0.1
```

The privacy-key commands initialize each database with its own generated key. Keep the ignored `.env` file alongside your local setup so the keys remain available. Open <http://localhost:3000>. Local development writes verification and reset messages to the ignored `.tmp/auth-mail/` directory. Open those messages locally and keep their links private.

```sh
mkdir -p .tmp
npm run typecheck
npm run lint
npm test
npm run build
```

Run `npm run test:db` against the configured disposable test database before `npm run test:e2e`. Install the Playwright browsers for the browser suite. See [release validation](docs/validation.md) for the targeted Discovery commands and coverage limits.

## License

[MIT](LICENSE). See [third-party notices](THIRD-PARTY-NOTICES.md) for the bundled fonts and dependency licensing.
