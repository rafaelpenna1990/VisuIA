// lib/db.js
//
// SQLite database — the entire backend's source of truth for users and
// credits. Uses Node's BUILT-IN `node:sqlite` module (stable since Node 23,
// available in your Node 24) instead of better-sqlite3 — no native C++
// compilation needed.
//
// IMPORTANT: the database connection is created LAZILY (only on the first
// real request), not when this file is imported. Next.js's build step
// analyzes every API route in parallel worker processes — if we opened the
// SQLite file at import time, multiple build workers would fight over the
// same file and fail with "database is locked". Lazy init avoids touching
// the filesystem at all during build.

import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { DatabaseSync } from 'node:sqlite';

const DB_PATH = process.env.DB_PATH || path.join(process.cwd(), 'data', 'app.db');

let _db = null;

function getDb() {
  if (_db) return _db;

  // Ensure the data directory exists (SQLite won't create it for you)
  const dataDir = path.dirname(DB_PATH);
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

  // The actual file gets opened here, inside getDb() — only ever called
  // from a real request handler, never during Next.js's build-time route
  // analysis. Importing the DatabaseSync class above is harmless; it's
  // opening the file that caused the lock contention during build.
  _db = new DatabaseSync(DB_PATH);
  _db.exec('PRAGMA journal_mode = WAL');

  _db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      credits_balance REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      type TEXT NOT NULL,
      amount REAL NOT NULL,
      description TEXT,
      stripe_session_id TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS generations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      model TEXT NOT NULL,
      kind TEXT NOT NULL,
      cost_credits REAL NOT NULL,
      status TEXT NOT NULL,
      output_url TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      stripe_subscription_id TEXT UNIQUE NOT NULL,
      stripe_customer_id TEXT NOT NULL,
      plan TEXT NOT NULL,
      status TEXT NOT NULL,
      current_period_end TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS processed_webhook_events (
      stripe_event_id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS plans (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      amount_cents INTEGER NOT NULL,
      promo_amount_cents INTEGER,
      tokens INTEGER NOT NULL,
      display_order INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS password_resets (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      expires_at TEXT NOT NULL,
      used INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS collections (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    -- Fila de notas fiscais de serviço (NFS-e) a emitir: uma linha por
    -- pagamento aprovado na Pagar.me. A nota é emitida à mão no Conta Azul e
    -- marcada aqui como emitida.
    CREATE TABLE IF NOT EXISTS invoice_queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      charge_id TEXT UNIQUE NOT NULL,
      user_id INTEGER,
      paid_at TEXT NOT NULL,
      amount_cents INTEGER NOT NULL,
      description TEXT,
      customer_name TEXT,
      customer_document TEXT,
      customer_email TEXT,
      customer_phone TEXT,
      issued INTEGER NOT NULL DEFAULT 0,
      issued_at TEXT,
      invoice_number TEXT,
      note TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS characters (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      reference_image_url TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id)
    );
  `);

  // Migration: async-job columns, added after generations already existed
  // in production. ALTER TABLE ADD COLUMN has no "IF NOT EXISTS" in SQLite,
  // so check first — this runs on every cold start but only alters once.
  const genCols = _db.prepare("PRAGMA table_info(generations)").all().map(c => c.name);
  if (!genCols.includes('request_id')) {
    _db.exec("ALTER TABLE generations ADD COLUMN request_id TEXT");
  }
  if (!genCols.includes('estimate_brl')) {
    _db.exec("ALTER TABLE generations ADD COLUMN estimate_brl REAL");
  }
  if (!genCols.includes('error_message')) {
    _db.exec("ALTER TABLE generations ADD COLUMN error_message TEXT");
  }
  // Último status bruto que a Muapi respondeu enquanto o job ainda estava
  // "pending" — atualizado a cada poll (ver updateLastStatusRaw). Serve de
  // rede de segurança: se um job travar e nunca receber um erro explícito
  // (ex: o cliente desiste de esperar depois de ~30min sem nunca avisar o
  // servidor do motivo), ainda temos a última coisa que a Muapi disse,
  // pra usar como motivo do erro em vez de deixar em branco.
  if (!genCols.includes('last_status_raw')) {
    _db.exec("ALTER TABLE generations ADD COLUMN last_status_raw TEXT");
  }
  // Migration: coleções manuais (pastas) — cada geração pode pertencer a
  // no máximo uma coleção (NULL = sem coleção, o padrão). Deletar uma
  // coleção não deleta as gerações dentro dela — ver deleteCollection.
  if (!genCols.includes('collection_id')) {
    _db.exec("ALTER TABLE generations ADD COLUMN collection_id INTEGER");
  }

  // Migration: social login. password_hash stays NOT NULL in the original
  // schema, so Google-only accounts get password_hash = '' instead of
  // NULL — simpler than rebuilding the table, and login-by-password
  // already refuses empty hashes (see getUserByEmail usage in the login
  // route) so it can't be used to sign in anyway.
  const userCols = _db.prepare("PRAGMA table_info(users)").all().map(c => c.name);
  if (!userCols.includes('google_id')) {
    _db.exec("ALTER TABLE users ADD COLUMN google_id TEXT");
    _db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_id ON users(google_id) WHERE google_id IS NOT NULL");
  }
  if (!userCols.includes('facebook_id')) {
    _db.exec("ALTER TABLE users ADD COLUMN facebook_id TEXT");
    _db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_facebook_id ON users(facebook_id) WHERE facebook_id IS NOT NULL");
  }

  // Migration: 7-day free trial. first_charge_done tracks whether this
  // subscription has ever actually been billed yet — the first invoice
  // after the trial grants (plan tokens − trial bonus) instead of the
  // full plan amount, since the person already got the trial bonus
  // up front. Every invoice after that is a normal renewal.
  const subCols = _db.prepare("PRAGMA table_info(subscriptions)").all().map(c => c.name);
  if (!subCols.includes('first_charge_done')) {
    _db.exec("ALTER TABLE subscriptions ADD COLUMN first_charge_done INTEGER NOT NULL DEFAULT 0");
  }

  // Migration: which payment provider owns this subscription ('stripe' or
  // 'pagarme'). Every row that already exists is a Stripe one, hence the
  // default. The stripe_subscription_id / stripe_customer_id columns keep
  // their names (SQLite can't cheaply rename NOT NULL UNIQUE columns) but
  // now simply hold whichever provider's ids this row belongs to — the two
  // providers' id formats never collide in practice.
  if (!subCols.includes('provider')) {
    _db.exec("ALTER TABLE subscriptions ADD COLUMN provider TEXT NOT NULL DEFAULT 'stripe'");
  }

  // Migration: strikethrough "was" price for the admin promo-price feature,
  // added after the plans table already existed in production.
  const planCols = _db.prepare("PRAGMA table_info(plans)").all().map(c => c.name);
  if (!planCols.includes('promo_amount_cents')) {
    _db.exec("ALTER TABLE plans ADD COLUMN promo_amount_cents INTEGER");
  }

  // Migration: e-mail confirmado. Contas que já existiam ficam como confirmadas
  // (só vale para quem se cadastrar daqui em diante); Google/Facebook já vêm
  // confirmados. Também as tabelas da proteção contra abuso (15–16/12/2026).
  const userCols2 = _db.prepare("PRAGMA table_info(users)").all().map(c => c.name);
  if (!userCols2.includes('email_verified')) {
    _db.exec("ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0");
    _db.exec("UPDATE users SET email_verified = 1");
  }
  _db.exec(`
    CREATE TABLE IF NOT EXISTS email_verifications (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS blocked_ips (
      ip TEXT PRIMARY KEY,
      reason TEXT,
      until TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS blocked_cards (
      card_key TEXT PRIMARY KEY,
      note TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS card_failures (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ip TEXT,
      user_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    INSERT OR IGNORE INTO blocked_cards (card_key, note) VALUES ('498408-1460', 'Chargebacks 10.4 de novembro/2026 (mesmo cartão em duas contas)');
    INSERT OR IGNORE INTO blocked_ips (ip, reason, until) VALUES ('45.185.17.250', 'Ataque de teste de cartões 15-16/12/2026', '2099-01-01 00:00:00');
  `);

  // Seed default settings and plans on first run, from the values that
  // were previously hardcoded — the admin panel edits these afterward,
  // this only fills them in once if the tables are empty.
  const settingsCount = _db.prepare('SELECT COUNT(*) AS n FROM settings').get().n;
  if (settingsCount === 0) {
    const defaults = {
      usd_to_brl: process.env.USD_TO_BRL || '5.30',
      price_markup: process.env.PRICE_MARKUP || '7',
      trial_bonus_tokens: '500',
      signup_free_credits: process.env.SIGNUP_FREE_CREDITS || '0',
    };
    const insertSetting = _db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)');
    for (const [k, v] of Object.entries(defaults)) insertSetting.run(k, String(v));
  }

  // Cache-busting counter for admin-uploaded logo/carousel files — bumped
  // on every upload so <img> tags across the site can append ?v=N and get
  // the new file immediately instead of a cached old one. Added as its
  // own check (not just in the block above) so it also gets created for
  // installs where `settings` already had other rows.
  if (getSetting('assets_version', null) === null) {
    setSetting('assets_version', '1');
  }

  // Editable promo banner text — same "own check" reasoning as
  // assets_version above, so existing installs get it too.
  if (getSetting('promo_text', null) === null) {
    setSetting('promo_text', '🎁 Teste grátis + 500 VisuTokens de bônus só por assinar');
  }

  // Editable homepage hero title/subtitle. The title supports a simple
  // **wrap like this** markup to highlight part of it in the brand color
  // (parsed client-side — see lib/useHeroContent.js).
  if (getSetting('hero_title', null) === null) {
    setSetting('hero_title', 'Sua ideia vira imagem, vídeo ou cena de cinema **em segundos.**');
  }
  if (getSetting('hero_subtitle', null) === null) {
    setSetting('hero_subtitle', 'Escolha abaixo o que você quer criar e já comece a mexer nas opções — sem precisar de software caro.');
  }

  // Where the floating support-bubble contact form sends messages —
  // editable in /admin, no redeploy needed to change it.
  if (getSetting('support_email', null) === null) {
    setSetting('support_email', '');
  }

  // One-time fee charged upfront to start a subscription trial (in
  // addition to the trial itself) — 0 means the trial stays fully free.
  // Editable in /admin.
  if (getSetting('trial_entry_fee_cents', null) === null) {
    setSetting('trial_entry_fee_cents', '0');
  }

  // Length of the free trial in days, read by the Stripe checkout session
  // (trial_period_days) when starting a subscription. Editable in /admin
  // — existing subscriptions already in a trial keep whatever length
  // Stripe already committed to for them; this only affects new ones.
  if (getSetting('trial_days', null) === null) {
    setSetting('trial_days', '7');
  }

  // 16/12/2026: fim do teste grátis (anti-fraude). Roda uma vez só: zera os
  // dias grátis e troca o texto antigo da faixa promocional. Para voltar a
  // oferecer teste grátis é só mudar "Dias de teste grátis" em /admin.
  if (getSetting('trial_off_2026_12_16', null) === null) {
    setSetting('trial_days', '0');
    if (getSetting('promo_text', '') === '🎁 Teste grátis + 500 VisuTokens de bônus só por assinar') {
      setSetting('promo_text', '🎁 Assine e receba seus VisuTokens na hora');
    }
    setSetting('trial_off_2026_12_16', '1');
  }

  // Faixa promocional personalizada que ainda fale em grátis/teste/bônus de teste.
  if (getSetting('promo_text_clean_2026_12_16', null) === null) {
    if (/gr[aá]tis|gratuit|teste|trial|free/i.test(getSetting('promo_text', ''))) {
      setSetting('promo_text', '🎁 Assine e receba seus VisuTokens na hora');
    }
    setSetting('promo_text_clean_2026_12_16', '1');
  }

  // Conteúdo editável do e-mail de boas-vindas (enviado automaticamente a
  // todo novo cadastro — ver lib/welcomeEmail.js). "Own check" — mesma
  // lógica das outras chaves acima — pra instalações que já existiam
  // ganharem esses valores padrão também.
  if (getSetting('welcome_email_badge', null) === null) {
    setSetting('welcome_email_badge', 'Cadastro confirmado');
  }
  if (getSetting('welcome_email_headline', null) === null) {
    setSetting('welcome_email_headline', 'Sua conta na VisuIA está pronta!');
  }
  if (getSetting('welcome_email_body', null) === null) {
    setSetting(
      'welcome_email_body',
      'Que bom ter você aqui! Sua conta já está ativa e você já pode começar a criar imagens, vídeos, lipsync e cenas de cinema com IA.\n' +
      'Dá uma olhada no seu saldo de VisuTokens em "Minha Conta" e explore os estúdios disponíveis.\n' +
      'Qualquer dúvida, é só responder este e-mail que a gente te ajuda.'
    );
  }
  if (getSetting('welcome_email_button_text', null) === null) {
    setSetting('welcome_email_button_text', 'Começar a criar');
  }

  // Model kill-switch — admin can disable a specific Muapi model (e.g.
  // during an outage on their end) without a code change or redeploy.
  if (getSetting('disabled_models', null) === null) {
    setSetting('disabled_models', '[]');
  }

  const plansCount = _db.prepare('SELECT COUNT(*) AS n FROM plans').get().n;
  if (plansCount === 0) {
    const insertPlan = _db.prepare(
      'INSERT INTO plans (id, name, amount_cents, tokens, display_order) VALUES (?, ?, ?, ?, ?)'
    );
    insertPlan.run('basico', 'Básico', 2900, 2900, 1);
    insertPlan.run('pro', 'Pro', 7900, 8700, 2);
    insertPlan.run('premium', 'Premium', 19900, 23880, 3);
  }

  // Indexes — added after the tables already existed in production, so
  // every one of these uses IF NOT EXISTS. Without them, login, loading
  // the studio, and viewing a user's history all did a full table scan;
  // with hundreds of users and thousands of generations, that's the
  // difference between an instant response and a very noticeable delay.
  _db.exec(`
    CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
    CREATE INDEX IF NOT EXISTS idx_users_google_id ON users(google_id);
    CREATE INDEX IF NOT EXISTS idx_users_facebook_id ON users(facebook_id);
    CREATE INDEX IF NOT EXISTS idx_generations_user_id ON generations(user_id);
    CREATE INDEX IF NOT EXISTS idx_transactions_user_id ON transactions(user_id);
    CREATE INDEX IF NOT EXISTS idx_subscriptions_user_id ON subscriptions(user_id);
    CREATE INDEX IF NOT EXISTS idx_subscriptions_stripe_id ON subscriptions(stripe_subscription_id);
    CREATE INDEX IF NOT EXISTS idx_generations_status_created ON generations(status, created_at);
    CREATE INDEX IF NOT EXISTS idx_generations_collection_id ON generations(collection_id);
    CREATE INDEX IF NOT EXISTS idx_collections_user_id ON collections(user_id);
    CREATE INDEX IF NOT EXISTS idx_characters_user_id ON characters(user_id);
  `);

  return _db;
}

function withTransaction(fn) {
  const db = getDb();
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function getUserByEmail(email) {
  return getDb().prepare('SELECT * FROM users WHERE email = ?').get(email);
}

export function getUserByGoogleId(googleId) {
  return getDb().prepare('SELECT * FROM users WHERE google_id = ?').get(googleId);
}

export function getUserByFacebookId(facebookId) {
  return getDb().prepare('SELECT * FROM users WHERE facebook_id = ?').get(facebookId);
}

export function getUserById(id) {
  return getDb().prepare('SELECT * FROM users WHERE id = ?').get(id);
}

export function createUser(email, passwordHash) {
  const info = getDb().prepare(
    'INSERT INTO users (email, password_hash, credits_balance) VALUES (?, ?, ?)'
  ).run(email, passwordHash, Number(getSetting('signup_free_credits', process.env.SIGNUP_FREE_CREDITS || 0)));
  return getUserById(Number(info.lastInsertRowid));
}

// Google-only account — no password, identified by google_id. Same free
// starting balance as a normal signup.
export function createUserWithGoogle(email, googleId) {
  const info = getDb().prepare(
    'INSERT INTO users (email, password_hash, credits_balance, google_id, email_verified) VALUES (?, ?, ?, ?, 1)'
  ).run(email, '', Number(getSetting('signup_free_credits', process.env.SIGNUP_FREE_CREDITS || 0)), googleId);
  return getUserById(Number(info.lastInsertRowid));
}

// Someone who signed up with email+password before is now using "Continue
// with Google" for the first time with the same email — attach the
// google_id to their existing account instead of creating a duplicate.
export function linkGoogleToUser(userId, googleId) {
  getDb().prepare('UPDATE users SET google_id = ?, email_verified = 1 WHERE id = ?').run(googleId, userId);
  return getUserById(userId);
}

// Same pattern as Google — no password, identified by facebook_id.
export function createUserWithFacebook(email, facebookId) {
  const info = getDb().prepare(
    'INSERT INTO users (email, password_hash, credits_balance, facebook_id, email_verified) VALUES (?, ?, ?, ?, 1)'
  ).run(email, '', Number(getSetting('signup_free_credits', process.env.SIGNUP_FREE_CREDITS || 0)), facebookId);
  return getUserById(Number(info.lastInsertRowid));
}

export function linkFacebookToUser(userId, facebookId) {
  getDb().prepare('UPDATE users SET facebook_id = ?, email_verified = 1 WHERE id = ?').run(facebookId, userId);
  return getUserById(userId);
}

export function chargeCredits(userId, amount, description) {
  return withTransaction(() => {
    const user = getUserById(userId);
    if (!user) throw new Error('Usuário não encontrado');
    if (user.credits_balance < amount) {
      const err = new Error('Créditos insuficientes');
      err.code = 'INSUFFICIENT_CREDITS';
      throw err;
    }
    getDb().prepare('UPDATE users SET credits_balance = credits_balance - ? WHERE id = ?').run(amount, userId);
    getDb().prepare(
      'INSERT INTO transactions (user_id, type, amount, description) VALUES (?, ?, ?, ?)'
    ).run(userId, 'generation', -amount, description);
  });
}

// Same debit as chargeCredits, but NEVER throws / refuses on insufficient
// balance — used for the "true-up to the real cost" step after a result
// has already been generated and delivered. At that point there's no way
// to "un-deliver" it, so the charge always goes through (even negative);
// the site's own pre-flight balance gate (chargeCredits, above) is what
// stops the person from STARTING another generation once their balance is
// negative, so this can't compound indefinitely.
export function forceChargeCredits(userId, amount, description) {
  return withTransaction(() => {
    getDb().prepare('UPDATE users SET credits_balance = credits_balance - ? WHERE id = ?').run(amount, userId);
    getDb().prepare(
      'INSERT INTO transactions (user_id, type, amount, description) VALUES (?, ?, ?, ?)'
    ).run(userId, 'generation', -amount, description);
  });
}

export function refundCredits(userId, amount, description) {
  return withTransaction(() => {
    getDb().prepare('UPDATE users SET credits_balance = credits_balance + ? WHERE id = ?').run(amount, userId);
    getDb().prepare(
      'INSERT INTO transactions (user_id, type, amount, description) VALUES (?, ?, ?, ?)'
    ).run(userId, 'refund', amount, description);
  });
}

export function addCredits(userId, amount, description, stripeSessionId) {
  return withTransaction(() => {
    getDb().prepare('UPDATE users SET credits_balance = credits_balance + ? WHERE id = ?').run(amount, userId);
    getDb().prepare(
      'INSERT INTO transactions (user_id, type, amount, description, stripe_session_id) VALUES (?, ?, ?, ?, ?)'
    ).run(userId, 'topup', amount, description, stripeSessionId || null);
  });
}

export function logGeneration(userId, model, kind, costCredits, status, outputUrl, errorMessage) {
  getDb().prepare(
    'INSERT INTO generations (user_id, model, kind, cost_credits, status, output_url, error_message) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(userId, model, kind, costCredits, status, outputUrl || null, errorMessage ? String(errorMessage).slice(0, 500) : null);
}

// ── Async generation jobs ──────────────────────────────────────────────
// Used by /api/generate (creates the job) and /api/generate/poll (checks
// and settles it). Keeping this as its own small set of functions makes
// the "only charge once" guarantee explicit: settleGeneration only acts
// when the job is still 'pending', so a poll that arrives twice (e.g. two
// browser tabs, or a retry) can't double-charge or double-refund.

export function createPendingGeneration(userId, model, kind, requestId, estimateBRL) {
  const info = getDb().prepare(
    'INSERT INTO generations (user_id, model, kind, cost_credits, status, request_id, estimate_brl) VALUES (?, ?, ?, 0, ?, ?, ?)'
  ).run(userId, model, kind, 'pending', requestId, estimateBRL);
  return Number(info.lastInsertRowid);
}

export function getGenerationById(id) {
  return getDb().prepare('SELECT * FROM generations WHERE id = ?').get(id);
}

// Marks a pending job completed and does the true-up charge (refund the
// estimate, charge the real cost). No-op if the job isn't 'pending' anymore
// — that's what makes repeated polls safe.
//
// IMPORTANT: the real charge is ALWAYS applied, even if it takes the
// balance negative. The video has already been generated and delivered by
// this point — there's no way to "un-charge" it — so the alternative
// (skipping the charge when balance is insufficient) was silently giving
// away free generations. Letting the balance go negative here is safe
// because the site's own insufficient-balance gate (which already offers
// buying credits/subscription) blocks the NEXT generation until the
// person tops up, so this can't compound indefinitely.
export function settleGenerationSuccess(id, realChargeBRL, outputUrl) {
  return withTransaction(() => {
    const job = getGenerationById(id);
    if (!job || job.status !== 'pending') return job;

    getDb().prepare('UPDATE users SET credits_balance = credits_balance + ? WHERE id = ?')
      .run(job.estimate_brl, job.user_id);
    getDb().prepare(
      'INSERT INTO transactions (user_id, type, amount, description) VALUES (?, ?, ?, ?)'
    ).run(job.user_id, 'refund', job.estimate_brl, 'estorno da pré-cobrança estimada');

    getDb().prepare('UPDATE users SET credits_balance = credits_balance - ? WHERE id = ?')
      .run(realChargeBRL, job.user_id);
    getDb().prepare(
      'INSERT INTO transactions (user_id, type, amount, description) VALUES (?, ?, ?, ?)'
    ).run(job.user_id, 'generation', -realChargeBRL, `${job.model} — cobrança real`);

    getDb().prepare(
      'UPDATE generations SET status = ?, cost_credits = ?, output_url = ? WHERE id = ?'
    ).run('completed', realChargeBRL, outputUrl || null, id);

    return getGenerationById(id);
  });
}

// Marks a pending job failed and refunds the estimate in full. No-op if the
// job isn't 'pending' anymore.
//
// If the caller doesn't have a specific error message (e.g. the admin
// "Corrigir" button resolving a job that just got stuck in "pending"
// forever, with the client having given up on polling without ever
// telling the server why — or the automatic sweep below doing the same
// thing on its own), we fall back to the last raw status Muapi gave us
// for this job (see updateLastStatusRaw) instead of leaving error_message
// blank.
export function settleGenerationFailure(id, errorMessage) {
  return withTransaction(() => {
    const job = getGenerationById(id);
    if (!job || job.status !== 'pending') return job;

    getDb().prepare('UPDATE users SET credits_balance = credits_balance + ? WHERE id = ?')
      .run(job.estimate_brl, job.user_id);
    getDb().prepare(
      'INSERT INTO transactions (user_id, type, amount, description) VALUES (?, ?, ?, ?)'
    ).run(job.user_id, 'refund', job.estimate_brl, 'estorno — geração falhou');

    let finalMessage = errorMessage ? String(errorMessage) : null;
    if (!finalMessage && job.last_status_raw) {
      finalMessage = `Sem erro explícito — último status conhecido da Muapi antes de travar: ${job.last_status_raw}`;
    }

    getDb().prepare('UPDATE generations SET status = ?, error_message = ? WHERE id = ?')
      .run('failed', finalMessage ? finalMessage.slice(0, 500) : null, id);
    return getGenerationById(id);
  });
}

// Called from /api/generate/poll on every "still processing" check —
// keeps a running snapshot of the last thing Muapi said about this job
// while it's still pending, so if it eventually gets stuck and resolved
// without an explicit error, settleGenerationFailure has something real
// to fall back on instead of nothing.
export function updateLastStatusRaw(id, raw) {
  if (!raw) return;
  const text = typeof raw === 'string' ? raw : JSON.stringify(raw);
  getDb().prepare('UPDATE generations SET last_status_raw = ? WHERE id = ?')
    .run(text.slice(0, 1000), id);
}

// ── Auto-sweep for abandoned jobs ───────────────────────────────────────
// Previously, a job only ever left 'pending' when SOMEONE polled it
// (settleGenerationSuccess/Failure above). If the browser gave up first —
// tab closed, phone locked, connection dropped — nothing on the server
// ever told it to stop waiting, so the job (and the user's held credit)
// sat in 'pending' forever until Rafael found it in the admin "Erros"
// panel and clicked "Corrigir" by hand.
//
// This does the same thing automatically: any job still 'pending' past
// maxAgeMinutes (30 — the same budget already assumed elsewhere in this
// file for how long a generation could legitimately take) is settled as
// failed and refunded, using whatever last_status_raw we captured as the
// reason. It's called opportunistically from /api/generate/poll (see that
// route), piggybacking on normal traffic instead of needing a separate
// cron job — so it only ever runs when the site is already being used,
// and never touches a job that's still realistically in progress.
export function sweepStaleGenerations(maxAgeMinutes = 30) {
  const stale = getDb().prepare(
    "SELECT id FROM generations WHERE status = 'pending' AND created_at <= datetime('now', ?)"
  ).all(`-${maxAgeMinutes} minutes`);
  for (const row of stale) {
    settleGenerationFailure(row.id, null);
  }
  return stale.length;
}

// Jobs ainda "pending", usados pela sincronização feita pelo servidor
// (lib/generationSync.js). Opcionalmente só de um usuário.
export function listPendingGenerations({ userId = null, minAgeSec = 0, limit = 50 } = {}) {
  const args = [`-${Math.max(0, Number(minAgeSec) || 0)} seconds`];
  let sql = "SELECT id, user_id, request_id, kind, model, created_at, last_status_raw FROM generations WHERE status = 'pending' AND request_id IS NOT NULL AND created_at <= datetime('now', ?)";
  if (userId) { sql += ' AND user_id = ?'; args.push(userId); }
  sql += ' ORDER BY created_at ASC LIMIT ?';
  args.push(limit);
  return getDb().prepare(sql).all(...args);
}

// For the /leads admin page — every signed-up user, newest first, with
// their current balance. No password hash included.
export function listUsers() {
  return getDb().prepare(
    'SELECT id, email, credits_balance, created_at FROM users ORDER BY created_at DESC'
  ).all();
}

// For the "Meus Projetos" gallery page — every completed generation
// belonging to one user, newest first.
export function listGenerationsForUser(userId, limit = 200) {
  return getDb().prepare(
    "SELECT id, model, kind, output_url, collection_id, created_at FROM generations WHERE user_id = ? AND status = 'completed' ORDER BY created_at DESC LIMIT ?"
  ).all(userId, limit);
}

// ── Coleções (pastas manuais em "Meus Projetos") ────────────────────────
// Modelo simples: cada geração pertence a 0 ou 1 coleção (não é um sistema
// de tags). O usuário cria/renomeia/exclui suas próprias coleções e move
// gerações pra dentro/fora delas.

export function createCollection(userId, name) {
  const info = getDb().prepare(
    'INSERT INTO collections (user_id, name) VALUES (?, ?)'
  ).run(userId, name);
  return getDb().prepare('SELECT * FROM collections WHERE id = ?').get(Number(info.lastInsertRowid));
}

// Inclui a contagem de gerações em cada coleção, pra mostrar na pílula de
// filtro sem precisar de uma segunda chamada.
export function listCollectionsForUser(userId) {
  return getDb().prepare(`
    SELECT c.id, c.name, c.created_at,
      (SELECT COUNT(*) FROM generations g WHERE g.collection_id = c.id) AS count
    FROM collections c
    WHERE c.user_id = ?
    ORDER BY c.created_at ASC
  `).all(userId);
}

export function getCollectionById(id) {
  return getDb().prepare('SELECT * FROM collections WHERE id = ?').get(id);
}

export function renameCollection(userId, collectionId, name) {
  getDb().prepare('UPDATE collections SET name = ? WHERE id = ? AND user_id = ?').run(name, collectionId, userId);
}

// Exclui a coleção mas NUNCA as gerações dentro dela — elas só voltam a
// ficar sem coleção (collection_id = NULL).
export function deleteCollection(userId, collectionId) {
  return withTransaction(() => {
    getDb().prepare('UPDATE generations SET collection_id = NULL WHERE collection_id = ? AND user_id = ?').run(collectionId, userId);
    getDb().prepare('DELETE FROM collections WHERE id = ? AND user_id = ?').run(collectionId, userId);
  });
}

// collectionId pode ser null (tira a geração de qualquer coleção). Quando
// não for null, confirma que a coleção é do mesmo usuário antes de mover —
// evita que alguém force um ID de coleção de outra conta.
export function moveGenerationToCollection(userId, generationId, collectionId) {
  if (collectionId != null) {
    const col = getDb().prepare('SELECT 1 FROM collections WHERE id = ? AND user_id = ?').get(collectionId, userId);
    if (!col) {
      const err = new Error('Coleção não encontrada');
      throw err;
    }
  }
  const info = getDb().prepare(
    'UPDATE generations SET collection_id = ? WHERE id = ? AND user_id = ?'
  ).run(collectionId, generationId, userId);
  if (info.changes === 0) {
    const err = new Error('Geração não encontrada');
    throw err;
  }
}

// ── Personagens (fotos de referência pra manter o mesmo rosto entre
// gerações) ──────────────────────────────────────────────────────────────
// Cada personagem é só um nome + UMA foto de referência já hospedada
// (mesma URL que os Studios já usam depois de um upload normal). O
// Studio usa essa URL como image_url/images_list ao chamar um modelo de
// "subject reference" da Muapi (ex: minimax-image-01-subject-reference
// pra Imagem, vidu-q2-reference pra Vídeo/Cinema) — nenhuma lógica nova
// de geração precisa disso, é só reaproveitar o fluxo de i2i/i2v que já
// existe.

export function createCharacter(userId, name, referenceImageUrl) {
  const info = getDb().prepare(
    'INSERT INTO characters (user_id, name, reference_image_url) VALUES (?, ?, ?)'
  ).run(userId, name, referenceImageUrl);
  return getDb().prepare('SELECT * FROM characters WHERE id = ?').get(Number(info.lastInsertRowid));
}

export function listCharactersForUser(userId) {
  return getDb().prepare(
    'SELECT * FROM characters WHERE user_id = ? ORDER BY created_at ASC'
  ).all(userId);
}

export function getCharacterById(id) {
  return getDb().prepare('SELECT * FROM characters WHERE id = ?').get(id);
}

export function deleteCharacter(userId, characterId) {
  getDb().prepare('DELETE FROM characters WHERE id = ? AND user_id = ?').run(characterId, userId);
}

// ── Subscriptions ──────────────────────────────────────────────────────

// Webhook idempotency: Stripe can (and does) redeliver the same event more
// than once. Every handler checks this first and skips if already seen —
// this is what stops a redelivered "invoice.paid" from granting the
// monthly tokens twice.
export function wasWebhookEventProcessed(stripeEventId) {
  return !!getDb().prepare('SELECT 1 FROM processed_webhook_events WHERE stripe_event_id = ?').get(stripeEventId);
}

export function markWebhookEventProcessed(stripeEventId) {
  getDb().prepare('INSERT OR IGNORE INTO processed_webhook_events (stripe_event_id) VALUES (?)').run(stripeEventId);
}

// Created once, right after Stripe confirms the subscription checkout.
// Created once, right after Stripe confirms the subscription checkout.
// Every new subscription starts with a 7-day trial, so status is always
// 'trialing' here — the webhook flips it to 'active' via
// markFirstChargeDone() once the first real charge goes through.
export function createSubscription(userId, stripeSubscriptionId, stripeCustomerId, plan, provider = 'stripe') {
  getDb().prepare(
    'INSERT INTO subscriptions (user_id, stripe_subscription_id, stripe_customer_id, plan, status, provider) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(userId, stripeSubscriptionId, stripeCustomerId, plan, 'trialing', provider);
}

export function getSubscriptionByStripeId(stripeSubscriptionId) {
  return getDb().prepare('SELECT * FROM subscriptions WHERE stripe_subscription_id = ?').get(stripeSubscriptionId);
}

// The one the user sees in /conta — their most recent active, trialing,
// or canceling-but-not-yet-ended subscription, if any.
export function getActiveSubscriptionForUser(userId) {
  return getDb().prepare(
    "SELECT * FROM subscriptions WHERE user_id = ? AND status IN ('trialing', 'active', 'canceling') ORDER BY created_at DESC LIMIT 1"
  ).get(userId);
}

export function updateSubscriptionStatus(stripeSubscriptionId, status) {
  getDb().prepare(
    "UPDATE subscriptions SET status = ?, updated_at = datetime('now') WHERE stripe_subscription_id = ?"
  ).run(status, stripeSubscriptionId);
}

// Called from the invoice.paid webhook handler — marks that this
// subscription has now been actually charged at least once, so the NEXT
// invoice.paid grants the full plan amount instead of (plan − trial bonus).
export function markFirstChargeDone(stripeSubscriptionId) {
  getDb().prepare(
    "UPDATE subscriptions SET first_charge_done = 1, status = 'active', updated_at = datetime('now') WHERE stripe_subscription_id = ? AND status = 'trialing'"
  ).run(stripeSubscriptionId);
}

// Lista para o Admin: cada assinatura com o e-mail e o saldo da pessoa.
export function getAllSubscribers() {
  return getDb().prepare(`
    SELECT s.id, s.user_id, u.email, u.credits_balance, s.plan, s.status, s.provider,
           s.first_charge_done, s.current_period_end, s.created_at, s.updated_at
    FROM subscriptions s
    JOIN users u ON u.id = s.user_id
    ORDER BY s.created_at DESC
  `).all();
}

// Compras avulsas (pacotes de VisuTokens pagos uma vez): uma linha por
// recarga, mais recente primeiro. amount está em reais.
export function getOneOffPurchases() {
  return getDb().prepare(`
    SELECT t.id, t.user_id, u.email, u.credits_balance, t.amount, t.description, t.created_at
    FROM transactions t
    JOIN users u ON u.id = t.user_id
    WHERE t.type = 'topup' AND t.description LIKE 'Recarga via %'
    ORDER BY t.created_at DESC, t.id DESC
  `).all();
}

// ---------------------------------------------------------------------------
// Proteção contra abuso (ataque de teste de cartões de 15–16/12/2026)
// ---------------------------------------------------------------------------
export function createEmailVerification(userId) {
  const token = crypto.randomBytes(24).toString('hex');
  getDb().prepare("INSERT INTO email_verifications (token, user_id, expires_at) VALUES (?, ?, datetime('now', '+2 days'))").run(token, userId);
  return token;
}

export function recentVerificationCount(userId, minutes = 10) {
  return getDb().prepare("SELECT COUNT(*) n FROM email_verifications WHERE user_id = ? AND created_at > datetime('now', ?)").get(userId, `-${Number(minutes)} minutes`).n;
}

// Confirma o e-mail a partir do link. Devolve o usuário ou null se o link for inválido/vencido.
export function consumeEmailVerification(token) {
  const db = getDb();
  const row = db.prepare("SELECT user_id FROM email_verifications WHERE token = ? AND expires_at > datetime('now')").get(String(token || ''));
  if (!row) return null;
  db.prepare('UPDATE users SET email_verified = 1 WHERE id = ?').run(row.user_id);
  db.prepare('DELETE FROM email_verifications WHERE user_id = ?').run(row.user_id);
  return getUserById(row.user_id);
}

export function deleteEmailVerification(token) {
  getDb().prepare('DELETE FROM email_verifications WHERE token = ?').run(String(token || ''));
}

// Dias de teste grátis. 0 = sem teste grátis (cobra na hora). Valor inválido = 0.
export function getTrialDays() {
  const n = Number(getSetting('trial_days', '0'));
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export function markEmailVerified(userId) {
  getDb().prepare('UPDATE users SET email_verified = 1 WHERE id = ?').run(userId);
}

export function isIpBlocked(ip) {
  if (!ip) return false;
  return !!getDb().prepare("SELECT 1 FROM blocked_ips WHERE ip = ? AND (until IS NULL OR until > datetime('now'))").get(ip);
}

export function blockIp(ip, hours, reason) {
  const until = hours ? `datetime('now', '+${Number(hours)} hours')` : 'NULL';
  getDb().prepare(`INSERT OR REPLACE INTO blocked_ips (ip, reason, until) VALUES (?, ?, ${until})`).run(ip, reason || null);
}

export function unblockIp(ip) {
  getDb().prepare('DELETE FROM blocked_ips WHERE ip = ?').run(ip);
}

// Registra um cartão recusado e devolve quantos esse IP teve na última hora.
export function recordCardFailure(ip, userId) {
  const db = getDb();
  db.prepare('INSERT INTO card_failures (ip, user_id) VALUES (?, ?)').run(ip || null, userId || null);
  return db.prepare("SELECT COUNT(*) n FROM card_failures WHERE ip = ? AND created_at > datetime('now', '-60 minutes')").get(ip || null).n;
}

export function countCardFailuresSince(minutes) {
  return getDb().prepare("SELECT COUNT(*) n FROM card_failures WHERE created_at > datetime('now', ?)").get(`-${Number(minutes)} minutes`).n;
}

export function countUsersSince(minutes) {
  return getDb().prepare("SELECT COUNT(*) n FROM users WHERE created_at > datetime('now', ?)").get(`-${Number(minutes)} minutes`).n;
}

export function isCardBlocked(first6, last4) {
  if (!first6 || !last4) return false;
  return !!getDb().prepare('SELECT 1 FROM blocked_cards WHERE card_key = ?').get(`${first6}-${last4}`);
}

export function addBlockedCard(key, note) {
  getDb().prepare('INSERT OR REPLACE INTO blocked_cards (card_key, note) VALUES (?, ?)').run(key, note || null);
}

export function removeBlockedCard(key) {
  getDb().prepare('DELETE FROM blocked_cards WHERE card_key = ?').run(key);
}

export function listBlocklist() {
  const db = getDb();
  return {
    ips: db.prepare("SELECT ip, reason, until, created_at FROM blocked_ips ORDER BY created_at DESC LIMIT 200").all(),
    cartoes: db.prepare('SELECT card_key, note, created_at FROM blocked_cards ORDER BY created_at DESC LIMIT 200').all(),
  };
}

export default getDb;

// ── Settings (admin-editable business config) ───────────────────────────

export function getSetting(key, fallback) {
  const row = getDb().prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

export function getAllSettings() {
  const rows = getDb().prepare('SELECT key, value FROM settings').all();
  const out = {};
  for (const r of rows) out[r.key] = r.value;
  return out;
}

export function setSetting(key, value) {
  getDb().prepare(
    "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now')) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')"
  ).run(key, String(value));
}

// Called after every successful admin upload (logo or carousel) — the
// site's <img>/<video> tags append ?v=<this> so the browser fetches the
// new file immediately instead of showing a cached old one.
export function bumpAssetsVersion() {
  const current = Number(getSetting('assets_version', '1'));
  setSetting('assets_version', String(current + 1));
  return current + 1;
}

// ── Plans (admin-editable subscription tiers) ────────────────────────────

export function getAllPlans() {
  return getDb().prepare('SELECT * FROM plans ORDER BY display_order ASC').all();
}

export function getPlanById(id) {
  return getDb().prepare('SELECT * FROM plans WHERE id = ?').get(id);
}

export function updatePlan(id, { name, amount_cents, tokens, promo_amount_cents }) {
  getDb().prepare(
    "UPDATE plans SET name = ?, amount_cents = ?, tokens = ?, promo_amount_cents = ?, updated_at = datetime('now') WHERE id = ?"
  ).run(name, amount_cents, tokens, promo_amount_cents ?? null, id);
}

// ── Admin: user management ───────────────────────────────────────────────

// Simple search by email substring — used by the admin panel, not
// exposed publicly.
export function searchUsers(query, limit = 25, offset = 0) {
  const q = `%${query || ''}%`;
  return getDb().prepare(
    'SELECT id, email, credits_balance, created_at, google_id, facebook_id FROM users WHERE email LIKE ? ORDER BY created_at DESC LIMIT ? OFFSET ?'
  ).all(q, limit, offset);
}

export function countUsers(query) {
  const q = `%${query || ''}%`;
  return getDb().prepare('SELECT COUNT(*) AS n FROM users WHERE email LIKE ?').get(q).n;
}

// Used by the Excel export — no pagination, every matching user at once.
export function searchAllUsers(query) {
  const q = `%${query || ''}%`;
  return getDb().prepare(
    'SELECT id, email, credits_balance, created_at, google_id, facebook_id FROM users WHERE email LIKE ? ORDER BY created_at DESC'
  ).all(q);
}

// Signed up but never started a subscription (trialing/active/canceling)
// — the audience for a "come back and subscribe" re-engagement email.
export function getUsersWithoutActiveSubscription() {
  return getDb().prepare(`
    SELECT u.id, u.email, u.created_at
    FROM users u
    WHERE NOT EXISTS (
      SELECT 1 FROM subscriptions s
      WHERE s.user_id = u.id AND s.status IN ('trialing', 'active', 'canceling')
    )
    ORDER BY u.created_at DESC
  `).all();
}

// Marketing audiences — each returns { id, email, created_at }[]. Used by
// the admin Marketing tab so Rafael can pick who a campaign goes to.
// Powers the admin "Erros" tab — every failed generation from the last
// 7 days, newest first, with the user's email so a pattern (or a single
// angry customer) is easy to spot.
// Powers the admin "Erros" tab — failed generations with the user's
// email so a pattern (or a single angry customer) is easy to spot.
// With no date, the last 7 days; with a specific "YYYY-MM-DD" date,
// just that one day (server's local day boundaries).
export function getRecentFailures({ days = 7, date } = {}) {
  const db = getDb();
  if (date) {
    return db.prepare(`
      SELECT g.id, g.model, g.kind, g.error_message, g.last_status_raw, g.created_at, u.email AS user_email
      FROM generations g
      JOIN users u ON u.id = g.user_id
      WHERE g.status = 'failed' AND date(g.created_at) = date(?)
      ORDER BY g.created_at DESC
    `).all(date);
  }
  return db.prepare(`
    SELECT g.id, g.model, g.kind, g.error_message, g.last_status_raw, g.created_at, u.email AS user_email
    FROM generations g
    JOIN users u ON u.id = g.user_id
    WHERE g.status = 'failed' AND g.created_at >= datetime('now', ?)
    ORDER BY g.created_at DESC
  `).all(`-${days} days`);
}

export function getDisabledModels() {
  try {
    return JSON.parse(getSetting('disabled_models', '[]'));
  } catch {
    return [];
  }
}

export function setDisabledModels(ids) {
  setSetting('disabled_models', JSON.stringify(Array.isArray(ids) ? ids : []));
}

export function getUsersBySegment(segment) {
  const db = getDb();
  switch (segment) {
    case 'all':
      return db.prepare('SELECT id, email, created_at FROM users ORDER BY created_at DESC').all();
    case 'active_subscription':
      return db.prepare(`
        SELECT DISTINCT u.id, u.email, u.created_at
        FROM users u
        JOIN subscriptions s ON s.user_id = u.id
        WHERE s.status IN ('trialing', 'active', 'canceling')
        ORDER BY u.created_at DESC
      `).all();
    case 'canceled_subscription':
      return db.prepare(`
        SELECT DISTINCT u.id, u.email, u.created_at
        FROM users u
        JOIN subscriptions s ON s.user_id = u.id
        WHERE s.status = 'canceled'
          AND NOT EXISTS (
            SELECT 1 FROM subscriptions s2
            WHERE s2.user_id = u.id AND s2.status IN ('trialing', 'active', 'canceling')
          )
        ORDER BY u.created_at DESC
      `).all();
    case 'no_subscription':
    default:
      return getUsersWithoutActiveSubscription();
  }
}

export function getUserTransactions(userId, limit = 100) {
  return getDb().prepare(
    'SELECT * FROM transactions WHERE user_id = ? ORDER BY created_at DESC LIMIT ?'
  ).all(userId, limit);
}

export function getUserGenerations(userId, limit = 100) {
  return getDb().prepare(
    'SELECT * FROM generations WHERE user_id = ? ORDER BY created_at DESC LIMIT ?'
  ).all(userId, limit);
}

export function getUserSubscriptionHistory(userId) {
  return getDb().prepare(
    'SELECT * FROM subscriptions WHERE user_id = ? ORDER BY created_at DESC'
  ).all(userId);
}

export function adminSetPassword(userId, passwordHash) {
  getDb().prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(passwordHash, userId);
}

// ── "Esqueci minha senha" ────────────────────────────────────────────────
// Token de uso único, expira em 1h. Guardamos só o token em si (não um
// hash dele) porque é gerado aleatoriamente com bastante entropia
// (32 bytes) e nunca é reutilizável depois de consumido — mesmo padrão
// simples usado no resto do projeto.

export function createPasswordResetToken(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString(); // 1 hora
  getDb().prepare(
    'INSERT INTO password_resets (token, user_id, expires_at) VALUES (?, ?, ?)'
  ).run(token, userId, expiresAt);
  return token;
}

// Devolve a linha do token só se ele existir, ainda não tiver sido usado,
// e ainda não tiver expirado — qualquer um desses três motivos faz
// retornar null, sem distinguir qual foi (não ajuda a pessoa atacante a
// saber se o token é "quase válido").
export function getValidPasswordResetToken(token) {
  const row = getDb().prepare('SELECT * FROM password_resets WHERE token = ?').get(token);
  if (!row || row.used) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) return null;
  return row;
}

export function consumePasswordResetToken(token) {
  getDb().prepare('UPDATE password_resets SET used = 1 WHERE token = ?').run(token);
}

// ── Notas fiscais a emitir ─────────────────────────────────────────────
// Registro idempotente (charge_id é único): chamar de novo para a mesma
// cobrança não cria linha duplicada. Devolve true se criou agora.
export function recordInvoiceCharge(row) {
  const info = getDb().prepare(
    `INSERT OR IGNORE INTO invoice_queue
       (charge_id, user_id, paid_at, amount_cents, description,
        customer_name, customer_document, customer_email, customer_phone)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    row.charge_id, row.user_id ?? null, row.paid_at, row.amount_cents, row.description || null,
    row.customer_name || null, row.customer_document || null, row.customer_email || null, row.customer_phone || null
  );
  return info.changes > 0;
}

export function hasInvoiceCharge(chargeId) {
  return !!getDb().prepare('SELECT 1 FROM invoice_queue WHERE charge_id = ?').get(chargeId);
}

// status: 'pending' | 'issued' | 'all'
export function listInvoiceQueue(status = 'pending') {
  const where = status === 'pending' ? 'WHERE issued = 0' : status === 'issued' ? 'WHERE issued = 1' : '';
  return getDb().prepare(`SELECT * FROM invoice_queue ${where} ORDER BY paid_at DESC, id DESC`).all();
}

export function countInvoiceQueue() {
  const rows = getDb().prepare('SELECT issued, COUNT(*) AS n FROM invoice_queue GROUP BY issued').all();
  const out = { pending: 0, issued: 0 };
  for (const r of rows) out[r.issued ? 'issued' : 'pending'] = r.n;
  return out;
}

export function setInvoiceIssued(id, issued, invoiceNumber, note) {
  return getDb().prepare(
    `UPDATE invoice_queue
        SET issued = ?, issued_at = CASE WHEN ? = 1 THEN datetime('now') ELSE NULL END,
            invoice_number = ?, note = ?
      WHERE id = ?`
  ).run(issued ? 1 : 0, issued ? 1 : 0, invoiceNumber || null, note || null, id).changes > 0;
}

export function getTransactionBySessionId(sessionId) {
  return getDb().prepare('SELECT * FROM transactions WHERE stripe_session_id = ? ORDER BY id DESC LIMIT 1').get(sessionId);
}
