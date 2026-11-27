import { runLoadBenchmark } from "@arika/tools/bench";

function parseArg(flag: string, fallback: string): string {
  const index = process.argv.indexOf(flag);
  if (index !== -1 && process.argv[index + 1]) {
    return process.argv[index + 1];
  }
  return fallback;
}

async function main(): Promise<void> {
  const baseUrl = parseArg("--url", "http://127.0.0.1:3005").replace(/\/$/, "");
  const concurrency = Number(parseArg("--concurrency", "50"));
  const durationMs = Number(parseArg("--duration", "10000"));
  const keySpace = Number(parseArg("--keys", "200"));

  const postProfile = async (prefix: "unclustered" | "clustered", iter: number) => {
    const id = `bench-${iter % keySpace}`;
    const res = await fetch(`${baseUrl}/api/${prefix}/profile/${id}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        username: `bench_user_${id}`,
        actionsLogged: 1,
      }),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
  };

  console.log(
    `\nRunning Arika benchmark (${concurrency} concurrent workers, ${durationMs}ms each)...\n`,
  );

  const unclustered = await runLoadBenchmark({
    name: "Sleepy Arika (Direct DB)",
    concurrency,
    durationMs,
    executeRequest: (iter) => postProfile("unclustered", iter),
  });

  const clustered = await runLoadBenchmark({
    name: "Awake Arika (Memory Cluster)",
    concurrency,
    durationMs,
    executeRequest: (iter) => postProfile("clustered", iter),
  });

  console.table([unclustered, clustered]);
}

main().catch((err) => {
  console.error("Benchmark failed:", err);
  process.exit(1);
});
