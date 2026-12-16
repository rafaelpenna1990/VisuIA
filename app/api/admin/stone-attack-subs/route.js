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
// (c) o e-mail do cliente NÃO tem conta no site; busca TODAS as ativas/futuras, sem filtro de data (as contas do ataque foram
// apagadas; quem ainda tem conta, como cliente real, fica de fora e é listado).
// Também mostra as COBRANÇAS pagas na janela, para saber se há algo a estornar.
async function listAll(path, params, maxPages = 300) {
  // A Stone pode devolver páginas menores que o "size" pedido (ex.: 30), então
  // não dá para parar quando a página vem "curta": segue até vir vazia ou até
  // alcançar o total informado em paging.total.
  const out = [];
  const seen = new Set();
  let total = null;
  for (let page = 1; page <= maxPages; page++) {
    const qs = new URLSearchParams({ page: String(page), size: '100', ...params });
    const r = await pagarmeRequest('GET', `${path}?${qs}`);
    const data = r?.data || [];
    if (r?.paging?.total != null) total = r.paging.total;
    let novos = 0;
    for (const d of data) {
      if (!seen.has(d.id)) {
        seen.add(d.id);
        out.push(d);
        novos++;
      }
    }
    if (!data.length || !novos) break;
    if (total != null && out.length >= total) break;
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

  // Busca TODAS as assinaturas ainda vivas (sem filtro de data, que não foi
  // confiável): ativas, futuras (período grátis) e qualquer outra que não seja
  // cancelada/falha. Depois decide pelo padrão do ataque.
  let subs = [];
  const seenSub = new Set();
  try {
    for (const st of ['active', 'future']) {
      for (const x of await listAll('/subscriptions', { status: st })) {
        if (!seenSub.has(x.id)) {
          seenSub.add(x.id);
          subs.push(x);
        }
      }
    }
  } catch (err) {
    return NextResponse.json({ error: `Stone: ${err.status || ''} ${err.message}` }, { status: 502 });
  }

  const padraoAtaque = /^\d{8,10}@gmail\.com$/i;
  const inicio = Date.parse(de);
  const fim = Date.parse(ate);
  const porStatus = {};
  const vivas = [];
  for (const s of subs) {
    porStatus[s.status] = (porStatus[s.status] || 0) + 1;
    const email = s.customer?.email || null;
    const t = Date.parse(s.created_at);
    const naJanela = t >= inicio && t < fim;
    const suspeita = naJanela || (email && padraoAtaque.test(email));
    const local = email ? hasUser.get(email) : null;
    vivas.push({
      id: s.id,
      status: s.status,
      email,
      criada_em: s.created_at,
      conta_no_site: local ? local.id : null,
      suspeita,
    });
  }
  const aCancelar = vivas.filter((v) => v.suspeita && !v.conta_no_site);
  const mantidas = vivas.filter((v) => !v.suspeita || v.conta_no_site);

  // Cancelamento por ID, para casos pontuais (ex.: &cancelar=SIM&ids=sub_AAA,sub_BBB).
  // Só aceita IDs que estejam vivos na Stone (conferidos na lista acima).
  const ids = (sp.get('ids') || '').split(',').map((x) => x.trim()).filter(Boolean);
  const porId = vivas.filter((v) => ids.includes(v.id));
  const alvo = ids.length ? porId : aCancelar;
  const idsNaoEncontrados = ids.filter((i) => !vivas.some((v) => v.id === i));
  const canceladas = [];
  const falhas = [];
  if (cancelar) {
    const updLocal = db.prepare("UPDATE subscriptions SET status = 'canceled', updated_at = datetime('now') WHERE stripe_subscription_id = ?");
    for (const v of alvo) {
      try {
        await pagarmeRequest('DELETE', `/subscriptions/${v.id}`, { cancel_pending_invoices: true });
        updLocal.run(v.id);
        canceladas.push(v.id);
      } catch (err) {
        if (err.status === 404) { updLocal.run(v.id); canceladas.push(v.id); }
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
    aviso: 'A lista agora percorre todas as páginas da Stone.',
    por_status: porStatus,
    nao_canceladas: vivas.length,
    a_cancelar: aCancelar.length,
    mantidas_fora_do_padrao_ou_com_conta_no_site: mantidas.slice(0, 100),
    total_mantidas: mantidas.length,
    ids_pedidos: ids,
    ids_nao_encontrados_vivos: idsNaoEncontrados,
    canceladas: canceladas.length,
    ids_cancelados: canceladas,
    falhas,
    cobrancas,
    amostra_a_cancelar: aCancelar.slice(0, 15),
    regra: 'cancela se: está viva na Stone E (criada na janela OU e-mail numérico @gmail.com) E o e-mail não tem conta no site',
  });
}
