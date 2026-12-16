import { NextResponse } from 'next/server';
import { isAdminAuthorized } from '../../../../lib/adminAuth.js';
import getDb from '../../../../lib/db.js';
import { pagarmeRequest } from '../../../../lib/pagarme.js';

// Apaga contas ESPECÍFICAS pelo número (mesmo as que têm uso), depois de você
// ter decidido que são do ataque. Três passos, trocando SUA_SENHA:
//  1) Simulação (não altera nada, mostra o que cada conta tem):
//     /api/admin/apagar-contas?key=SUA_SENHA&ids=4200,4192,4194
//  2) Cancelar na Stone as assinaturas vivas dessas contas:
//     ...&cancelar=SIM
//  3) Apagar de verdade (recusa conta com assinatura ainda viva):
//     ...&confirmar=APAGAR
export async function GET(request) {
  if (!isAdminAuthorized(request)) {
    return NextResponse.json({ error: 'Não autorizado' }, { status: 401 });
  }
  const sp = request.nextUrl.searchParams;
  const ids = (sp.get('ids') || '').split(',').map((x) => Number(x.trim())).filter((n) => Number.isInteger(n) && n > 0);
  if (!ids.length) return NextResponse.json({ error: 'Informe &ids=4200,4192' }, { status: 400 });
  if (ids.includes(9)) return NextResponse.json({ error: 'A conta 9 é a sua própria; recusado.' }, { status: 400 });
  const cancelar = sp.get('cancelar') === 'SIM';
  const confirmar = sp.get('confirmar') === 'APAGAR';

  const db = getDb();
  const falhas = [];
  const canceladas = [];
  if (cancelar) {
    const sel = db.prepare("SELECT stripe_subscription_id FROM subscriptions WHERE user_id = ? AND status != 'canceled' AND provider = 'pagarme'");
    const upd = db.prepare("UPDATE subscriptions SET status = 'canceled', updated_at = datetime('now') WHERE stripe_subscription_id = ?");
    for (const id of ids) {
      for (const sub of sel.all(id)) {
        try {
          await pagarmeRequest('DELETE', `/subscriptions/${sub.stripe_subscription_id}`, { cancel_pending_invoices: true });
          upd.run(sub.stripe_subscription_id);
          canceladas.push(sub.stripe_subscription_id);
        } catch (err) {
          if (err.status === 404) { upd.run(sub.stripe_subscription_id); canceladas.push(sub.stripe_subscription_id); }
          else falhas.push({ assinatura: sub.stripe_subscription_id, erro: `${err.status || ''} ${err.message}`.trim() });
        }
      }
    }
  }

  // Todas as tabelas que guardam user_id (para não deixar sobra nem travar por chave estrangeira).
  const tabelas = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()
    .map((t) => t.name)
    .filter((n) => n !== 'users' && db.prepare(`PRAGMA table_info(${n})`).all().some((c) => c.name === 'user_id'));

  const contas = [];
  const apagar = [];
  for (const id of ids) {
    const u = db.prepare('SELECT id, email, credits_balance, created_at FROM users WHERE id = ?').get(id);
    if (!u) { contas.push({ id, situacao: 'não existe' }); continue; }
    const vivas = db.prepare("SELECT stripe_subscription_id, status FROM subscriptions WHERE user_id = ? AND status != 'canceled'").all(id);
    const contagem = {};
    for (const t of tabelas) {
      const n = db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE user_id = ?`).get(id).n;
      if (n) contagem[t] = n;
    }
    contas.push({
      id, email: u.email, creditos: u.credits_balance, criada_em: u.created_at,
      assinaturas_vivas: vivas, registros: contagem,
      situacao: vivas.length ? 'tem assinatura viva: cancele antes (&cancelar=SIM)' : 'pode apagar',
    });
    if (!vivas.length) apagar.push(id);
  }

  let apagadas = 0;
  if (confirmar && apagar.length) {
    db.exec('BEGIN');
    try {
      for (const id of apagar) {
        for (const t of tabelas) db.prepare(`DELETE FROM ${t} WHERE user_id = ?`).run(id);
        db.prepare('DELETE FROM users WHERE id = ?').run(id);
        apagadas++;
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      return NextResponse.json({ error: `Falhou e nada foi apagado: ${err.message}` }, { status: 500 });
    }
  }

  return NextResponse.json({
    modo: confirmar ? 'APAGOU' : cancelar ? 'CANCELOU ASSINATURAS (nada apagado)' : 'SIMULAÇÃO (nada foi alterado)',
    ids_pedidos: ids, apagadas, assinaturas_canceladas: canceladas, falhas_ao_cancelar: falhas, contas,
    proximo_passo: confirmar ? 'Pronto.' : 'Confira as contas e repita a URL acrescentando &confirmar=APAGAR',
  });
}
