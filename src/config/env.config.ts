import dotenv from 'dotenv';

dotenv.config();

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export const env = {
  port: Number(process.env.PORT) || 3000,
  nodeEnv: process.env.NODE_ENV || 'development',
  mongodbUri: requireEnv('MONGODB_URI'),
  razorpayWebhookSecret: requireEnv('RAZORPAY_WEBHOOK_SECRET'),
  // Deliberately NOT requireEnv: the Gemini provider is optional — most of
  // the app (including the entire automated test suite) must keep working
  // without it. Only createGeminiProviderFromEnv() (gemini-llm-provider.service.ts)
  // enforces its presence, and only at the point something actually tries to
  // construct a real provider.
  geminiApiKey: process.env.GEMINI_API_KEY,
  // DEMO-ONLY, prototype mechanism — see docs/decision-contract.md §16. NOT
  // authentication: every request to POST /decisions resolves to this one
  // server-configured merchant, regardless of caller. Deliberately NOT
  // requireEnv for the same reason as geminiApiKey — only
  // resolveDemoMerchantId() (decision.controller.ts) enforces its presence,
  // at the point a request actually needs it.
  demoMerchantId: process.env.DEMO_MERCHANT_ID,
  // Optional — only required to construct a real RazorpaySdkOrderProvider
  // (src/services/razorpay-order-provider.service.ts), i.e. to actually call
  // the Razorpay Orders API. Never requireEnv, same reasoning as above: the
  // app and the entire automated test suite must keep working without real
  // Razorpay credentials. razorpayKeyId is safe to expose to a checkout
  // frontend (Razorpay's own convention); razorpayKeySecret must never leave
  // the server.
  razorpayKeyId: process.env.RAZORPAY_KEY_ID,
  razorpayKeySecret: process.env.RAZORPAY_KEY_SECRET,
  // Optional — only required to construct a real GroqLlmProvider
  // (src/services/groq-llm-provider.service.ts). Same reasoning as
  // geminiApiKey: never requireEnv, since most of the app (and the entire
  // automated test suite) must keep working without it. groqModel defaults
  // inside the provider itself if unset — see that file for the default.
  groqApiKey: process.env.GROQ_API_KEY,
  groqModel: process.env.GROQ_MODEL,
  // Optional — only required to sign/verify a real PaymentAuthorization (see
  // payment-authorization.service.ts's resolveAgentAuthorizationSecret()).
  // Never requireEnv, same reasoning as above: most of the app, and the
  // entire automated test suite (which injects its own fixed test secret),
  // must keep working without it.
  agentAuthorizationSecret: process.env.AGENT_AUTHORIZATION_SECRET,
};
