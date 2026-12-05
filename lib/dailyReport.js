import getDb, { countInvoiceQueue, getRecentFailures, getSetting, setSetting } from './db.js';
import { sendOwnerEmail, escapeHtml } from './ownerAlerts.js';

// Relatório diário para o dono: últimas 24h do negócio.
export function buildDailyReport() {
  const db = getDb();
  const since = "datetime('now','-1 day')";
  const newUsers = db.prepare(`SELECT COUNT(*) n FROM users WHERE created_at >= ${since}`).get().n;
  const totalUsers = db.prepare('SELECT COUNT(*) n FROM users').get().n;
  const newSubs = db.prepare(`SELECT COUNT(*) n FROM subscriptions WHERE created_at >= ${since}`).get().n;
  const subsByStatus = db.prepare('SELECT status, COUNT(*) n FROM subscriptions GROUP BY status').all();
  const trialsEnding = db.prepare(
    `SELECT u.email, s.plan FROM subscriptions s JOIN users u ON u.id = s.user_id
      WHERE s.status = 'trialing' AND s.current_period_end IS NOT NULL
        AND date(s.current_period_end) <= date('now','+1 day')`
  ).all();
  const topups = db.prepare(
    `SELECT COUNT(*) n, COALESCE(SUM(amount),0) total FROM transactions
      WHERE type = 'topup' AND description LIKE 'Recarga via %' AND created_at >= ${since}`
  ).get();
  const gens = db.prepare(
    `SELECT status, COUNT(*) n FROM generations WHERE created_at >= ${since} GROUP BY status`
  ).all();
  const failures = getRecentFailures({ days: 1 });
  const byModel = {};
  for (const f of failures) byModel[f.model] = (byModel[f.model] || 0) + 1;
  const invoices = countInvoiceQueue();
  return { newUsers, totalUsers, newSubs, subsByStatus, trialsEnding, topups, gens, failures, byModel, invoices };
}

export function renderDailyReport(r) {
  const li = (k, v) => `<tr><td style="padding:4px 14px 4px 0;color:#666">${escapeHtml(k)}</td><td><b>${escapeHtml(v)}</b></td></tr>`;
  const genTxt = r.gens.map((g) => `${g.status}: ${g.n}`).join(' · ') || 'nenhuma';
  const subs = r.subsByStatus.map((s) => `${s.status}: ${s.n}`).join(' · ') || '—';
  const models = Object.entries(r.byModel).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([m, n]) => `${m} (${n})`).join(', ') || '—';
  const trials = r.trialsEnding.map((t) => `${t.email} (${t.plan})`).join('<br>') || 'ninguém';
  return `<div style="font-family:Arial,sans-serif;font-size:14px;color:#111">
  <h2 style="margin:0 0 12px">VisuIA — relatório diário</h2>
  <table>
    ${li('Novos cadastros (24h)', r.newUsers)}
    ${li('Total de usuários', r.totalUsers)}
    ${li('Novas assinaturas (24h)', r.newSubs)}
    ${li('Assinaturas por status', subs)}
    ${li('Recargas avulsas (24h)', `${r.topups.n} — ${Number(r.topups.total).toLocaleString('pt-BR')} tokens`)}
    ${li('Gerações (24h)', genTxt)}
    ${li('Falhas de geração (24h)', `${r.failures.length} — modelos: ${models}`)}
    ${li('Notas fiscais pendentes', r.invoices.pending)}
  </table>
  <p style="margin:16px 0 4px"><b>Testes grátis terminando até amanhã (primeira cobrança):</b></p>
  <p style="margin:0">${trials}</p>
  <p style="color:#888;font-size:12px;margin-top:20px">Cobranças recusadas chegam em e-mail separado, na hora, com o código de retorno.</p></div>`;
}

export async function sendDailyReport() {
  const r = buildDailyReport();
  const ok = await sendOwnerEmail(`VisuIA — relatório diário (${new Date().toLocaleDateString('pt-BR')})`, renderDailyReport(r));
  return { ok, report: r };
}

// Envia no máximo uma vez por dia, perto das 8h (horário de Brasília).
export async function maybeSendDailyReport() {
  const brt = new Date(Date.now() - 3 * 3600 * 1000);
  const today = brt.toISOString().slice(0, 10);
  if (brt.getUTCHours() < 8) return;
  if (getSetting('daily_report_last_sent', '') === today) return;
  setSetting('daily_report_last_sent', today);
  await sendDailyReport();
}
