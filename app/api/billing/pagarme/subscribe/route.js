import { NextResponse } from 'next/server';
import { getSessionUser } from '../../../../../lib/auth.js';
import { getPlanById, getSetting } from '../../../../../lib/db.js';
import { getBillingProviderForUser } from '../../../../../lib/billingProvider.js';
import { ensureCustomer, saveCardFromTokenDetailed, createCardSubscription } from '../../../../../lib/pagarmeBilling.js';
import { ensureLocalSubscription } from '../../../../../lib/pagarmeSync.js';
import { guardPayment, noteDecline, rejectIfBlockedCard } from '../../../../../lib/abuse.js';
import { allow, getClientIp } from '../../../../../lib/rateLimit.js';
import { readBuyerData } from '../../../../../lib/pagarmeForm.js';

// Cria a assinatura depois que o navegador gerou o token do cartão
// (nenhum número de cartão passa por aqui).
export async function POST(request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: 'Não autenticado' }, { status: 401 });
  if (getBillingProviderForUser(user) !== 'pagarme') {
    return NextResponse.json({ error: 'Pagamento por esta via não está habilitado' }, { status: 403 });
  }

  // Máx. 4 tentativas por conta e 8 por IP a cada hora (barra teste de cartões).
  if (!allow(`sub-user:${user.id}`, 4, 3600000) || !allow(`sub-ip:${getClientIp(request)}`, 8, 3600000)) {
    return NextResponse.json({ error: 'Muitas tentativas. Tente de novo mais tarde ou fale com suporte@visuia.ai.' }, { status: 429 });
  }

  const blocked = await guardPayment(request, user);
  if (blocked) return blocked;

  const body = await request.json().catch(() => ({}));
  const plan = getPlanById(body.plan);
  if (!plan) return NextResponse.json({ error: 'Plano inválido' }, { status: 400 });
  if (!body.token) return NextResponse.json({ error: 'Cartão não informado' }, { status: 400 });

  const buyer = readBuyerData(body);
  if (buyer.error) return NextResponse.json({ error: buyer.error }, { status: 400 });

  const trialDays = Number(getSetting('trial_days', '7')) || 7;

  try {
    const customer = await ensureCustomer(user, buyer.extra);
    // PAGARME_VERIFY_CARD=1 (Railway) liga a verificação do cartão no cadastro.
    const verify = process.env.PAGARME_VERIFY_CARD === '1';
    let cardId;
    try {
      const card = await saveCardFromTokenDetailed(customer.id, body.token, { verify });
      cardId = card.id;
      if (await rejectIfBlockedCard(customer.id, card)) {
        noteDecline(request, user);
        return NextResponse.json({ error: 'O cartão foi recusado. Confira os dados ou tente outro cartão.' }, { status: 402 });
      }
    } catch (err) {
      if (verify && err.status && err.status < 500) {
        noteDecline(request, user);
        return NextResponse.json(
          { error: 'Não conseguimos validar este cartão. Confira os dados ou use outro cartão de crédito com limite disponível.' },
          { status: 402 }
        );
      }
      throw err;
    }
    const subscription = await createCardSubscription(user, plan, { trialDays, customerId: customer.id, cardId });
    if (['canceled', 'failed'].includes(subscription?.status)) {
      noteDecline(request, user);
      return NextResponse.json({ error: 'O cartão foi recusado. Confira os dados ou tente outro cartão.' }, { status: 402 });
    }
    await ensureLocalSubscription(subscription.id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: `Não foi possível concluir: ${err.message}` }, { status: 502 });
  }
}
