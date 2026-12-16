import { NextResponse } from 'next/server';
import { isAdminAuthorized } from '../../../../lib/adminAuth.js';
import { listBlocklist, blockIp, unblockIp, addBlockedCard, removeBlockedCard } from '../../../../lib/db.js';

// Lista e edita os bloqueios (IPs e cartões). Trocando SUA_SENHA:
//   /api/admin/blocklist?key=SUA_SENHA                          (só lista)
//   &bloquear_ip=1.2.3.4&horas=24      (horas=0 bloqueia sem prazo)
//   &liberar_ip=1.2.3.4
//   &bloquear_cartao=498408-1460&nota=chargeback   (6 primeiros-4 últimos)
//   &liberar_cartao=498408-1460
export async function GET(request) {
  if (!isAdminAuthorized(request)) {
    return NextResponse.json({ error: 'Não autorizado' }, { status: 401 });
  }
  const sp = request.nextUrl.searchParams;
  const feito = [];
  const ip = sp.get('bloquear_ip');
  if (ip) { blockIp(ip.trim(), Number(sp.get('horas') ?? 24), sp.get('nota') || 'manual'); feito.push(`IP ${ip} bloqueado`); }
  const un = sp.get('liberar_ip');
  if (un) { unblockIp(un.trim()); feito.push(`IP ${un} liberado`); }
  const card = sp.get('bloquear_cartao');
  if (card && /^\d{6}-\d{4}$/.test(card.trim())) { addBlockedCard(card.trim(), sp.get('nota') || 'manual'); feito.push(`cartão ${card} bloqueado`); }
  const uc = sp.get('liberar_cartao');
  if (uc) { removeBlockedCard(uc.trim()); feito.push(`cartão ${uc} liberado`); }
  return NextResponse.json({ feito, ...listBlocklist() });
}
