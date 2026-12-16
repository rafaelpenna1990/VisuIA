import { Resend } from 'resend';
import { emailHtml } from './emailTemplate.js';
import { createEmailVerification } from './db.js';

// Manda o link de confirmação de e-mail. NUNCA lança erro.
export async function sendVerificationEmail(user) {
  if (!process.env.RESEND_API_KEY) {
    console.warn('[emailVerification] RESEND_API_KEY não configurada — e-mail de confirmação não enviado.');
    return false;
  }
  if (!user?.email) return false;
  try {
    const token = createEmailVerification(user.id);
    const appUrl = process.env.APP_URL || 'https://www.visuia.ai';
    const resend = new Resend(process.env.RESEND_API_KEY);
    const from = process.env.CONTACT_FROM_EMAIL || 'VisuIA <onboarding@resend.dev>';
    await resend.emails.send({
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
    return true;
  } catch (err) {
    console.error('[emailVerification] falha ao enviar:', err.message);
    return false;
  }
}
