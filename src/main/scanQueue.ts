/**
 * Background scans of one kind (duplicates, disk usage). One runs at a time and
 * the rest wait their turn; leaving a page never stops one. Asking for a drive
 * that is already running or waiting joins that run instead of starting another.
 */
export type Cancelled = { cancelled: true }

export interface ScanJob<R> {
  done: Promise<R | Cancelled>
  stop: () => void
}

export class ScanQueue<R> {
  private runs = new Map<string, Promise<R | Cancelled>>()
  private cancelled = new Set<string>()
  private current: { key: string; stop: () => void } | null = null
  private tail: Promise<unknown> = Promise.resolve()
  /** The latest progress of each running scan, so a page opened mid-scan can show it. */
  readonly progress = new Map<string, unknown>()

  private start: (key: string, onProgress: (p: unknown) => void) => ScanJob<R>
  private onProgress: (key: string, p: unknown) => void

  constructor(
    start: (key: string, onProgress: (p: unknown) => void) => ScanJob<R>,
    onProgress: (key: string, p: unknown) => void = () => {}
  ) {
    this.start = start
    this.onProgress = onProgress
  }

  run(key: string): Promise<R | Cancelled> {
    const existing = this.runs.get(key)
    if (existing) return existing
    this.cancelled.delete(key)
    const p = this.tail
      .then(async (): Promise<R | Cancelled> => {
        if (this.cancelled.has(key)) return { cancelled: true }
        const job = this.start(key, (pr) => {
          this.progress.set(key, pr)
          this.onProgress(key, pr)
        })
        this.current = { key, stop: job.stop }
        try {
          return await job.done
        } finally {
          this.current = null
          this.progress.delete(key)
        }
      })
      .finally(() => this.runs.delete(key))
    this.tail = p.catch(() => {})
    this.runs.set(key, p)
    return p
  }

  /** Running or waiting its turn. */
  has(key: string): boolean {
    return this.runs.has(key)
  }

  cancel(key: string): void {
    if (!this.runs.has(key)) return
    this.cancelled.add(key)
    if (this.current?.key === key) this.current.stop()
  }
}
