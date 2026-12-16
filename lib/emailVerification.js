import { Resend } from 'resend';
import { emailHtml } from './emailTemplate.js';
import { createEmailVerification, deleteEmailVerification } from './db.js';

// Manda o link de confirmação de e-mail. NUNCA lança erro.
export async function sendVerificationEmail(user) {
  if (!process.env.RESEND_API_KEY) {
    console.warn('[emailVerification] RESEND_API_KEY não configurada — e-mail de confirmação não enviado.');
    return false;
  }
  if (!user?.email) return false;
  let token = null;
  try {
    token = createEmailVerification(user.id);
    const appUrl = process.env.APP_URL || 'https://www.visuia.ai';
    const resend = new Resend(process.env.RESEND_API_KEY);
    const from = process.env.CONTACT_FROM_EMAIL || 'VisuIA <onboarding@resend.dev>';
    const result = await resend.emails.send({
      from,
      to: user.email,
      subject: 'Confirme seu e-mail na VisuIA',
      html: emailHtml({
        badge: 'Confirmação',
        headline: 'Confirme seu e-mail',
        body: 'Para sua segurança, confirmamos o e-mail antes de liberar a assinatura.\nClique no botão abaixo. O link vale por 2 dias.\nSe não foi você, é só ignorar esta mensagem.',
        buttonText: 'Confirmar e-mail',
        buttonLink: `${appUrl}/api/auth/verify-email?token=${token}`,
      }),
    });
    // A Resend devolve o erro (não lança): precisa olhar o resultado.
    if (result?.error) {
      console.error('[emailVerification] a Resend recusou o envio:', JSON.stringify(result.error), '| from:', from);
      deleteEmailVerification(token);
      return false;
    }
    console.log('[emailVerification] enviado para', user.email, 'id', result?.data?.id);
    return true;
  } catch (err) {
    console.error('[emailVerification] falha ao enviar:', err.message);
    if (token) deleteEmailVerification(token);
    return false;
  }
}
