// Keeps every browser test on this machine. Any request that is not for the server under test (or a
// fixture server the test named) is stopped before it leaves the browser, and is written down.
// A test fails if the page tried to reach anything it was not told to expect.
import type { BrowserContext, Request } from '@playwright/test'

export interface BlockedRequest {
  url: string
  method: string
  /** "document" for a page or pop-up navigation, otherwise script, image, fetch, websocket and so on. */
  kind: string
  isNavigation: boolean
}

export class NetworkGuard {
  private allowed = new Set<string>()
  private expected: (string | RegExp)[] = []
  readonly blocked: BlockedRequest[] = []

  constructor(...origins: string[]) {
    for (const o of origins) this.allowOrigin(o)
  }

  /** Lets requests to one more local origin through (a fixture server, for example). */
  allowOrigin(origin: string): void {
    const url = new URL(origin)
    if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost')
      throw new Error(`Only local origins can be allowed, not ${url.origin}.`)
    this.allowed.add(url.origin)
  }

  /**
   * Says that the test expects the page to try this address (following a launcher, for example).
   * The request is still stopped: nothing leaves the machine. It just does not fail the test.
   */
  expectAttempt(url: string | RegExp): void {
    this.expected.push(url)
  }

  private isLocalOnly(url: string): boolean {
    return /^(data|blob|about|javascript):/i.test(url)
  }

  private permitted(url: string): boolean {
    if (this.isLocalOnly(url)) return true
    try {
      return this.allowed.has(new URL(url).origin)
    } catch {
      return false
    }
  }

  async attach(context: BrowserContext): Promise<void> {
    await context.route('**/*', (route) => {
      const request: Request = route.request()
      const url = request.url()
      if (this.permitted(url)) return route.fallback()
      this.blocked.push({
        url,
        method: request.method(),
        kind: request.resourceType(),
        isNavigation: request.isNavigationRequest(),
      })
      return route.abort('blockedbyclient')
    })
    await context.routeWebSocket(/.*/, (ws) => {
      if (this.permitted(ws.url().replace(/^ws/, 'http'))) return void ws.connectToServer()
      this.blocked.push({ url: ws.url(), method: 'GET', kind: 'websocket', isNavigation: false })
      void ws.close({ code: 1008, reason: 'Blocked by the test harness' })
    })
  }

  /** Requests that were stopped and that no test said to expect. */
  unexpected(): BlockedRequest[] {
    return this.blocked.filter(
      (b) => !this.expected.some((e) => (typeof e === 'string' ? b.url === e || b.url === `${e}/` : e.test(b.url))),
    )
  }

  /** Navigations (page or pop-up) that were stopped, in order. */
  navigations(): BlockedRequest[] {
    return this.blocked.filter((b) => b.isNavigation)
  }
}
