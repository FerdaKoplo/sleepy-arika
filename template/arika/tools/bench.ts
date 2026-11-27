export interface BenchmarkResult {
  name: string;
  totalRequests: number;
  failedRequests: number;
  durationMs: number;
  rps: number;
  avgMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
}

export interface BenchmarkRunOptions {
  name: string;
  concurrency: number;
  durationMs: number;
  executeRequest: (iteration: number) => Promise<void>;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function computePercentile(sortedValues: number[], p: number): number {
  if (sortedValues.length === 0) return 0;
  const index = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil((p / 100) * sortedValues.length) - 1),
  );
  return sortedValues[index];
}

export function computeLatencyStats(
  name: string,
  latenciesMs: number[],
  failedRequests: number,
  durationMs: number,
): BenchmarkResult {
  const sorted = [...latenciesMs].sort((a, b) => a - b);
  const totalRequests = latenciesMs.length + failedRequests;
  const sum = latenciesMs.reduce((acc, v) => acc + v, 0);
  const avgMs = latenciesMs.length > 0 ? sum / latenciesMs.length : 0;
  const rps = durationMs > 0 ? (totalRequests / durationMs) * 1000 : 0;

  return {
    name,
    totalRequests,
    failedRequests,
    durationMs: round2(durationMs),
    rps: round2(rps),
    avgMs: round2(avgMs),
    p50Ms: round2(computePercentile(sorted, 50)),
    p95Ms: round2(computePercentile(sorted, 95)),
    p99Ms: round2(computePercentile(sorted, 99)),
    maxMs: round2(sorted.length > 0 ? sorted[sorted.length - 1] : 0),
  };
}

export async function runLoadBenchmark(
  options: BenchmarkRunOptions,
): Promise<BenchmarkResult> {
  const concurrency = Math.max(1, options.concurrency);
  const latenciesMs: number[] = [];
  let failedRequests = 0;
  let counter = 0;

  const startedAt = performance.now();
  const stopAt = startedAt + options.durationMs;

  const workers = Array.from({ length: concurrency }, async () => {
    while (performance.now() < stopAt) {
      const iter = counter++;
      const reqStart = performance.now();
      try {
        await options.executeRequest(iter);
        latenciesMs.push(performance.now() - reqStart);
      } catch {
        failedRequests++;
      }
    }
  });

  await Promise.all(workers);
  const actualDurationMs = performance.now() - startedAt;

  return computeLatencyStats(
    options.name,
    latenciesMs,
    failedRequests,
    actualDurationMs,
  );
}
