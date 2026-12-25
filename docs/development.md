# Develop

[Back to the overview](../README.md)

You need Node 22 and Docker.

```sh
npm install
docker compose -f docker-compose.dev.yml up -d   # Postgres, Garage, and a Keycloak with test users
npm run dev                                      # http://localhost:5173
```

The first run copies `.env.example` to `.env`, which already points to the Keycloak above. Its test users are `olivia` (password `olivia`, verified email, in `mindframe-admins`) and `noah` (password `noah`, email not verified).

| Command | |
|---|---|
| `npm test` | Unit and API tests, on an in-memory Postgres |
| `npm run build && npm run test:e2e` | Browser tests with Chrome. They need the services above and use a database and a bucket called `e2e` |
| `npm run typecheck` | |
| `npm run db:generate` | Write a migration after changing `server/db/schema.ts` |

- `shared/`: rules used on both sides, such as access levels, database filters and the document format
- `server/`: Fastify and tRPC on Postgres, with Hocuspocus and Yjs for live editing
- `web/`: React, with Tiptap for the editor
