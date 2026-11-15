'use client';

import { useState, useEffect, useMemo } from 'react';

function fmtMoney(reais) {
  return Number(reais).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

// created_at vem do banco como "YYYY-MM-DD HH:MM:SS" em UTC.
function fmtDateTime(value) {
  if (!value) return '—';
  const d = new Date(String(value).replace(' ', 'T') + 'Z');
  return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}

function providerOf(description) {
  if (/Pagar\.me/i.test(description || '')) return 'Pagar.me';
  if (/Stripe/i.test(description || '')) return 'Stripe';
  return '—';
}

export default function AdminPurchasesTab({ adminKey }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [search, setSearch] = useState('');

  const load = () => {
    setLoading(true);
    setError(null);
    fetch(`/api/admin/purchases?key=${encodeURIComponent(adminKey)}`)
      .then((res) => res.json().then((json) => ({ ok: res.ok, json })))
      .then(({ ok, json }) => {
        if (!ok) throw new Error(json.error || 'Erro ao carregar');
        setData(json);
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  };

  useEffect(load, [adminKey]);

  const rows = useMemo(() => {
    const list = data?.purchases || [];
    const q = search.trim().toLowerCase();
    return q ? list.filter((p) => (p.email || '').toLowerCase().includes(q)) : list;
  }, [data, search]);

  const card = 'bg-card-bg border border-white/10 rounded-2xl p-5';

  return (
    <div className="max-w-5xl">
      <p className="text-white/40 text-xs mb-4 max-w-3xl">
        Pacotes de VisuTokens comprados uma única vez (cartão ou Pix), fora de assinatura. Mostra cada compra
        aprovada, com quem comprou.
      </p>

      {data && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-5">
          <div className={card}>
            <p className="text-white/40 text-xs mb-1">Compras</p>
            <p className="text-white font-black text-2xl">{data.summary.count}</p>
          </div>
          <div className={card}>
            <p className="text-white/40 text-xs mb-1">Compradores diferentes</p>
            <p className="text-white font-black text-2xl">{data.summary.buyers}</p>
          </div>
          <div className={card}>
            <p className="text-white/40 text-xs mb-1">Total vendido</p>
            <p className="text-white font-black text-2xl">{fmtMoney(data.summary.total)}</p>
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-2 mb-4">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Buscar por e-mail"
          className="px-3 py-2 rounded-lg bg-black/40 border border-white/10 text-white text-sm outline-none focus:border-primary/50 w-64"
        />
        <button
          onClick={load}
          className="px-3 py-2 rounded-lg bg-black/40 border border-white/10 text-white text-sm font-semibold hover:bg-white/10"
        >
          Atualizar
        </button>
      </div>

      {error && <p className="text-primary text-sm mb-3">{error}</p>}
      {loading && <p className="text-white/40 text-sm mb-3">Carregando…</p>}
      {!loading && data && rows.length === 0 && (
        <p className="text-white/40 text-sm mb-3">
          {search ? 'Nenhuma compra para essa busca.' : 'Ainda não há compras avulsas.'}
        </p>
      )}

      {rows.length > 0 && (
        <div className="overflow-x-auto bg-card-bg border border-white/10 rounded-2xl">
          <table className="w-full text-sm text-left">
            <thead className="text-white/40 text-xs uppercase">
              <tr>
                <th className="px-4 py-3">Data</th>
                <th className="px-4 py-3">Cliente</th>
                <th className="px-4 py-3 text-right">Valor</th>
                <th className="px-4 py-3">Pago via</th>
                <th className="px-4 py-3 text-right">Saldo atual</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id} className="border-t border-white/5">
                  <td className="px-4 py-3 text-white/70 whitespace-nowrap">{fmtDateTime(p.created_at)}</td>
                  <td className="px-4 py-3 text-white">{p.email}</td>
                  <td className="px-4 py-3 text-white text-right whitespace-nowrap">{fmtMoney(p.amount)}</td>
                  <td className="px-4 py-3 text-white/60">{providerOf(p.description)}</td>
                  <td className="px-4 py-3 text-white/60 text-right whitespace-nowrap">{fmtMoney(p.credits_balance)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
