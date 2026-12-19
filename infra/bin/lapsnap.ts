#!/usr/bin/env node
/**
 * CDK app: `npm run synth -w @lapsnap/infra -- -c stage=dev`
 * Region defaults to ca-central-1 (Canadian data residency for racers' personal data).
 */
import { App, Validations } from 'aws-cdk-lib';
import { AwsSolutionsChecks } from 'cdk-nag';
import { LapSnapStack, type Stage } from '../lib/lapsnap-stack';

const app = new App();
const stage = (app.node.tryGetContext('stage') ?? 'dev') as string;
if (stage !== 'dev' && stage !== 'prod') throw new Error(`Unknown stage "${stage}" (dev | prod)`);

const contextOrigins =
  (app.node.tryGetContext('webOrigins') as string | undefined)?.split(',') ?? [];
const webOrigins: Record<Stage, string[]> = {
  // Dev always allows the local server, plus any hosted dev site (e.g. its Amplify domain).
  dev: ['http://localhost:3000', ...contextOrigins],
  prod: contextOrigins,
};

new LapSnapStack(app, `LapSnap-${stage}`, {
  stage,
  webOrigins: webOrigins[stage],
  emailDomain: app.node.tryGetContext('emailDomain') as string | undefined,
  alertEmail: app.node.tryGetContext('alertEmail') as string | undefined,
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION ?? 'ca-central-1',
  },
  terminationProtection: stage === 'prod',
});

Validations.of(app).addPlugins(new AwsSolutionsChecks(app, { verbose: true }));
