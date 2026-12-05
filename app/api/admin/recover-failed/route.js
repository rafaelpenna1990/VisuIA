import { NextResponse } from 'next/server';
import { Resend } from 'resend';
import { isAdminAuthorized } from '../../../../lib/adminAuth.js';
import getDb, { getPlanById, getSetting, setSetting } from '../../../../lib/db.js';
import { emailHtml } from '../../../../lib/emailTemplate.js';

// E-mail de recuperação para quem ficou "em teste" na Stone com a primeira
// cobrança recusada. Abra no navegador:
//   /api/admin/recover-failed?key=<ADMIN_SECRET>                  -> só lista (nada é enviado)
//   /api/admin/recover-failed?key=...&test=SEU@EMAIL              -> manda UM e-mail de exemplo só para você
//   /api/admin/recover-failed?key=...&send=1                      -> envia para todos da lista
// Cada pessoa recebe no máximo 1 e-mail (fica registrado). Para reenviar: &again=1.

function pending() {
  const trialDays = Number(getSetting('trial_days', '7')) || 7;
  const rows = getDb().prepare(`
    SELECT s.user_id, u.email, s.plan, s.created_at
    FROM subscriptions s JOIN users u ON u.id = s.user_id
    WHERE s.status = 'trialing' AND s.provider = 'pagarme'
      AND COALESCE(s.first_charge_done, 0) = 0
      AND datetime(s.created_at, ?) <= datetime('now')
    ORDER BY s.created_at DESC
  `).all(`+${trialDays} days`);
  const seen = new Set();
  const out = [];
  for (const r of rows) {
    if (seen.has(r.user_id)) continue; // uma pessoa com várias tentativas recebe um só e-mail
    seen.add(r.user_id);
    out.push({ ...r, plan_name: getPlanById(r.plan)?.name || r.plan });
  }
  return out;
}

function buildEmail(planName) {
  const appUrl = process.env.APP_URL || 'https://www.visuia.ai';
  return {
    subject: 'Seu teste na VisuIA terminou — atualize o cartão',
    html: emailHtml({
      badge: 'Pagamento não aprovado',
      headline: 'Não conseguimos cobrar seu plano',
      body:
        `Seu período de teste do plano ${planName} terminou, mas o banco não aprovou a primeira cobrança.\n` +
        'Isso costuma acontecer com cartão de débito, cartão virtual ou quando não há limite disponível na hora.\n' +
        'Para continuar usando, troque o cartão por um cartão de crédito com limite. A cobrança é refeita na hora e seus VisuTokens entram em seguida.',
      buttonText: 'Atualizar cartão',
      buttonLink: `${appUrl}/conta?tab=assinatura`,
    }),
  };
}

async function sendTo(resend, to, planName) {
  const from = process.env.CONTACT_FROM_EMAIL || 'VisuIA <onboarding@resend.dev>';
  const { subject, html } = buildEmail(planName);
  await resend.emails.send({ from, to, subject, html });
}

export async function GET(request) {
  if (!isAdminAuthorized(request)) return NextResponse.json({ error: 'Não autorizado' }, { status: 401 });
  const q = request.nextUrl.searchParams;
  const list = pending().map((r) => ({
    ...r,
    ja_enviado: getSetting(`recovery_email_sent_${r.user_id}`, '') !== '',
  }));

  const test = q.get('test');
  const send = q.get('send') === '1';
  if (!test && !send) {
    return NextResponse.json({ total: list.length, a_enviar: list.filter((r) => !r.ja_enviado).length, lista: list });
  }
  if (!process.env.RESEND_API_KEY) return NextResponse.json({ error: 'RESEND_API_KEY não configurada' }, { status: 500 });
  const resend = new Resend(process.env.RESEND_API_KEY);

  if (test) {
    await sendTo(resend, test, list[0]?.plan_name || 'Básico');
    return NextResponse.json({ enviado_teste_para: test });
  }

  const again = q.get('again') === '1';
  const results = [];
  for (const r of list) {
    if (r.ja_enviado && !again) { results.push({ email: r.email, status: 'pulado (já enviado)' }); continue; }
    try {
      await sendTo(resend, r.email, r.plan_name);
      setSetting(`recovery_email_sent_${r.user_id}`, new Date().toISOString());
      results.push({ email: r.email, status: 'enviado' });
    } catch (err) {
      results.push({ email: r.email, status: `erro: ${err.message}` });
    }
  }
  return NextResponse.json({ total: list.length, resultados: results });
}
