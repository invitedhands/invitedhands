/** The few Workers runtime types used here. The full package would replace the DOM types of the other packages. */
declare module 'cloudflare:workers' {
  export abstract class DurableObject<Env = unknown> {
    protected readonly ctx: import('./driver.ts').ObjectState;
    protected readonly env: Env;
    constructor(ctx: import('./driver.ts').ObjectState, env: Env);
  }
}
