// lib/generationSync.js
//
// Entrega dos vídeos/imagens feita pelo SERVIDOR, sem depender do navegador.
//
// Antes: o job só saía de "pending" quando a aba aberta do cliente perguntava
// à Muapi (via /api/generate/poll). Se a aba fechava, o celular travava ou a
// página recarregava, o vídeo ficava pronto na Muapi mas nunca chegava ao
// usuário — e depois de 30 min a varredura devolvia o crédito e marcava como
// falha, jogando o vídeo fora.
//
// Agora: o servidor confere sozinho os jobs pendentes (a cada ~30 s, em
// instrumentation-node.js; e também quando o usuário abre "Meus Projetos").
// Os settle* do db.js só agem em jobs 'pending', então rodar junto com o poll
// do navegador é seguro (nunca cobra duas vezes).
import {
  listPendingGenerations,
  settleGenerationSuccess,
  settleGenerationFailure,
  updateLastStatusRaw,
} from './db.js';
import { actualChargeBRL } from './pricing.js';
import { checkGeneration } from '../packages/studio/src/muapi.js';

const STALE_AFTER_MIN = 30;

function ageMin(createdAt) {
  return (Date.now() - new Date(String(createdAt).replace(' ', 'T') + 'Z').getTime()) / 60000;
}

export async function reconcilePending({ userId = null, minAgeSec = 20 } = {}) {
  const key = process.env.MUAPI_API_KEY;
  if (!key) return [];
  const jobs = listPendingGenerations({ userId, minAgeSec });
  const out = [];
  for (const job of jobs) {
    const info = { id: job.id, kind: job.kind, model: job.model, age_min: Math.round(ageMin(job.created_at) * 10) / 10 };
    try {
      let r;
      try {
        r = await checkGeneration(job.request_id, key);
      } catch (err) {
        // A Muapi disse explicitamente que falhou: devolve o crédito.
        settleGenerationFailure(job.id, err.message);
        out.push({ ...info, action: 'falhou_na_muapi', detalhe: String(err.message).slice(0, 200) });
        continue;
      }

      if (r.done) {
        if (!r.url) {
          // Pronto na Muapi mas sem URL reconhecida: NÃO conclui (senão o
          // vídeo some da galeria). Guarda a resposta crua para diagnóstico.
          updateLastStatusRaw(job.id, r.raw);
          console.error('[generationSync] pronto sem URL, job', job.id, JSON.stringify(r.raw).slice(0, 500));
          out.push({ ...info, action: 'pronto_sem_url', bruto: JSON.stringify(r.raw).slice(0, 300) });
          continue;
        }
        settleGenerationSuccess(job.id, actualChargeBRL(r.raw, job.kind, job.model), r.url);
        out.push({ ...info, action: 'entregue' });
        continue;
      }

      updateLastStatusRaw(job.id, r.raw || r.transientError || null);
      if (ageMin(job.created_at) > STALE_AFTER_MIN) {
        settleGenerationFailure(job.id, null);
        out.push({ ...info, action: 'expirou_e_devolveu_credito' });
      } else {
        out.push({ ...info, action: 'aguardando', status_muapi: r.raw?.status || r.transientError || null });
      }
    } catch (e) {
      console.error('[generationSync] job', job.id, e.message);
      out.push({ ...info, action: 'erro', detalhe: e.message });
    }
  }
  return out;
}
