/** What somebody typed into a form. */
export class Fields extends URLSearchParams {
  /** Browsers send Windows line ends. Without the field, it is empty. */
  text(name: string): string {
    return (this.get(name) ?? '').replaceAll('\r\n', '\n').trim();
  }
}
