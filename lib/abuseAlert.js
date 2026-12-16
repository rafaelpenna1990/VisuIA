import { countUsersSince, countCardFailuresSince, getSetting, setSetting } from './db.js';
import { sendOwnerEmail } from './ownerAlerts.js';

// Avisa o dono por e-mail quando algo parece ataque: muitos cadastros ou muitos
// cartões recusados na última hora. No máximo 1 aviso a cada 3 horas.
// Limites ajustáveis no Railway: SIGNUP_ALERT_THRESHOLD (padrão 40 cadastros/h)
// e DECLINE_ALERT_THRESHOLD (padrão 15 recusas/h).
export async function maybeSendAbuseAlert() {
  const signups = countUsersSince(60);
  const declines = countCardFailuresSince(60);
  const sMax = Number(process.env.SIGNUP_ALERT_THRESHOLD || 40);
  const dMax = Number(process.env.DECLINE_ALERT_THRESHOLD || 15);
  if (signups <= sMax && declines <= dMax) return false;

  const last = Number(getSetting('abuse_alert_last_ms', '0')) || 0;
  if (Date.now() - last < 3 * 3600 * 1000) return false;
  setSetting('abuse_alert_last_ms', String(Date.now()));

  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#111">
    <h2 style="margin:0 0 12px">Possível ataque no site</h2>
    <p>Na última hora: <b>${signups}</b> cadastros novos (limite ${sMax}) e <b>${declines}</b> cartões recusados (limite ${dMax}).</p>
    <p>Confira o painel da Stone e, se for ataque, bloqueie o IP em /api/admin/blocklist.</p></div>`;
  await sendOwnerEmail(`ALERTA: ${signups} cadastros e ${declines} recusas na última hora`, html);
  return true;
}
