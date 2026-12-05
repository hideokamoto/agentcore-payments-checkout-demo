import * as path from 'node:path'
import * as cdk from 'aws-cdk-lib'
import * as iam from 'aws-cdk-lib/aws-iam'
import * as lambda from 'aws-cdk-lib/aws-lambda'
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager'
import {
  CfnPaymentManager,
  CfnPaymentConnector,
  CfnPaymentCredentialProvider,
} from 'aws-cdk-lib/aws-bedrockagentcore'

const PM_NAME = 'checkoutpm01'
const PROVIDER_NAME = 'stripe-external'
const CONNECTOR_NAME = 'stripe_external'
const WEB_FUNCTION_NAME = 'agentcore-checkout'

export class CheckoutStack extends cdk.Stack {
  constructor(scope: cdk.App, id: string, props?: cdk.StackProps) {
    super(scope, id, props)

    const region = this.region
    const account = this.account
    const stripeRk =
      (this.node.tryGetContext('stripeRk') as string | undefined) ??
      process.env.STRIPE_RK
    const stripePk =
      (this.node.tryGetContext('stripePk') as string | undefined) ??
      process.env.STRIPE_PK
    if (!stripeRk) {
      throw new Error('STRIPE_RK=rk_test_... を環境変数で渡してください（-c stripeRk= は cdk.context.json に残るため非推奨）')
    }

    // ---------- AgentCore payments: credential provider (EXTERNAL / Secrets Manager) ----------

    const stripeSecret = new secretsmanager.Secret(this, 'StripeRestrictedKey', {
      secretName: 'agentcore-checkout/stripe-restricted-key',
      description: 'Stripe restricted key for AgentCore payments credential provider',
      secretObjectValue: { restrictedKey: cdk.SecretValue.unsafePlainText(stripeRk) },
    })

    const credentialProvider = new CfnPaymentCredentialProvider(this, 'StripeCredentialProvider', {
      name: PROVIDER_NAME,
      credentialProviderVendor: 'Stripe',
    })
    // aws-cdk-lib's bundled CFN schema predates agentic-commerce vendors: the
    // generated union types only know coinbaseCdp/stripePrivy and silently drop
    // new members. addPropertyOverride injects raw template JSON, which must use
    // the CFN PascalCase member names (StripeConfiguration, not stripeConfiguration).
    credentialProvider.addPropertyOverride('ProviderConfigurationInput', {
      StripeConfiguration: {
        RestrictedKeySource: 'EXTERNAL',
        RestrictedKeyConfig: {
          SecretId: stripeSecret.secretArn,
          JsonKey: 'restrictedKey',
        },
        ...(stripePk ? { PublishableKey: stripePk } : {}),
      },
    })

    // ---------- AgentCore payments: service role (ResourceRetrievalRole) ----------

    const providerArn = `arn:aws:bedrock-agentcore:${region}:${account}:token-vault/default/paymentcredentialprovider/${PROVIDER_NAME}`

    const retrievalRole = new iam.Role(this, 'PaymentsResourceRetrievalRole', {
      roleName: 'AgentCorePaymentsCheckoutRetrievalRole',
      assumedBy: new iam.ServicePrincipal('bedrock-agentcore.amazonaws.com', {
        StringEquals: { 'aws:SourceAccount': account },
        ArnLike: {
          'aws:SourceArn': `arn:aws:bedrock-agentcore:${region}:${account}:payment-manager/${PM_NAME}-*`,
        },
      }),
      inlinePolicies: {
        AgentCorePaymentsBase: new iam.PolicyDocument({
          statements: [
            new iam.PolicyStatement({
              sid: 'WorkloadIdentityManagement',
              actions: [
                'bedrock-agentcore:CreateWorkloadIdentity',
                'bedrock-agentcore:DeleteWorkloadIdentity',
                'bedrock-agentcore:TagResource',
                'bedrock-agentcore:UntagResource',
              ],
              resources: [
                `arn:aws:bedrock-agentcore:${region}:${account}:workload-identity-directory/default`,
                `arn:aws:bedrock-agentcore:${region}:${account}:workload-identity-directory/default/workload-identity/*`,
              ],
            }),
            new iam.PolicyStatement({
              sid: 'WorkloadIdentityAccess',
              actions: ['bedrock-agentcore:GetWorkloadAccessToken'],
              resources: [
                `arn:aws:bedrock-agentcore:${region}:${account}:workload-identity-directory/default`,
                `arn:aws:bedrock-agentcore:${region}:${account}:workload-identity-directory/default/workload-identity/${PM_NAME}-*`,
              ],
            }),
            new iam.PolicyStatement({
              sid: 'PaymentTokenBaseAccess',
              actions: ['bedrock-agentcore:GetResourcePaymentToken'],
              resources: [
                `arn:aws:bedrock-agentcore:${region}:${account}:token-vault/default`,
                `arn:aws:bedrock-agentcore:${region}:${account}:token-vault/default/paymentcredentialprovider/*`,
                `arn:aws:bedrock-agentcore:${region}:${account}:workload-identity-directory/default`,
                `arn:aws:bedrock-agentcore:${region}:${account}:workload-identity-directory/default/workload-identity/${PM_NAME}-*`,
              ],
            }),
            new iam.PolicyStatement({
              sid: 'PaymentTokenAccess',
              actions: ['bedrock-agentcore:GetResourcePaymentToken'],
              resources: [providerArn],
            }),
            new iam.PolicyStatement({
              sid: 'SecretsManagerAccess',
              actions: ['secretsmanager:GetSecretValue'],
              resources: [
                `arn:aws:secretsmanager:${region}:${account}:secret:bedrock-agentcore-identity!default/payment/*`,
                stripeSecret.secretArn,
              ],
              conditions: {
                StringEquals: { 'aws:ResourceAccount': account },
              },
            }),
            new iam.PolicyStatement({
              sid: 'PaymentCredentialProviderProvisioning',
              actions: [
                'bedrock-agentcore:CreatePaymentCredentialProvider',
                'bedrock-agentcore:GetPaymentCredentialProvider',
                'bedrock-agentcore:TagResource',
              ],
              resources: [
                `arn:aws:bedrock-agentcore:${region}:${account}:token-vault/default`,
                `arn:aws:bedrock-agentcore:${region}:${account}:token-vault/default/paymentcredentialprovider/*`,
              ],
            }),
          ],
        }),
      },
    })

    // ---------- AgentCore payments: payment manager + connector ----------

    const paymentManager = new CfnPaymentManager(this, 'PaymentManager', {
      name: PM_NAME,
      authorizerType: 'AWS_IAM',
      roleArn: retrievalRole.roleArn,
      description: 'Checkout demo payment manager',
    })

    const connector = new CfnPaymentConnector(this, 'StripeConnector', {
      paymentManagerId: paymentManager.attrPaymentManagerId,
      connectorName: CONNECTOR_NAME,
      connectorType: 'Stripe',
      description: 'Stripe test connector',
    })
    connector.addResourceDependency(paymentManager)
    // Same stale-schema issue: the generated union only knows coinbaseCDP/
    // stripePrivy. Override uses CFN PascalCase member names.
    connector.addPropertyOverride('CredentialProviderConfigurations', [
      { Stripe: { CredentialProviderArn: credentialProvider.attrCredentialProviderArn } },
    ])

    // ---------- Lambda Web Function (Hono app) ----------

    const webRole = new iam.Role(this, 'WebFunctionRole', {
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
      managedPolicies: [iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaBasicExecutionRole')],
      inlinePolicies: {
        AgentCorePaymentsDataPlane: new iam.PolicyDocument({
          statements: [
            new iam.PolicyStatement({
              actions: [
                'bedrock-agentcore:CreatePaymentIntent',
                'bedrock-agentcore:CreateBuyerApprovalUrl',
                'bedrock-agentcore:InitiatePaymentIntent',
                'bedrock-agentcore:AuthorizePaymentIntent',
                'bedrock-agentcore:CapturePaymentIntent',
                'bedrock-agentcore:CancelPaymentIntent',
                'bedrock-agentcore:GetPaymentIntent',
              ],
              resources: [
                `arn:aws:bedrock-agentcore:${region}:${account}:payment-manager/*`,
              ],
            }),
          ],
        }),
      },
    })

    const webFunction = new lambda.WebFunction(this, 'CheckoutWebFunction', {
      webFunctionName: WEB_FUNCTION_NAME,
      code: lambda.WebFunctionCode.fromAssetToManagedBucket(
        path.join(__dirname, '..', '..', 'app', 'dist')
      ),
      runtime: lambda.WebFunctionRuntime.NODEJS_24_X,
      entryPoint: 'index.js',
      role: webRole,
      timeout: cdk.Duration.seconds(30),
      environment: {
        PAYMENT_MANAGER_ARN: paymentManager.attrPaymentManagerArn,
        PAYMENT_CONNECTOR_ID: connector.attrPaymentConnectorId,
        USER_ID: 'demo-buyer',
        STRIPE_PUBLISHABLE_KEY: stripePk ?? '',
      },
      defaultEndpointAuth: lambda.WebFunctionAuthType.APPLICATION_MANAGED,
    })

    // ---------- Outputs ----------

    new cdk.CfnOutput(this, 'CheckoutUrl', {
      value: `https://${webFunction.endpoint.domainName}`,
      description: 'Public URL of the checkout app',
    })
    new cdk.CfnOutput(this, 'PaymentManagerArn', {
      value: paymentManager.attrPaymentManagerArn,
    })
  }
}
