import { NextResponse } from 'next/server';
import { isAdminAuthorized } from '../../../../../lib/adminAuth.js';
import { reconcilePending } from '../../../../../lib/generationSync.js';
import { listPendingGenerations } from '../../../../../lib/db.js';

// GET /api/admin/generations/sync?key=SUA_SENHA
// Força agora a conferência de todos os jobs pendentes na Muapi e mostra,
// job por job, o que aconteceu (entregue, aguardando, pronto sem URL, etc.).
export async function GET(request) {
  if (!isAdminAuthorized(request)) {
    return NextResponse.json({ error: 'Não autorizado' }, { status: 401 });
  }
  const resultados = await reconcilePending({ minAgeSec: 0 });
  const aindaPendentes = listPendingGenerations({ minAgeSec: 0 }).map((j) => ({
    id: j.id,
    user_id: j.user_id,
    model: j.model,
    created_at: j.created_at,
    ultimo_status_muapi: j.last_status_raw ? String(j.last_status_raw).slice(0, 300) : null,
  }));
  return NextResponse.json({ conferidos: resultados.length, resultados, ainda_pendentes: aindaPendentes });
}
