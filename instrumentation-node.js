// Parte "Node" do instrumentation: agenda o relatório diário por e-mail e a
// entrega automática de gerações (independente do navegador do cliente).
import { maybeSendDailyReport } from './lib/dailyReport.js';
import { reconcilePending } from './lib/generationSync.js';

export function startSchedulers() {
  if (process.env.DISABLE_DAILY_REPORT !== '1') {
    const tick = () => maybeSendDailyReport().catch((e) => console.error('[dailyReport]', e.message));
    setTimeout(tick, 60 * 1000);
    setInterval(tick, 30 * 60 * 1000);
  }

  // A cada 30 s, confere na Muapi os jobs que ficaram "pending" (aba fechada,
  // celular travado...) e entrega os que já ficaram prontos. Desligar com
  // DISABLE_GENERATION_SYNC=1.
  if (process.env.DISABLE_GENERATION_SYNC !== '1') {
    let running = false;
    const sync = async () => {
      if (running) return;
      running = true;
      try {
        const res = await reconcilePending({ minAgeSec: 20 });
        const acted = res.filter((r) => r.action !== 'aguardando');
        if (acted.length) console.log('[generationSync]', JSON.stringify(acted));
      } catch (e) {
        console.error('[generationSync]', e.message);
      } finally {
        running = false;
      }
    };
    setTimeout(sync, 20 * 1000);
    setInterval(sync, 30 * 1000);
  }
}
