# She was sleeping, I needed to wake her up (`arika-bench`)

A high-performance **write-behind memory cluster** backend framework and CLI scaffolder (`call-arika`) built on **Fastify + TypeScript + Prisma + Node.js `cluster`**.

Instead of blocking API requests on disk-bound database transactions, Arika partitions active domain state across CPU cores using consistent hashing (`ArikaRing`), executes mutations in `O(1)` RAM on the owning core, and batches dirty records asynchronously to your database in the background.

<p align="center">
  <img src="./assets/arika.png" width="250" alt="Sleepy Arika (220ms latency)">
  &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
  <img src="./assets/arika-pouty.png" width="250" alt="Overclocked Arika (2ms latency)">
</p>

---

## Architecture & Core Layers

Arika encapsulates cluster orchestration, memory partitioning, and background persistence inside `arika/` so application code stays clean across three domain layers:

| Layer | Folder | Responsibility |
| :--- | :--- | :--- |
| **Whispers** | `whispers/` | Fastify routes & JSON schema validation (`defineWhisper`, `skimNotebook`) |
| **Wakes** | `wakes/` | Domain controllers backed by encapsulated `Pocket` partitions (`definePocket`) |
| **Dreams** | `dreams/` | Async batch persistence delegates flushed by background workers |
| **Compartments** | `compartments/` | Database adapter (`prisma`) and shared domain interfaces |

### How the Encapsulated Cores Work (`arika/`)

1. **`@arika/pockets` (Memory & Partitioning Core)**
   - **`ArikaRing`**: Consistent hash ring (150 virtual replicas per worker) mapping any key to a deterministic worker department.
   - **`PocketStore`**: Isolated per-pocket `Map` + dirty-key `Set` with TTL/capacity eviction for clean entries (dirty entries waiting for DB sync are never evicted).
   - **`Pocket` / `PocketRuntime`**: `await pocket.mutate(key, input)` and `await pocket.get(key)` automatically run in local RAM if the current worker owns `key`, or transparently forward an IPC RPC to the owning worker core—preventing cross-worker state overwrites. Supports optional `load(key)` read-through with per-key coalescing.

2. **`@arika/sleeves` (Background Sync & Shutdown Core)**
   - **`SyncScheduler`**: Periodically flushes dirty keys with re-entrancy locking, per-worker jitter, and automatic retry re-queueing if the database is temporarily unavailable.
   - **`emptyingPocket`**: Graceful `SIGINT` / `SIGTERM` handler that closes the HTTP server, stops timers, flushes all dirty pockets to the database, and runs `.onShutdown()` teardown hooks (such as `prisma.$disconnect()`).

3. **`@arika/tools` (Cluster Loom, IPC Bridge, Router & Pagination)**
   - **`Arika` (`loom.ts`)**: Spawns one worker per CPU core using stable logical department slots so crashed workers respawn into their exact hash-ring slot.
   - **`ClusterBridge` (`bridge.ts`)**: Typed primary-routed IPC RPC layer using V8 structured clone serialization.
   - **`skimNotebook` (`pagination.ts`)**: Safe Prisma pagination helper with bounded `page`/`limit` and configurable case-sensitivity.

---

## Load Testing & Benchmarks

In the original side-by-side Postman benchmark (100 concurrent virtual users for 2 minutes incrementing `actionsLogged`):

<p align="center">
  <img src="./assets/results/unclustered_result.png" width="45%" alt="Standard API Postman Results">
  &nbsp;&nbsp;&nbsp;&nbsp;
  <img src="./assets/results/clustered_result.png" width="45%" alt="Overclocked API Postman Results">
</p>

| Performance Metric | Sleepy Arika (Direct DB) | Awake Arika (Memory Cluster) |
| :--- | :--- | :--- |
| **Total Requests** | 12,134 | **12,464** |
| **Average Response** | 13 ms | **2 ms** |
| **P95 (95% of traffic)** | 20 ms | **3 ms** |
| **P99 (Worst 1%)** | 220 ms | **9 ms** |

---

## Getting Started

### Scaffold a New Project

```bash
npx call-arika my-arika-app
# or non-interactively:
npx call-arika my-arika-app --db mysql   # mysql | postgres | mongo
```

Then inside the generated project:

```bash
cd my-arika-app
npm install
docker compose up -d
npx prisma generate && npx prisma db push
npm run dev
```

### Example Endpoints (Default Port `3005`)

- `GET /api/health` — Returns worker department ID and active worker count.
- `POST /api/clustered/profile/:id` — Updates a profile in RAM on the owning core (`{ "username": "arika", "actionsLogged": 1 }`).
- `GET /api/clustered/profile/:id` — Reads a profile from RAM (with DB read-through on cache miss).
- `GET /api/profiles?page=1&limit=5&search=arika` — Paginated database search.

### Running Tests in This Repo

```bash
npm test
```
