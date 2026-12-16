import { NextResponse } from 'next/server';

// English translation is turned off (2026-09-25) — this middleware no
// longer detects a language or sets any cookie, so every visitor always
// gets the Portuguese site.
//
// Bloqueio de IPs abusivos (ataque de teste de cartões de 15–16/12/2026).
// O IP abaixo fez milhares de cadastros e tentativas de assinatura. Para
// bloquear outros sem mexer no código, coloque no Railway a variável
// BLOCKED_IPS com IPs separados por vírgula (ex.: 1.2.3.4,5.6.7.8).
const BLOCKED_DEFAULT = ['45.185.17.250'];

function blockedSet() {
  const extra = (process.env.BLOCKED_IPS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return new Set([...BLOCKED_DEFAULT, ...extra]);
}

export function middleware(request) {
  const blocked = blockedSet();
  // Confere todos os IPs informados (x-forwarded-for pode ter vários); se
  // algum estiver na lista, bloqueia. Quem forjar o cabeçalho só consegue
  // se bloquear mais.
  const ips = [
    ...String(request.headers.get('x-forwarded-for') || '').split(','),
    request.headers.get('x-real-ip') || '',
    request.headers.get('cf-connecting-ip') || '',
  ]
    .map((s) => s.trim())
    .filter(Boolean);
  if (ips.some((ip) => blocked.has(ip))) {
    return new NextResponse('Acesso bloqueado.', { status: 403 });
  }
  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
