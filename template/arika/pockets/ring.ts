export class ArikaRing {
  private readonly virtualReplicas: number;
  private ring: number[];
  private readonly nodeMap: Map<number, string>;
  private readonly nodes: Set<string>;

  constructor(nodes: string[], virtualReplicas = 150) {
    this.virtualReplicas = virtualReplicas;
    this.ring = [];
    this.nodeMap = new Map();
    this.nodes = new Set();

    nodes.forEach((node) => this.addNode(node));
  }

  private hash(key: string): number {
    let h = 0;
    for (let i = 0; i < key.length; i++) {
      let k = key.charCodeAt(i);
      k = Math.imul(k, 0xcc9e2d51);
      k = (k << 15) | (k >>> 17);
      k = Math.imul(k, 0x1b873593);

      h ^= k;
      h = (h << 13) | (h >>> 19);
      h = Math.imul(h, 5) + 0xe6546b64;
    }
    h ^= key.length;
    h ^= h >>> 16;
    h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
    return h >>> 0;
  }

  public addNode(node: string): void {
    if (this.nodes.has(node)) return;
    this.nodes.add(node);

    for (let i = 0; i < this.virtualReplicas; i++) {
      let position = this.hash(`${node}:replica:${i}`);
      while (this.nodeMap.has(position)) {
        position = (position + 1) >>> 0;
      }

      this.ring.push(position);
      this.nodeMap.set(position, node);
    }
    this.ring.sort((a, b) => a - b);
  }

  public removeNode(node: string): void {
    if (!this.nodes.has(node)) return;
    this.nodes.delete(node);

    for (const [position, mappedNode] of this.nodeMap.entries()) {
      if (mappedNode === node) {
        this.nodeMap.delete(position);
      }
    }
    this.ring = Array.from(this.nodeMap.keys()).sort((a, b) => a - b);
  }

  public getNodes(): string[] {
    return Array.from(this.nodes);
  }

  public getNodeKey(key: string): string {
    if (this.ring.length === 0) return "";
    const position = this.hash(key);
    let low = 0;
    let high = this.ring.length - 1;
    let targetIndex = 0;

    while (low <= high) {
      const mid = (low + high) >>> 1;
      if (this.ring[mid] >= position) {
        targetIndex = mid;
        high = mid - 1;
      } else {
        low = mid + 1;
      }
    }

    if (low > this.ring.length - 1) {
      targetIndex = 0;
    }

    const ringKey = this.ring[targetIndex];
    const node = this.nodeMap.get(ringKey);

    if (!node) {
      const fallbackNode = this.nodeMap.values().next().value;
      if (!fallbackNode) {
        throw new Error("HashRing is corrupted: No active worker nodes found.");
      }
      return fallbackNode;
    }

    return node;
  }
}
