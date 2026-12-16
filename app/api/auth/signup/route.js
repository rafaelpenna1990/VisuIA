import { NextResponse } from 'next/server';
import { getUserByEmail, createUser } from '../../../../lib/db.js';
import { hashPassword } from '../../../../lib/auth.js';
import { sendVerificationEmail } from '../../../../lib/emailVerification.js';
import { allow, getClientIp } from '../../../../lib/rateLimit.js';
import { isIpBlocked } from '../../../../lib/db.js';

export async function POST(request) {
  if (isIpBlocked(getClientIp(request))) {
    return NextResponse.json({ error: 'Não foi possível criar a conta agora.' }, { status: 403 });
  }
  // Máx. 5 cadastros por hora por IP (barra criação de contas em massa).
  if (!allow(`signup:${getClientIp(request)}`, 5, 3600000)) {
    return NextResponse.json({ error: 'Muitas tentativas. Tente de novo mais tarde.' }, { status: 429 });
  }
  const { email, password } = await request.json();

  if (!email || !password || password.length < 8) {
    return NextResponse.json(
      { error: 'E-mail obrigatório e senha com pelo menos 8 caracteres' },
      { status: 400 }
    );
  }

  if (getUserByEmail(email)) {
    return NextResponse.json({ error: 'Já existe uma conta com esse e-mail' }, { status: 409 });
  }

  const passwordHash = await hashPassword(password);
  const user = createUser(email, passwordHash);

  // A conta só vira utilizável depois que a pessoa clica no link enviado por
  // e-mail (sem sessão aberta aqui). O boas-vindas sai quando ela confirmar.
  const sent = await sendVerificationEmail(user);
  if (!sent) {
    return NextResponse.json(
      { error: 'Sua conta foi criada, mas não conseguimos enviar o e-mail de confirmação agora. Tente entrar em alguns minutos que enviamos o link de novo.' },
      { status: 502 }
    );
  }

  return NextResponse.json({ pendingVerification: true, email: user.email });
}
