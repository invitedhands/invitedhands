/** The suite could not be run at all. Different from a suite that ran and failed. */
export class SandboxError extends Error {
  readonly code: 'unavailable' | 'unsupported_project' | 'dependencies' | 'engine' | 'no_time' | 'cancelled';
  constructor(code: SandboxError['code'], message: string) {
    super(message);
    this.code = code;
  }
}
