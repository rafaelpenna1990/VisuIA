import { NextResponse } from 'next/server';
import { isAdminAuthorized } from '../../../../lib/adminAuth.js';
import getDb from '../../../../lib/db.js';
import { pagarmeRequest } from '../../../../lib/pagarme.js';

// Limpeza das contas criadas pelo ataque de teste de cartões de 15/12/2026.
//
// 1) SIMULAÇÃO (não altera nada) — abra no navegador, trocando SUA_SENHA:
//    /api/admin/cleanup-signup-attack?key=SUA_SENHA
// 2) APAGAR de verdade, só depois de conferir a simulação:
//    /api/admin/cleanup-signup-attack?key=SUA_SENHA&confirmar=APAGAR
// 3) CANCELAR na Stone as assinaturas EM TESTE (trialing, sem cobrança feita) das
//    contas da janela, e marcar como canceladas aqui (rode ANTES do passo 2):
//    /api/admin/cleanup-signup-attack?key=SUA_SENHA&cancelar=SIM
//
// Janela padrão (horário UTC, o mesmo do banco): 15/12 20:00 até 16/12 00:00.
// Dá para mudar com &de=2026-12-15 20:00:00&ate=2026-12-16 00:00:00
//
// Só entra para APAGAR a conta que NÃO tem nenhum sinal de uso real:
//  - sem assinatura ativa/em teste/paga (essas ficam numa lista "revisar",
//    porque a assinatura ainda existe na Stone e precisa ser cancelada lá);
//  - sem pagamento, sem geração, sem coleção, sem personagem, sem nota fiscal;
//  - só com o bônus de cadastro/período grátis no extrato.
export async function GET(request) {
  if (!isAdminAuthorized(request)) {
    return NextResponse.json({ error: 'Não autorizado' }, { status: 401 });
  }
  const sp = request.nextUrl.searchParams;
  const de = sp.get('de') || '2026-12-15 20:00:00';
  const ate = sp.get('ate') || '2026-12-16 00:00:00';
  const confirmar = sp.get('confirmar') === 'APAGAR';
  const cancelar = sp.get('cancelar') === 'SIM';
  const db = getDb();

  const users = db
    .prepare('SELECT id, email, credits_balance, created_at FROM users WHERE created_at >= ? AND created_at < ? ORDER BY id')
    .all(de, ate);

  // Passo 3: cancela na Stone só as assinaturas em teste (nada foi cobrado).
  const canceladas = [];
  const falhas = [];
  if (cancelar) {
    const ids = users.map((u) => u.id);
    const sel = db.prepare("SELECT stripe_subscription_id, user_id FROM subscriptions WHERE user_id = ? AND status = 'trialing' AND first_charge_done = 0 AND provider = 'pagarme'");
    const upd = db.prepare("UPDATE subscriptions SET status = 'canceled', updated_at = datetime('now') WHERE stripe_subscription_id = ?");
    for (const id of ids) {
      for (const sub of sel.all(id)) {
        try {
          await pagarmeRequest('DELETE', `/subscriptions/${sub.stripe_subscription_id}`, { cancel_pending_invoices: true });
          upd.run(sub.stripe_subscription_id);
          canceladas.push(sub.stripe_subscription_id);
        } catch (err) {
          if (err.status === 404) {
            upd.run(sub.stripe_subscription_id);
            canceladas.push(sub.stripe_subscription_id);
          } else {
            falhas.push({ assinatura: sub.stripe_subscription_id, erro: `${err.status || ''} ${err.message}`.trim() });
          }
        }
      }
    }
  }

  const q = (sql) => db.prepare(sql);
  const subs = q('SELECT stripe_subscription_id, status, first_charge_done FROM subscriptions WHERE user_id = ?');
  const txs = q("SELECT COUNT(*) n FROM transactions WHERE user_id = ? AND NOT (type = 'topup' AND description LIKE 'Bônus%') AND NOT (type = 'topup' AND description LIKE 'Bonus%') AND NOT (type = 'signup_bonus')");
  const gens = q('SELECT COUNT(*) n FROM generations WHERE user_id = ?');
  const cols = q('SELECT COUNT(*) n FROM collections WHERE user_id = ?');
  const chars = q('SELECT COUNT(*) n FROM characters WHERE user_id = ?');
  const inv = q('SELECT COUNT(*) n FROM invoice_queue WHERE user_id = ?');

  const apagar = [];
  const revisar = [];
  const manter = [];
  for (const u of users) {
    const s = subs.all(u.id);
    const viva = s.filter((x) => x.status !== 'canceled' || x.first_charge_done);
    const usoReal = txs.get(u.id).n + gens.get(u.id).n + cols.get(u.id).n + chars.get(u.id).n + inv.get(u.id).n;
    if (viva.length) {
      revisar.push({ id: u.id, email: u.email, assinaturas: s });
    } else if (usoReal > 0) {
      manter.push({ id: u.id, email: u.email, motivo: 'tem uso real (pagamento, geração, coleção, personagem ou nota)' });
    } else {
      apagar.push(u.id);
    }
  }

  let apagados = 0;
  if (confirmar && apagar.length) {
    db.exec('BEGIN');
    try {
      const del = (t) => db.prepare(`DELETE FROM ${t} WHERE user_id = ?`);
      const d = {
        transactions: del('transactions'),
        subscriptions: del('subscriptions'),
        password_resets: del('password_resets'),
        generations: del('generations'),
        collections: del('collections'),
        characters: del('characters'),
      };
      const delUser = db.prepare('DELETE FROM users WHERE id = ?');
      for (const id of apagar) {
        for (const st of Object.values(d)) st.run(id);
        delUser.run(id);
        apagados++;
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      return NextResponse.json({ error: `Falhou e nada foi apagado: ${err.message}` }, { status: 500 });
    }
  }

  return NextResponse.json({
    janela_utc: { de, ate },
    modo: confirmar ? 'APAGOU' : cancelar ? 'CANCELOU ASSINATURAS (nada apagado)' : 'SIMULAÇÃO (nada foi alterado)',
    contas_na_janela: users.length,
    a_apagar: apagar.length,
    apagadas: apagados,
    assinaturas_canceladas_na_stone: canceladas.length,
    falhas_ao_cancelar: falhas,
    revisar_assinatura_viva: revisar.length,
    mantidas_por_uso_real: manter.length,
    revisar,
    manter,
    proximo_passo: confirmar
      ? 'Conferir as contas em "revisar": cancelar as assinaturas na Stone e depois rodar de novo.'
      : 'Se os números fizerem sentido, repita a mesma URL acrescentando &confirmar=APAGAR',
  });
}
