import { NextResponse } from 'next/server';
import { getUserByEmail, createUser } from '../../../../lib/db.js';
import { hashPassword, createSessionToken, setSessionCookie } from '../../../../lib/auth.js';
import { sendWelcomeEmail } from '../../../../lib/welcomeEmail.js';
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

  const token = createSessionToken(user.id);
  await setSessionCookie(token);

  // Não espera o e-mail terminar de enviar — o cadastro já foi concluído
  // com sucesso (conta criada, sessão aberta), então a resposta não deve
  // ficar lenta nem falhar por causa do envio de e-mail. sendWelcomeEmail
  // nunca lança erro, só registra no console se algo der errado.
  sendWelcomeEmail(user);

  return NextResponse.json({
    user: { id: user.id, email: user.email, credits_balance: user.credits_balance },
  });
}
