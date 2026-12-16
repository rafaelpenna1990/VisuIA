import { consumeEmailVerification } from '../../../../lib/db.js';
import { createSessionToken, setSessionCookie } from '../../../../lib/auth.js';
import { sendWelcomeEmail } from '../../../../lib/welcomeEmail.js';

// Link do e-mail de confirmação: /api/auth/verify-email?token=...
export async function GET(request) {
  const token = request.nextUrl.searchParams.get('token');
  const user = consumeEmailVerification(token);
  if (user) {
    await setSessionCookie(createSessionToken(user.id));
    sendWelcomeEmail(user);
  }
  const appUrl = process.env.APP_URL || 'https://www.visuia.ai';
  const title = user ? 'E-mail confirmado!' : 'Link inválido ou vencido';
  const msg = user
    ? 'Tudo certo, sua conta está ativa e você já está logado. É só entrar no site e começar a criar.'
    : 'Este link não vale mais. Volte ao site, tente assinar de novo e pediremos um novo link.';
  const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head>
<body style="margin:0;background:#000;color:#fff;font-family:Arial,Helvetica,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px">
<div style="max-width:420px;text-align:center"><h1 style="margin:0 0 12px">${title}</h1><p style="color:rgba(255,255,255,.6);line-height:1.6">${msg}</p>
<a href="${appUrl}${user ? '/studio' : ''}" style="display:inline-block;margin-top:16px;background:#FC6305;color:#000;font-weight:800;text-decoration:none;padding:14px 32px;border-radius:14px">Começar a criar</a></div></body></html>`;
  return new Response(html, { status: user ? 200 : 400, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}
