#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib'
import { CheckoutStack } from '../lib/checkout-stack'

const app = new cdk.App()

new CheckoutStack(app, 'CheckoutStack', {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: 'us-east-1',
  },
  description: 'AgentCore payments agentic-commerce checkout (Lambda Web Function + Hono)',
})
