/** Whether Stripe will accept this as a business website: https, on a real domain. */
export function isPublicUrl(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return (
      protocol === 'https:' &&
      hostname.includes('.') &&
      !/^(\d+\.){3}\d+$/.test(hostname) &&
      !/\.(local|localhost|test|example|internal)$/.test(hostname)
    );
  } catch {
    return false;
  }
}
