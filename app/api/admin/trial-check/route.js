import { NextResponse } from 'next/server';
import { isAdminAuthorized } from '../../../../lib/adminAuth.js';
import getDb, { getSetting } from '../../../../lib/db.js';
import { pagarmeRequest } from '../../../../lib/pagarme.js';

// Só LEITURA. Abra no navegador:
//   /api/admin/trial-check?key=<ADMIN_SECRET>
// Para cada assinatura que o site ainda mostra como "em teste" e cuja primeira
// cobrança já venceu, pergunta à Stone qual é o status real da assinatura e o
// resultado das cobranças (com o código de retorno das recusadas).
// Não altera nada no banco nem na Stone.
async function check(sub) {
  const out = {
    email: sub.email,
    plano: sub.plan,
    criada_em: sub.created_at,
    id_stone: sub.stripe_subscription_id,
  };
  try {
    const s = await pagarmeRequest('GET', `/subscriptions/${sub.stripe_subscription_id}`);
    out.status_stone = s.status;
    out.proxima_cobranca = s.next_billing_at || null;
    out.ciclo_atual = s.current_cycle?.status || null;
    const inv = await pagarmeRequest(
      'GET',
      `/invoices?subscription_id=${encodeURIComponent(sub.stripe_subscription_id)}&size=10`
    );
    // A lista de faturas não traz o código do banco: busca cada cobrança.
    out.faturas = await Promise.all(
      (inv?.data || []).map(async (i) => {
        let c = i.charge || {};
        if (c.id) {
          try { c = await pagarmeRequest('GET', `/charges/${c.id}`); } catch { /* usa o resumo */ }
        }
        const t = c.last_transaction || {};
        return {
          status_fatura: i.status,
          valor: i.amount != null ? i.amount / 100 : null,
          id_cobranca: c.id || null,
          status_cobranca: c.status || null,
          codigo_retorno: t.acquirer_return_code ?? null,
          mensagem: t.acquirer_message || t.gateway_response?.errors?.[0]?.message || null,
          resposta_gateway: t.gateway_response?.code ?? null,
          cartao: t.card ? `${t.card.brand || ''} ${t.card.first_six_digits || ''}••${t.card.last_four_digits || ''}` : null,
          data: c.created_at || i.created_at || null,
        };
      })
    );
  } catch (err) {
    out.erro = err.message;
  }
  return out;
}

export async function GET(request) {
  if (!isAdminAuthorized(request)) return NextResponse.json({ error: 'Não autorizado' }, { status: 401 });

  const trialDays = Number(getSetting('trial_days', '7')) || 7;
  const limit = Date.now() - trialDays * 86400000;
  // Consulta própria: getAllSubscribers() não devolve o id da assinatura na Stone.
  const all = getDb().prepare(`
    SELECT s.stripe_subscription_id, u.email, s.plan, s.status, s.provider,
           s.first_charge_done, s.created_at
    FROM subscriptions s JOIN users u ON u.id = s.user_id
    ORDER BY s.created_at DESC
  `).all();
  const subs = all.filter(
    (s) =>
      s.status === 'trialing' &&
      s.provider === 'pagarme' &&
      !s.first_charge_done &&
      new Date(String(s.created_at).replace(' ', 'T') + 'Z').getTime() <= limit
  );

  const rows = [];
  for (let i = 0; i < subs.length; i += 5) {
    rows.push(...(await Promise.all(subs.slice(i, i + 5).map(check))));
  }

  const resumo = {};
  for (const r of rows) {
    const k = r.erro ? 'erro_consulta' : `${r.status_stone}`;
    resumo[k] = (resumo[k] || 0) + 1;
  }
  const codigos = {};
  for (const r of rows)
    for (const f of r.faturas || [])
      if (f.codigo_retorno != null) codigos[f.codigo_retorno] = (codigos[f.codigo_retorno] || 0) + 1;

  return NextResponse.json({
    total_verificadas: rows.length,
    ignoradas_nao_stone: all.filter((s) => s.status === 'trialing' && s.provider !== 'pagarme').length,
    resumo_status_stone: resumo,
    codigos_de_retorno: codigos,
    assinaturas: rows,
  });
}
