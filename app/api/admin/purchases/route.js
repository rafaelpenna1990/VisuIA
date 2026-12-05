import { NextResponse } from 'next/server';
import { isAdminAuthorized } from '../../../../lib/adminAuth.js';
import { getOneOffPurchases } from '../../../../lib/db.js';

// Quem comprou pacote avulso de VisuTokens (fora de assinatura).
export async function GET(request) {
  if (!isAdminAuthorized(request)) {
    return NextResponse.json({ error: 'Não autorizado' }, { status: 401 });
  }
  const purchases = getOneOffPurchases();
  const buyers = new Set(purchases.map((p) => p.user_id));
  const total = purchases.reduce((sum, p) => sum + p.amount, 0);
  return NextResponse.json({
    purchases,
    summary: { count: purchases.length, buyers: buyers.size, total },
  });
}
