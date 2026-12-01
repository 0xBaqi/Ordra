// Node stand-in so src/index.ts (which re-exports the Durable Object) can be imported in tests.
export class DurableObject {
  constructor(public ctx: unknown, public env: unknown) {}
}
