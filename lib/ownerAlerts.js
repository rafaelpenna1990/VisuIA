import { Resend } from 'resend';

// Avisos para o DONO do site (Rafael), por e-mail via Resend.
// Destino: ADMIN_ALERT_EMAIL (Railway) ou, se não existir, o padrão abaixo.
// NUNCA lança erro: um aviso que falha não pode derrubar o webhook.
const DEFAULT_OWNER_EMAIL = 'rafaelpenna1990@gmail.com';

export function ownerEmail() {
  return process.env.ADMIN_ALERT_EMAIL || DEFAULT_OWNER_EMAIL;
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

export async function sendOwnerEmail(subject, html) {
  if (!process.env.RESEND_API_KEY) {
    console.warn('[ownerAlerts] RESEND_API_KEY não configurada — aviso não enviado:', subject);
    return false;
  }
  try {
    const resend = new Resend(process.env.RESEND_API_KEY);
    const from = process.env.CONTACT_FROM_EMAIL || 'VisuIA <onboarding@resend.dev>';
    await resend.emails.send({ from, to: ownerEmail(), subject, html });
    return true;
  } catch (err) {
    console.error('[ownerAlerts] falha ao enviar aviso:', err.message);
    return false;
  }
}

const brl = (cents) => (Number(cents || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

// Avisa o dono de uma cobrança recusada, com o código de retorno da Stone.
export async function alertChargeDeclined({ charge, user, isSubscription }) {
  try {
    const tx = charge?.last_transaction || {};
    const card = tx.card || {};
    const code = tx.acquirer_return_code ?? tx.gateway_response?.code ?? '—';
    const msg = tx.acquirer_message || tx.gateway_response?.errors?.[0]?.message || '—';
    const rows = [
      ['Tipo', isSubscription ? 'Assinatura (cobrança recorrente)' : 'Compra avulsa'],
      ['Cliente', user?.email || charge?.customer?.email || '—'],
      ['Valor', brl(charge?.amount)],
      ['Código de retorno', String(code)],
      ['Mensagem do banco', msg],
      ['Cartão', `${card.brand || '—'} ${card.first_six_digits ? card.first_six_digits + '••' : ''}••${card.last_four_digits || '----'}`],
      ['Parcelas', tx.installments ?? '—'],
      ['ID da cobrança', charge?.id || '—'],
      ['Assinatura', charge?.invoice?.subscriptionId || '—'],
    ];
    const table = rows
      .map(([k, v]) => `<tr><td style="padding:6px 12px 6px 0;color:#888">${escapeHtml(k)}</td><td style="padding:6px 0"><b>${escapeHtml(v)}</b></td></tr>`)
      .join('');
    const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#111"><h2 style="margin:0 0 12px">Cobrança recusada</h2><table>${table}</table>
      <p style="color:#888;font-size:12px">Códigos comuns: 51 = sem limite/saldo · 46 = conta encerrada · 05 = recusa genérica do banco.</p></div>`;
    await sendOwnerEmail(`Cobrança recusada (cód. ${code}) — ${brl(charge?.amount)}`, html);
  } catch (err) {
    console.error('[ownerAlerts] alertChargeDeclined:', err.message);
  }
}
