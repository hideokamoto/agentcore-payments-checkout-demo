import { captureBuyerApproval } from '@aws/buyer-approval-sdk-agentcore-payments'

declare const Stripe: any

const intentId = new URLSearchParams(location.search).get('intent') ?? ''
const result = document.getElementById('result')
const raw = document.getElementById('raw')

const api = (path: string, body?: unknown) =>
  fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? '{}' : JSON.stringify(body),
  }).then((r) => r.json())

const show = (obj: unknown) => {
  if (raw) raw.textContent = JSON.stringify(obj, null, 2)
}

async function main() {
  try {
    if (!intentId) throw new Error('intent query param がありません')

    // 1. fresh approval URL (7min expiry, always issue right before use)
    const a = await api(`/api/intents/${intentId}/approval-url`)
    show(a)
    if (!a.buyerApprovalUrl) throw new Error(a.error || 'no approval url')

    // 2. buyer approval widget
    const approval = await captureBuyerApproval({
      container: document.getElementById('approval')!,
      buyerApprovalUrl: a.buyerApprovalUrl,
    })
    if (result) result.textContent = 'approval: ' + approval.status
    if (approval.status !== 'CONFIRMED') return

    // 3. initiate -> partnerIntentData
    const i = await api(`/api/intents/${intentId}/initiate`)
    show(i)
    const partner = i.partnerIntentData || {}
    const publishableKey = partner.publishableKey ?? partner.publishable_key
    const clientSecret = partner.clientSecret ?? partner.client_secret
    if (!publishableKey || !clientSecret) {
      if (result) result.textContent = 'partnerIntentData のキー名が想定と違います。raw を確認'
      return
    }

    // 4. Stripe Payment Element
    const stripe = Stripe(publishableKey)
    const elements = stripe.elements({ clientSecret })
    const pe = elements.create('payment')
    pe.mount('#payment-element')
    const btn = document.getElementById('pay') as HTMLButtonElement | null
    if (btn) {
      btn.style.display = 'inline-block'
      btn.onclick = async () => {
        btn.disabled = true
        const { error } = await stripe.confirmPayment({
          elements,
          confirmParams: { return_url: location.origin + '/checkout/return?intent=' + intentId },
          redirect: 'if_required',
        })
        if (error) {
          if (result) result.textContent = 'stripe error: ' + error.message
          btn.disabled = false
          return
        }
        // 5. authorize
        const az = await api(`/api/intents/${intentId}/authorize`)
        show(az)
        location.href = '/checkout/return?intent=' + intentId
      }
    }
  } catch (e) {
    if (result) result.textContent = 'error: ' + (e instanceof Error ? e.message : String(e))
  }
}

main()
