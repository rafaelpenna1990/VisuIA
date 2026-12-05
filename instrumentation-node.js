// Parte "Node" do instrumentation: agenda o relatório diário por e-mail.
import { maybeSendDailyReport } from './lib/dailyReport.js';

export function startSchedulers() {
  if (process.env.DISABLE_DAILY_REPORT === '1') return;
  const tick = () => maybeSendDailyReport().catch((e) => console.error('[dailyReport]', e.message));
  setTimeout(tick, 60 * 1000);
  setInterval(tick, 30 * 60 * 1000);
}
