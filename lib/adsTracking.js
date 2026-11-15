// Eventos de conversão do OpenAI/ChatGPT Ads (pixel "oaiq", instalado no layout).
// Nunca quebra a tela: se o pixel não carregou (bloqueador de anúncios, por
// exemplo), simplesmente não faz nada.
function eventId() {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
}

export function trackAds(eventName, data) {
  try {
    if (typeof window === 'undefined' || typeof window.oaiq !== 'function') return;
    window.oaiq('measure', eventName, data, { event_id: eventId() });
  } catch {
    /* ignora */
  }
}

// Cadastro concluído.
export function trackSignup() {
  trackAds('registration_completed', { type: 'customer_action' });
}

// Assinatura criada: com período grátis conta também como início de teste.
export function trackSubscription(planId, hasTrial) {
  if (hasTrial) trackAds('trial_started', { type: 'plan_enrollment', plan_id: String(planId) });
  trackAds('subscription_created', { type: 'plan_enrollment', plan_id: String(planId) });
}

// Compra avulsa (pacote de VisuTokens). Valor em centavos, inteiro.
export function trackPurchase(amountCents) {
  trackAds('order_created', { type: 'contents', amount: Math.round(amountCents), currency: 'BRL' });
}
