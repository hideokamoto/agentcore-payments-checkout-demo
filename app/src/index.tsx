import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import type { Context } from 'hono'
import { readFile } from 'node:fs/promises'
import {
  BedrockAgentCoreClient,
  CreatePaymentIntentCommand,
  CreateBuyerApprovalUrlCommand,
  InitiatePaymentIntentCommand,
  AuthorizePaymentIntentCommand,
  GetPaymentIntentCommand,
} from '@aws-sdk/client-bedrock-agentcore'

const PAYMENT_MANAGER_ARN = process.env.PAYMENT_MANAGER_ARN ?? ''
const PAYMENT_CONNECTOR_ID = process.env.PAYMENT_CONNECTOR_ID ?? ''
const USER_ID = process.env.USER_ID ?? 'demo-buyer'
// Stripe publishable keys are public by design. InitiatePaymentIntent returns
// one in partnerIntentData only when it is registered on the credential
// provider; the app supplies it as a fallback when the response lacks one.
const STRIPE_PUBLISHABLE_KEY = process.env.STRIPE_PUBLISHABLE_KEY ?? ''
const ITEM = { sku: 'TEST-ITEM', name: 'AgentCore Lab Tee', price: '25.00' }

const client = new BedrockAgentCoreClient({})
const app = new Hono()

// Lambda Web Functions forwards requests over internal HTTP, so c.req.url is
// http://<endpoint-domain>. The Host header is validated by Lambda to be the
// endpoint domain; the public endpoint is always HTTPS. X-Forwarded-Host is
// client-controlled and must not be trusted (AWS docs).
const origin = (c: Context) => {
  const host = c.req.header('host') ?? ''
  const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)
  return `${isLocal ? 'http' : 'https'}://${host}`
}

const apiError = (c: Context, e: unknown) =>
  c.json({ error: e instanceof Error ? e.message : String(e) }, 502)

// ---------- API ----------

app.post('/api/checkout', async (c) => {
  try {
    const o = origin(c)
    const res = await client.send(
      new CreatePaymentIntentCommand({
        userId: USER_ID,
        paymentManagerArn: PAYMENT_MANAGER_ARN,
        paymentConnectorId: PAYMENT_CONNECTOR_ID,
        captureStrategy: 'INSTANT',
        checkoutDetails: {
          totalAmount: { value: ITEM.price, currency: 'USD' },
          lineItems: [
            {
              sku: ITEM.sku,
              quantity: 1,
              amount: { value: ITEM.price, currency: 'USD' },
            },
          ],
          returnUrl: o + '/checkout/return',
          merchant: { name: 'AgentCore Lab Store', website: o },
        },
      })
    )
    return c.json({ intentId: res.paymentIntent?.paymentIntentId })
  } catch (e) {
    return apiError(c, e)
  }
})

const intentParams = (c: Context) => ({
  userId: USER_ID,
  paymentManagerArn: PAYMENT_MANAGER_ARN,
  paymentIntentId: c.req.param('id'),
})

app.post('/api/intents/:id/approval-url', async (c) => {
  try {
    const res = await client.send(
      new CreateBuyerApprovalUrlCommand({
        ...intentParams(c),
        parentOrigin: origin(c),
      })
    )
    return c.json({
      buyerApprovalUrl: res.buyerApprovalUrl,
      expiresAt: res.expiresAt,
    })
  } catch (e) {
    return apiError(c, e)
  }
})

app.post('/api/intents/:id/initiate', async (c) => {
  try {
    const res = await client.send(new InitiatePaymentIntentCommand(intentParams(c)))
    const partnerIntentData = { ...(res.partnerIntentData ?? {}) } as Record<string, unknown>
    if (STRIPE_PUBLISHABLE_KEY && !partnerIntentData.publishableKey) {
      partnerIntentData.publishableKey = STRIPE_PUBLISHABLE_KEY
    }
    return c.json({
      partnerIntentReference: res.partnerIntentReference,
      partnerIntentData,
    })
  } catch (e) {
    return apiError(c, e)
  }
})

app.post('/api/intents/:id/authorize', async (c) => {
  try {
    const res = await client.send(new AuthorizePaymentIntentCommand(intentParams(c)))
    return c.json({
      status: res.paymentIntent?.status,
      capturedAmount: res.paymentIntent?.capturedAmount,
    })
  } catch (e) {
    return apiError(c, e)
  }
})

app.get('/api/intents/:id', async (c) => {
  try {
    const res = await client.send(new GetPaymentIntentCommand(intentParams(c)))
    const pi = res.paymentIntent
    return c.json({
      status: pi?.status,
      buyerApprovalStatus: pi?.buyerApprovalStatus,
      capturedAmount: pi?.capturedAmount,
      authorizedAmount: pi?.authorizedAmount,
      captures: pi?.captures,
    })
  } catch (e) {
    return apiError(c, e)
  }
})

// ---------- Pages ----------

const Layout = ({ title, children }: { title: string; children: any }) => (
  <html lang="ja">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>{title}</title>
      <script src="https://js.stripe.com/v3"></script>
      <style>{`
        body { font-family: system-ui, sans-serif; max-width: 640px; margin: 40px auto; padding: 0 16px; color: #222; }
        .card { border: 1px solid #ddd; border-radius: 12px; padding: 24px; margin: 16px 0; }
        .price { font-size: 28px; font-weight: 700; }
        button { padding: 12px 24px; font-size: 16px; border: 0; border-radius: 8px; background: #635bff; color: #fff; cursor: pointer; }
        button:disabled { opacity: .5; cursor: default; }
        #approval, #payment-element { border: 1px solid #ddd; border-radius: 8px; padding: 16px; margin: 16px 0; min-height: 40px; }
        .status { font-weight: 700; margin-top: 16px; }
        .muted { color: #777; font-size: 13px; }
        pre { background: #f6f6f6; padding: 12px; overflow-x: auto; font-size: 12px; }
      `}</style>
    </head>
    <body>{children}</body>
  </html>
)

app.get('/', (c) =>
  c.html(
    <Layout title="AgentCore Lab Store">
      <h1>AgentCore Lab Store</h1>
      <div class="card">
        <h2>{ITEM.name}</h2>
        <p class="price">${ITEM.price} USD</p>
        <p class="muted">sku: {ITEM.sku} / captured via Amazon Bedrock AgentCore payments (Stripe test mode)</p>
        <button id="buy">購入する</button>
      </div>
      <div id="msg" class="status"></div>
      <script dangerouslySetInnerHTML={{ __html: `
        document.getElementById('buy').onclick = async () => {
          const btn = document.getElementById('buy');
          btn.disabled = true;
          document.getElementById('msg').textContent = 'payment intent を作成中...';
          const res = await fetch('/api/checkout', { method: 'POST' });
          const data = await res.json();
          if (data.intentId) {
            location.href = '/checkout?intent=' + encodeURIComponent(data.intentId);
          } else {
            document.getElementById('msg').textContent = 'Error: ' + (data.error || res.status);
            btn.disabled = false;
          }
        };
      ` }} />
    </Layout>
  )
)

// Client bundle is emitted next to index.js. In Lambda the asset contents land
// flat in /var/task, so the sibling path wins there; ../dist covers tsx dev.
app.get('/checkout-client.js', async (c) => {
  for (const p of [
    new URL('./checkout-client.js', import.meta.url),
    new URL('../dist/checkout-client.js', import.meta.url),
  ]) {
    try {
      const js = await readFile(p)
      return c.body(js, 200, {
        'content-type': 'text/javascript; charset=utf-8',
        'cache-control': 'no-cache',
      })
    } catch {
      // try next candidate
    }
  }
  return c.text('checkout-client.js not built. run: npm run build', 500)
})

app.get('/checkout', (c) => {
  const intentId = c.req.query('intent') ?? ''
  return c.html(
    <Layout title="Checkout">
      <h1>Checkout</h1>
      <p class="muted">intent: {intentId}</p>
      <h2>1. Buyer Approval</h2>
      <div id="approval"></div>
      <h2>2. Payment (Stripe test card 4242 4242 4242 4242)</h2>
      <div id="payment-element"></div>
      <button id="pay" style="display:none">支払う</button>
      <div id="result" class="status"></div>
      <details><summary>debug</summary><pre id="raw"></pre></details>
      <script type="module" src="/checkout-client.js" />
    </Layout>
  )
})

app.get('/checkout/return', (c) => {
  const intentId = c.req.query('intent') ?? ''
  return c.html(
    <Layout title="Payment complete">
      <h1>Payment returned</h1>
      <div id="result" class="status">loading...</div>
      <p class="muted">intent: {intentId}</p>
      <pre id="raw"></pre>
      <script dangerouslySetInnerHTML={{ __html: `
        (async () => {
          const id = new URLSearchParams(location.search).get('intent');
          const res = await fetch('/api/intents/' + id);
          const data = await res.json();
          document.getElementById('raw').textContent = JSON.stringify(data, null, 2);
          document.getElementById('result').textContent =
            'status: ' + (data.status || '?') + ' / captured: ' +
            (data.capturedAmount ? data.capturedAmount.value + ' ' + data.capturedAmount.currency : '-');
        })();
      ` }} />
    </Layout>
  )
})

// ---------- serve ----------

const [host, port] = (process.env.AWS_LAMBDA_HTTP_ENDPOINT || 'localhost:3000').split(':')
serve({ fetch: app.fetch, port: Number(port), hostname: host })
console.log('listening on', host + ':' + port)
