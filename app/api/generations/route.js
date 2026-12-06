import { NextResponse } from 'next/server';
import { getSessionUser } from '../../../lib/auth.js';
import { listGenerationsForUser } from '../../../lib/db.js';
import { reconcilePending } from '../../../lib/generationSync.js';

export async function GET() {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: 'Não autenticado' }, { status: 401 });
  }

  // Ao abrir "Meus Projetos", confere na hora se algum job pendente deste
  // usuário já ficou pronto na Muapi (limite de 8 s para não travar a página).
  try {
    await Promise.race([
      reconcilePending({ userId: user.id, minAgeSec: 5 }),
      new Promise((resolve) => setTimeout(resolve, 8000)),
    ]);
  } catch (e) {
    console.error('[generations] sync falhou (não crítico):', e.message);
  }

  const generations = listGenerationsForUser(user.id);
  return NextResponse.json({ generations });
}
