import { NextResponse } from 'next/server';
import { isAdminAuthorized } from '../../../../lib/adminAuth.js';
import { getAllSubscribers, getSetting, getTrialDays } from '../../../../lib/db.js';

export async function GET(request) {
  if (!isAdminAuthorized(request)) {
    return NextResponse.json({ error: 'Não autorizado' }, { status: 401 });
  }
  const trialDays = getTrialDays();
  return NextResponse.json({ subscribers: getAllSubscribers(), trialDays });
}
