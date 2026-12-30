// Runs each indicator in its own worker instead of all of them in one.
//
// The official PineWorkerEngine keeps ONE worker per language, so with three or four
// indicators on the chart every symbol change ran them one after another on a single CPU
// core: the last one could take 5–10 s to appear. This wrapper keeps a small pool of
// engines (each with its own sandboxed worker) and gives every indicator instance its own
// engine, so the scripts run in parallel on the device's cores.
//
// The wrapper only routes calls: prepare/execute are the engine's own, unmodified.
import type { PineWorkerEngine } from '@luxalgo/vela-pinets';

type Engine = PineWorkerEngine;
type Prepared = Awaited<ReturnType<Engine['prepare']>>;

export function poolSize(): number {
    const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 2 : 2;
    return Math.max(2, Math.min(4, cores - 1));
}

export class PooledEngine {
    readonly language: string;
    readonly capabilities: Engine['capabilities'];
    private readonly engines: Engine[] = [];
    private readonly byInstance = new Map<string, Engine>();
    private readonly byPrepared = new WeakMap<object, Engine>();
    private next = 0;

    constructor(private readonly make: () => Engine, private readonly size = poolSize()) {
        const first = make();
        this.engines.push(first);
        this.language = first.language;
        this.capabilities = first.capabilities;
    }

    /** Workers start lazily: a chart with one indicator keeps one worker. */
    private engineAt(i: number): Engine {
        while (this.engines.length <= i) this.engines.push(this.make());
        return this.engines[i];
    }

    private pick(instanceId: string): Engine {
        const known = this.byInstance.get(instanceId);
        if (known) return known;
        const engine = this.engineAt(this.next % this.size);
        this.next += 1;
        this.byInstance.set(instanceId, engine);
        return engine;
    }

    async prepare(source: string, instanceId: string): Promise<Prepared> {
        const engine = this.pick(instanceId);
        const prepared = await engine.prepare(source, instanceId);
        if (prepared && typeof prepared === 'object') this.byPrepared.set(prepared, engine);
        return prepared;
    }

    execute(...args: Parameters<Engine['execute']>): ReturnType<Engine['execute']> {
        const [req] = args;
        const token = (req.prepared as { token?: { instanceId?: string } }).token;
        const engine =
            this.byPrepared.get(req.prepared as object) ??
            (token?.instanceId ? this.pick(token.instanceId) : this.engines[0]);
        return engine.execute(...args);
    }

    terminate(): void {
        for (const e of this.engines) (e as { terminate?: () => void }).terminate?.();
    }
}
