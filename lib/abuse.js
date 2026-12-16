import { NextResponse } from 'next/server';
import { getClientIp } from './rateLimit.js';
import {
  isIpBlocked, blockIp, recordCardFailure, isCardBlocked, recentVerificationCount,
} from './db.js';
import { sendVerificationEmail } from './emailVerification.js';
import { pagarmeRequest } from './pagarme.js';

// Barreira antes de qualquer pagamento: IP banido e e-mail não confirmado.
// Devolve uma NextResponse para ser retornada pela rota, ou null se pode seguir.
export async function guardPayment(request, user) {
  const ip = getClientIp(request);
  if (isIpBlocked(ip)) {
    return NextResponse.json(
      { error: 'Não foi possível concluir agora. Se precisar, fale com suporte@visuia.ai.' },
      { status: 403 }
    );
  }
  if (!user.email_verified) {
    if (recentVerificationCount(user.id, 10) === 0) await sendVerificationEmail(user);
    return NextResponse.json(
      {
        error: `Para sua segurança, confirme seu e-mail antes de assinar. Enviamos um link para ${user.email}. Depois de confirmar, volte aqui e tente de novo (confira também o spam).`,
        code: 'EMAIL_NOT_VERIFIED',
      },
      { status: 403 }
    );
  }
  return null;
}

// Cartão recusado: conta contra o IP; 5 na mesma hora banem o IP por 12 horas.
export function noteDecline(request, user) {
  const ip = getClientIp(request);
  const n = recordCardFailure(ip, user?.id);
  if (n >= 5 && ip && ip !== 'desconhecido') {
    blockIp(ip, 12, `${n} cartões recusados em 1 hora (automático)`);
    console.warn(`[abuse] IP ${ip} bloqueado por 12h (${n} cartões recusados em 1 h)`);
  }
}

// Confere se o cartão recém-cadastrado está na lista de bloqueados. Se estiver,
// apaga o cartão da Stone e devolve true.
export async function rejectIfBlockedCard(customerId, card) {
  if (!card || !isCardBlocked(card.first_six_digits, card.last_four_digits)) return false;
  try {
    await pagarmeRequest('DELETE', `/customers/${customerId}/cards/${card.id}`);
  } catch (err) {
    console.error('[abuse] não consegui apagar o cartão bloqueado:', err.message);
  }
  console.warn(`[abuse] cartão bloqueado recusado: ${card.first_six_digits}-${card.last_four_digits}`);
  return true;
}
