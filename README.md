# AgentCore Payments — Agentic Commerce Checkout Demo

A minimal, fully CDK-managed demo of **Amazon Bedrock AgentCore payments for agentic commerce**: a shopping checkout where an AI-agent-style payment intent is created, the buyer approves it in the AgentCore-hosted widget, pays with Stripe (test mode), and the payment is authorized and captured.

The entire stack — the web app **and** the payments control plane (Payment Manager, connector, credential provider) — is defined in one AWS CDK stack and deploys with a single `cdk deploy`.

## Architecture

```
Browser ──HTTPS──▶ Lambda Web Function (Hono + hono/jsx SSR)
                     │
                     ├─ GET  /                  product page
                     ├─ GET  /checkout          approval widget + Stripe Payment Element
                     ├─ GET  /checkout/return   result page
                     ├─ GET  /checkout-client.js  browser bundle (esbuild)
                     └─ POST /api/*             AgentCore payments proxy (SigV4 via execution role)
                          │
                          ▼
              Bedrock AgentCore payments (us-east-1)
                ├─ PaymentManager
                ├─ PaymentConnector (Stripe)
                └─ PaymentCredentialProvider (EXTERNAL → own Secrets Manager)
                          │
                          ▼
                    Stripe (test mode)
```

Only three AWS-side actors: the Lambda Web Function, AgentCore payments, and Stripe.

## Prerequisites

- Node.js 24+, pnpm 9+
- AWS CLI credentials for an account in a [supported Region](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/agentcore-regions.html) — the stack deploys to **us-east-1** (agentic commerce is US/EU only)
- A Stripe **restricted key** (`rk_test_...`) — create one in the Stripe Dashboard under Developers → API keys → Create restricted key. Secret keys (`sk_`) are rejected by AgentCore.
- CDK bootstrap in the target account/Region: `pnpm --filter agentcore-checkout-infra exec cdk bootstrap aws://<account>/us-east-1`

## Deploy

```bash
pnpm install
pnpm build    # bundles app -> app/dist (server + browser client)

cd infra
STRIPE_RK='rk_test_...' STRIPE_PK='pk_test_...' \
  AWS_PROFILE=<profile> pnpm exec cdk deploy --require-approval never
```

The stack outputs `CheckoutUrl` — open it, click 購入, approve in the widget, and pay with Stripe test card `4242 4242 4242 4242`.

Notes:

- `STRIPE_RK` is written into the synthesized CFN template as a Secrets Manager secret value (visible via `cloudformation:GetTemplate`). Fine for test keys; for production, inject at deploy time or use a custom resource.
- `STRIPE_PK` is optional for the deploy, but the checkout page needs it to render the Payment Element. It is recorded on the credential provider as `PublishableKey`; per the [AgentCore docs](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/payments-stripe.html), `InitiatePaymentIntent` then returns it in `partnerIntentData` alongside `clientSecret`. Without a registered publishable key, `partnerIntentData` contains only `clientSecret`. The app also sets it as `STRIPE_PUBLISHABLE_KEY` and fills `partnerIntentData.publishableKey` server-side when the response lacks one. Publishable keys are public by Stripe design.
- The buyer approval URL expires in ~7 minutes and the payment mandate in ~15 — the app always issues a fresh approval URL right before use.

## Repository layout

```
app/    Hono + hono/jsx SSR app and /api/* payments proxy (esbuild bundles)
infra/  AWS CDK stack (TypeScript): WebFunction, IAM roles, PaymentManager,
        PaymentConnector, PaymentCredentialProvider, SecretsManager
```

## Known quirks worth knowing

- `aws-cdk-lib`'s bundled CloudFormation schema for `AWS::BedrockAgentCore::Payment*` predates agentic-commerce vendors. The generated union types silently drop `Stripe`/`PayPal`/`AmazonPay` members, producing an empty `ProviderConfigurationInput`. The stack works around this with `addPropertyOverride` using **CloudFormation PascalCase** property names (`StripeConfiguration`, not the API's `stripeConfiguration`). The `Stripe is not one of [...]` synth warnings are false positives — the server-side schema accepts them.
- The payments service role needs `bedrock-agentcore:TagResource`/`UntagResource` on `workload-identity/*` in addition to the documented permissions — PM creation tags the workload identity it provisions.
- Lambda Web Functions forward requests over internal HTTP, so `c.req.url` is `http://`. The `Host` header is validated by Lambda to be the endpoint domain — `parentOrigin` is built as `https://` + Host. Do not trust `X-Forwarded-Host`.

## Teardown

```bash
cd infra && AWS_PROFILE=<profile> pnpm exec cdk destroy
```

The Secrets Manager secret has the default `RETAIN` removal policy; delete `agentcore-checkout/stripe-restricted-key` manually if desired.

## License

MIT — see [LICENSE](LICENSE).
