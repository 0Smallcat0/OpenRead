/** Is this address on the reader's own computer? Unreadable counts as not. */
export function isThisMachine(address: string): boolean {
  try {
    const { hostname } = new URL(address);
    return (
      hostname === 'localhost' ||
      hostname === '[::1]' ||
      hostname === '0.0.0.0' ||
      /^127(\.\d{1,3}){3}$/.test(hostname)
    );
  } catch {
    return false;
  }
}
