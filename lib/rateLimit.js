// Limite simples de tentativas, em memória (zera se o servidor reiniciar).
// Serve para barrar abuso em massa (cadastros e tentativas de cartão).

const buckets = new Map();

export function getClientIp(request) {
  const real = request.headers.get('x-real-ip');
  if (real) return real.trim();
  const xff = String(request.headers.get('x-forwarded-for') || '').split(',')[0].trim();
  return xff || 'desconhecido';
}

// Retorna true se ainda pode; false se passou do limite na janela.
export function allow(key, max, windowMs) {
  const now = Date.now();
  const arr = (buckets.get(key) || []).filter((t) => now - t < windowMs);
  if (arr.length >= max) {
    buckets.set(key, arr);
    return false;
  }
  arr.push(now);
  buckets.set(key, arr);
  if (buckets.size > 50000) {
    for (const [k, v] of buckets) if (!v.length || now - v[v.length - 1] > 3600000) buckets.delete(k);
  }
  return true;
}
