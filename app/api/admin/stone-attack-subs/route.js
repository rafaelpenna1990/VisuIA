import { NextResponse } from 'next/server';
import { isAdminAuthorized } from '../../../../lib/adminAuth.js';
import getDb from '../../../../lib/db.js';
import { pagarmeRequest } from '../../../../lib/pagarme.js';

// Confere DIRETO NA STONE o que o ataque de 15–16/12/2026 criou.
//
// 1) SÓ LISTA (não altera nada), trocando SUA_SENHA:
//    /api/admin/stone-attack-subs?key=SUA_SENHA
// 2) CANCELA na Stone as assinaturas que sobraram da janela:
//    /api/admin/stone-attack-subs?key=SUA_SENHA&cancelar=SIM
//
// Janela (UTC): 15/12 20:00 até 16/12 09:00. Mude com &de=2026-12-15T20:00:00Z&ate=2026-12-16T09:00:00Z
//
// Só cancela assinatura que (a) foi criada na janela, (b) NÃO está cancelada e
// (c) o e-mail do cliente NÃO tem conta no site (as contas do ataque foram
// apagadas; quem ainda tem conta, como cliente real, fica de fora e é listado).
// Também mostra as COBRANÇAS pagas na janela, para saber se há algo a estornar.
async function listAll(path, params, maxPages = 40) {
  const out = [];
  for (let page = 1; page <= maxPages; page++) {
    const qs = new URLSearchParams({ page: String(page), size: '100', ...params });
    const r = await pagarmeRequest('GET', `${path}?${qs}`);
    const data = r?.data || [];
    out.push(...data);
    if (data.length < 100) break;
  }
  return out;
}

export async function GET(request) {
  if (!isAdminAuthorized(request)) {
    return NextResponse.json({ error: 'Não autorizado' }, { status: 401 });
  }
  const sp = request.nextUrl.searchParams;
  const de = sp.get('de') || '2026-12-15T20:00:00Z';
  const ate = sp.get('ate') || '2026-12-16T09:00:00Z';
  const cancelar = sp.get('cancelar') === 'SIM';
  const db = getDb();
  const hasUser = db.prepare('SELECT id FROM users WHERE lower(email) = lower(?)');

  let subs;
  try {
    subs = await listAll('/subscriptions', { created_since: de, created_until: ate });
  } catch (err) {
    return NextResponse.json({ error: `Stone: ${err.status || ''} ${err.message}` }, { status: 502 });
  }

  const porStatus = {};
  const vivas = [];
  for (const s of subs) {
    porStatus[s.status] = (porStatus[s.status] || 0) + 1;
    if (s.status === 'canceled') continue;
    const email = s.customer?.email || null;
    const local = email ? hasUser.get(email) : null;
    vivas.push({ id: s.id, status: s.status, email, criada_em: s.created_at, conta_no_site: local ? local.id : null });
  }
  const aCancelar = vivas.filter((v) => !v.conta_no_site);
  const mantidas = vivas.filter((v) => v.conta_no_site);

  const canceladas = [];
  const falhas = [];
  if (cancelar) {
    for (const v of aCancelar) {
      try {
        await pagarmeRequest('DELETE', `/subscriptions/${v.id}`, { cancel_pending_invoices: true });
        canceladas.push(v.id);
      } catch (err) {
        if (err.status === 404) canceladas.push(v.id);
        else falhas.push({ id: v.id, erro: `${err.status || ''} ${err.message}`.trim() });
      }
    }
  }

  let cobrancas = null;
  try {
    const ch = await listAll('/charges', { created_since: de, created_until: ate });
    const pagas = ch.filter((c) => c.status === 'paid');
    cobrancas = {
      total_na_janela: ch.length,
      pagas: pagas.length,
      valor_pago: pagas.reduce((a, c) => a + (c.paid_amount ?? c.amount ?? 0), 0) / 100,
      lista_pagas: pagas.slice(0, 50).map((c) => ({ id: c.id, valor: (c.paid_amount ?? c.amount) / 100, pago_em: c.paid_at, email: c.customer?.email || null })),
    };
  } catch (err) {
    cobrancas = { erro: `${err.status || ''} ${err.message}`.trim() };
  }

  return NextResponse.json({
    janela: { de, ate },
    modo: cancelar ? 'CANCELOU' : 'SÓ LISTOU (nada foi alterado)',
    assinaturas_na_janela: subs.length,
    por_status: porStatus,
    nao_canceladas: vivas.length,
    a_cancelar: aCancelar.length,
    mantidas_porque_tem_conta_no_site: mantidas,
    canceladas: canceladas.length,
    falhas,
    cobrancas,
    amostra_a_cancelar: aCancelar.slice(0, 15),
  });
}
