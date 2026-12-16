import { NextResponse } from 'next/server';
import { isAdminAuthorized } from '../../../../lib/adminAuth.js';
import { getPagarmeKeyKind } from '../../../../lib/pagarme.js';

// Só LEITURA. Confere se a conta Stone está habilitada para o 3DS pedindo o
// token 3DS (o mesmo passo do manual de integração). Não cria cobrança e não
// mostra a chave. Abra, trocando SUA_SENHA:
//   /api/admin/3ds-check?key=SUA_SENHA
// "habilitada: true" = a Stone devolveu o token. Caso contrário mostra o erro.
export async function GET(request) {
  if (!isAdminAuthorized(request)) {
    return NextResponse.json({ error: 'Não autorizado' }, { status: 401 });
  }
  const secret = (process.env.PAGARME_SECRET_KEY || '').trim();
  if (!secret) return NextResponse.json({ habilitada: false, erro: 'PAGARME_SECRET_KEY não configurada' });

  const kind = getPagarmeKeyKind();
  const base = kind === 'teste' ? 'https://3ds-sdx.stone.com.br/v2' : 'https://3ds.stone.com.br/v2';
  try {
    const res = await fetch(`${base}/tds-token`, {
      headers: { Authorization: 'Basic ' + Buffer.from(`${secret}:`).toString('base64'), Accept: 'application/json' },
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* não é JSON */ }
    const token = data?.tds_token || data?.token || null;
    return NextResponse.json({
      ambiente: kind === 'teste' ? 'sandbox' : 'produção',
      http_status: res.status,
      habilitada: res.ok && !!token,
      token_recebido: !!token,
      validade_do_token: 'curta (cerca de 20 segundos)',
      resposta_sem_token: token ? undefined : text.slice(0, 400),
    });
  } catch (err) {
    return NextResponse.json({ habilitada: false, erro: String(err.message || err).slice(0, 200) });
  }
}
