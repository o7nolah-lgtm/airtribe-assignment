# Airtribe chat bot

A chat bot that turns visitors into leads and learners' problems into support
tickets. Brief: `ASSIGNMENT.md`. Design and build order: `PLAN.md`.

Work in progress. Full setup instructions come with the final step.

## Local setup (so far)

Needs Node 24 (see `.nvmrc`; `nvm use` picks it up) and Docker.

```bash
npm install
cp .env.example .env.local   # then fill in values
npm run db:up                # Postgres on localhost:54329
npm test
npm run typecheck
npm run lint
npm run build
```

Local connection strings:

```
DATABASE_URL=postgres://airtribe:airtribe@localhost:54329/airtribe
TEST_DATABASE_URL=postgres://airtribe:airtribe@localhost:54329/airtribe_test
```
