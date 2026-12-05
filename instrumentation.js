// Roda uma vez quando o servidor Next sobe (Railway).
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { startSchedulers } = await import('./instrumentation-node.js');
    startSchedulers();
  }
}
