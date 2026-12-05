import { NextResponse } from 'next/server';
import { isAdminAuthorized } from '../../../../lib/adminAuth.js';
import { sendDailyReport, buildDailyReport } from '../../../../lib/dailyReport.js';

// GET ?key=ADMIN_SECRET           -> mostra os números (JSON)
// GET ?key=ADMIN_SECRET&send=1    -> envia o e-mail agora (teste)
export async function GET(request) {
  if (!isAdminAuthorized(request)) return NextResponse.json({ error: 'Não autorizado' }, { status: 401 });
  if (request.nextUrl.searchParams.get('send') === '1') {
    const { ok, report } = await sendDailyReport();
    return NextResponse.json({ sent: ok, report });
  }
  return NextResponse.json(buildDailyReport());
}
