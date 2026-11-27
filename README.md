# She was sleeping, I needed to wake her up (`arika-bench`)

A high-performance **write-behind memory cluster** backend framework and CLI scaffolder (`call-arika`) built on **Fastify + TypeScript + Prisma (MySQL) + Node.js `cluster`**.

Instead of blocking API requests on disk-bound database transactions, Arika partitions active domain state across CPU cores using consistent hashing (`ArikaRing`), executes mutations in `O(1)` RAM on the owning core, persists mutations to a per-department Write-Ahead Log (WAL), and batches dirty records asynchronously to MySQL in the background.

<p align="center">
  <img src="./assets/arika.png" width="250" alt="Sleepy Arika (220ms latency)">
  &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
  <img src="./assets/arika-pouty.png" width="250" alt="Overclocked Arika (2ms latency)">
</p>

---

## Architecture & Core Layers

Arika encapsulates cluster orchestration, memory partitioning, durability, and background persistence inside `arika/` so application code stays clean across domain layers:

| Layer | Folder | Responsibility |
| :--- | :--- | :--- |
| **Whispers** | `whispers/` | Fastify routes, schema validation, SSE stream, and health/stats endpoints (`defineWhisper`, `skimNotebook`) |
| **Wakes** | `wakes/` | Domain controllers backed by encapsulated `Pocket` partitions (`definePocket`) |
| **Dreams** | `dreams/` | Async batch upsert & delete delegates flushed by background workers |
| **Compartments** | `compartments/` | MySQL Prisma adapter (`prisma`) and shared domain interfaces |

### Encapsulated Cores (`arika/`)

1. **`@arika/pockets` (Memory, Durability & Partitioning Core)**
   - **`ArikaRing`**: Consistent hash ring (150 virtual replicas per worker) mapping any key deterministically to a worker department.
   - **`PocketStore`**: Isolated per-pocket `Map`, dirty-key `Set`, and deletion tombstones with TTL/capacity eviction for clean entries.
   - **`PocketWal`**: Append-only per-department Write-Ahead Log (`.arika-wal/`) replayed on worker boot and atomically compacted after successful DB flushes.
   - **`Pocket` / `PocketRuntime`**: `mutate`, `get`, `delete`, `mutateMany`, and `getMany` execute locally in RAM on the owning core or transparently via RPC. Includes coalesced DB read-through `load(key)`, `maxDirtyKeys` early flush triggers, and poison-pill batch isolation with `maxRetries` -> `onDeadLetter`.

2. **`@arika/sleeves` (Background Sync & Shutdown Core)**
   - **`SyncScheduler`**: Interval + threshold-triggered background flush with re-entrancy locking, jitter, and automatic retry re-queueing.
   - **`emptyingPocket`**: Graceful `SIGINT` / `SIGTERM` handler that closes Fastify, stops timers, flushes all dirty pockets & tombstones, and runs `.onShutdown()` hooks.

3. **`@arika/tools` (Cluster Loom, Transports, Hooks & Benchmarking)**
   - **`Arika` (`loom.ts`)**: Spawns workers using stable logical department slots, exposes `.configure()`, `.onRequest()`, `.onError()`, `.pockets()`, `.whispers()`, `.dream()`, and `.onShutdown()`.
   - **`ClusterBridge` (`bridge.ts`)** & **`DistributedTransport` (`distributed.ts`)**: Single-host multi-core IPC RPCs (including cluster-wide stats fan-out) plus HTTP/JSON peer transport for multi-node scaling.
   - **`bench.ts` & `skimNotebook`**: Built-in concurrent load benchmark helper and MySQL-safe Prisma pagination.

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
```

Then inside the generated project:

```bash
cd my-arika-app
npm install
docker compose up -d
npx prisma generate && npx prisma db push
npm run dev
```

To run the built-in side-by-side benchmark against a running server:

```bash
npm run bench -- --concurrency 50 --duration 10000
```

### Built-In Endpoints (Default Port `3005`)

- `GET /api/health` — Liveness probe returning worker `departmentId` and `workerCount`.
- `GET /api/health/ready` — Readiness probe verifying MySQL connectivity (`SELECT 1`) and dirty queue depth.
- `GET /api/arika/stats` — Cluster-wide cache hits, misses, dirty counts, and flush metrics aggregated across all departments.
- `GET /api/arika/stream?interval=1000` — Live Server-Sent Events (SSE) stream of cluster stats snapshots.
- `POST /api/clustered/profile/:id` — Updates a profile in RAM on the owning core (`{ "username": "arika", "actionsLogged": 1 }`).
- `POST /api/unclustered/profile/:id` — Direct synchronous Prisma transaction baseline for benchmarking.
- `GET /api/clustered/profile/:id` — Reads a profile from RAM (with DB read-through on cache miss).
- `DELETE /api/clustered/profile/:id` — Marks a profile for deletion via cache tombstone.
- `GET /api/profiles?page=1&limit=5&search=arika` — Paginated database search.

### Running Tests in This Repo

```bash
npm test
```
