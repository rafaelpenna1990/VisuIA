import { NextResponse } from 'next/server';
import { isAdminAuthorized } from '../../../../lib/adminAuth.js';
import getDb, { getUserByEmail, getSetting, listGenerationsForUser } from '../../../../lib/db.js';
import { pagarmeRequest } from '../../../../lib/pagarme.js';

// Só LEITURA. Abra no navegador (troque SUA_SENHA e os IDs "ch_..." da coluna
// "ITK" da planilha de chargeback da Stone; vários IDs separados por vírgula):
//   /api/admin/chargeback-evidence?key=SUA_SENHA&charge=ch_AAA,ch_BBB
// Para cada cobrança contestada, busca na Stone quem é o cliente e o cartão e,
// no banco do site, as provas de USO: cadastro, assinaturas, pagamentos,
// gerações feitas e e-mails enviados. Não altera nada.
function mask(s, keep = 4) {
  if (!s) return null;
  const t = String(s).replace(/\D/g, '');
  return t.length > keep ? `${'*'.repeat(t.length - keep)}${t.slice(-keep)}` : t;
}

async function evidence(chargeId) {
  const out = { cobranca: chargeId };
  let charge;
  try {
    charge = await pagarmeRequest('GET', `/charges/${encodeURIComponent(chargeId)}`);
  } catch (err) {
    return { ...out, erro_stone: `${err.status || ''} ${err.message}`.trim() };
  }
  const t = charge.last_transaction || {};
  const c = charge.customer || {};
  out.stone = {
    status: charge.status,
    valor: charge.amount != null ? charge.amount / 100 : null,
    criada_em: charge.created_at,
    pago_em: charge.paid_at || null,
    codigo_autorizacao: t.acquirer_auth_code || null,
    codigo_retorno: t.acquirer_return_code || null,
    nsu: t.acquirer_nsu || null,
    tid: t.acquirer_tid || null,
    parcelas: t.installments || null,
    cartao: t.card
      ? {
          bandeira: t.card.brand,
          primeiros6: t.card.first_six_digits,
          ultimos4: t.card.last_four_digits,
          titular: t.card.holder_name,
          cartao_cadastrado_em: t.card.created_at,
        }
      : null,
    cliente: {
      id: c.id,
      nome: c.name,
      email: c.email,
      cpf_final: mask(c.document),
      cliente_desde: c.created_at,
      telefones: c.phones || null,
    },
    fatura: charge.invoice?.id || null,
    assinatura: charge.invoice?.subscriptionId || charge.invoice?.subscription_id || null,
  };

  // Lado do site: acha o usuário pelo e-mail da Stone.
  const user = c.email ? getUserByEmail(String(c.email).toLowerCase()) || getUserByEmail(c.email) : null;
  if (!user) {
    out.site = { encontrado: false, aviso: 'Nenhum usuário do site com o e-mail que a Stone tem para este cliente.' };
    return out;
  }
  const db = getDb();
  const subs = db
    .prepare('SELECT stripe_subscription_id, plan, status, provider, first_charge_done, created_at, updated_at FROM subscriptions WHERE user_id = ? ORDER BY created_at')
    .all(user.id);
  const txs = db
    .prepare('SELECT type, amount, description, created_at FROM transactions WHERE user_id = ? ORDER BY created_at')
    .all(user.id);
  const gens = listGenerationsForUser(user.id, 500) || [];
  const porStatus = {};
  const porModelo = {};
  for (const g of gens) {
    porStatus[g.status] = (porStatus[g.status] || 0) + 1;
    porModelo[g.model] = (porModelo[g.model] || 0) + 1;
  }
  const datas = gens.map((g) => g.created_at).sort();
  out.site = {
    encontrado: true,
    usuario: { id: user.id, email: user.email, cadastro_em: user.created_at, saldo_atual: user.credits_balance },
    assinaturas: subs,
    movimentos_de_creditos: txs,
    geracoes: {
      total: gens.length,
      primeira: datas[0] || null,
      ultima: datas[datas.length - 1] || null,
      por_status: porStatus,
      por_modelo: porModelo,
      ultimas_10: gens.slice(0, 10).map((g) => ({ quando: g.created_at, modelo: g.model, tipo: g.kind, status: g.status, tem_arquivo: !!g.output_url })),
    },
    email_recuperacao_enviado: getSetting(`recovery_email_sent_${user.id}`, null),
  };
  return out;
}

export async function GET(request) {
  if (!isAdminAuthorized(request)) {
    return NextResponse.json({ error: 'Não autorizado' }, { status: 401 });
  }
  const raw = new URL(request.url).searchParams.get('charge') || '';
  const ids = raw.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 10);
  if (!ids.length) {
    return NextResponse.json({ error: 'Passe ?charge=ch_xxx (vários separados por vírgula)' }, { status: 400 });
  }
  const resultados = [];
  for (const id of ids) resultados.push(await evidence(id));
  return NextResponse.json({ resultados });
}
