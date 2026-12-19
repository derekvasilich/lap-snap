import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { App, Validations } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { AwsSolutionsChecks } from 'cdk-nag';
import { beforeAll, describe, expect, it } from 'vitest';
import cdkJson from '../cdk.json' with { type: 'json' };
import { LapSnapStack, type Stage } from '../lib/lapsnap-stack';

function synth(stage: Stage) {
  const outdir = mkdtempSync(join(tmpdir(), 'lapsnap-cdk-'));
  const app = new App({ outdir, context: cdkJson.context });
  const stack = new LapSnapStack(app, `Test-${stage}`, {
    stage,
    webOrigins: ['https://lapsnap.example'],
    env: { account: '123456789012', region: 'ca-central-1' },
  });
  Validations.of(app).addPlugins(new AwsSolutionsChecks(app));
  let synthError: unknown = null;
  try {
    app.synth();
  } catch (err) {
    synthError = err;
  }
  const reportPath = join(outdir, 'validation-report.json');
  const report = existsSync(reportPath) ? readFileSync(reportPath, 'utf8') : '';
  // Read the template from the assembly: Template.fromStack would re-synthesize and throw.
  const template = Template.fromJSON(
    JSON.parse(readFileSync(join(outdir, stack.templateFile), 'utf8')) as Record<string, unknown>,
  );
  return { template, synthError, report };
}

interface ValidationReport {
  pluginReports: {
    violations: {
      ruleName: string;
      severity: string;
      violatingConstructs: { constructPath: string }[];
    }[];
  }[];
}

/** "AwsSolutions-XYZ (severity) at Construct/Path" for every unacknowledged violation. */
function violations(report: string): string[] {
  if (!report) return [];
  return (JSON.parse(report) as ValidationReport).pluginReports.flatMap((plugin) =>
    plugin.violations.flatMap((v) =>
      v.violatingConstructs.map((c) => `${v.ruleName} (${v.severity}) at ${c.constructPath}`),
    ),
  );
}

describe.each<Stage>(['dev', 'prod'])('%s stack', (stage) => {
  let template: Template;
  let synthError: unknown;
  let report: string;

  beforeAll(() => {
    ({ template, synthError, report } = synth(stage));
  });

  it('passes cdk-nag AwsSolutions checks', () => {
    expect(violations(report)).toEqual([]);
    expect(synthError).toBeNull();
  });

  it('runs Aurora Serverless v2 PostgreSQL with the Data API, encrypted', () => {
    template.hasResourceProperties('AWS::RDS::DBCluster', {
      Engine: 'aurora-postgresql',
      EngineVersion: Match.stringLikeRegexp('^17\\.'),
      EnableHttpEndpoint: true,
      StorageEncrypted: true,
      DatabaseName: 'lapsnap',
      DeletionProtection: stage === 'prod',
      ServerlessV2ScalingConfiguration: Match.objectLike({
        MinCapacity: stage === 'prod' ? 0.5 : 0,
      }),
    });
    template.hasResourceProperties('AWS::RDS::DBInstance', { DBInstanceClass: 'db.serverless' });
  });

  it('has no NAT gateway or internet gateway', () => {
    template.resourceCountIs('AWS::EC2::NatGateway', 0);
    template.resourceCountIs('AWS::EC2::InternetGateway', 0);
  });

  it('keeps every bucket private, encrypted and TLS-only', () => {
    const buckets = template.findResources('AWS::S3::Bucket');
    expect(Object.keys(buckets)).toHaveLength(4);
    for (const bucket of Object.values(buckets)) {
      expect(bucket.Properties.PublicAccessBlockConfiguration).toEqual({
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      });
      expect(bucket.Properties.BucketEncryption).toBeDefined();
      expect(bucket.DeletionPolicy).toBe(stage === 'prod' ? 'Retain' : 'Delete');
    }
    const policies = Object.values(template.findResources('AWS::S3::BucketPolicy'));
    expect(policies).toHaveLength(4);
    for (const policy of policies) {
      expect(JSON.stringify(policy)).toContain('aws:SecureTransport');
    }
  });

  it('allows browser uploads and downloads on the originals bucket only from the web app', () => {
    template.hasResourceProperties('AWS::S3::Bucket', {
      CorsConfiguration: {
        CorsRules: [
          Match.objectLike({
            AllowedMethods: ['PUT', 'GET'],
            AllowedOrigins: ['https://lapsnap.example'],
          }),
        ],
      },
    });
  });

  it('serves previews through CloudFront with origin access control', () => {
    template.resourceCountIs('AWS::CloudFront::OriginAccessControl', 1);
    template.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        DefaultCacheBehavior: Match.objectLike({ ViewerProtocolPolicy: 'redirect-to-https' }),
      }),
    });
  });

  it('feeds the import Lambda from SQS with a dead-letter queue and partial batch failures', () => {
    template.hasResourceProperties('AWS::SQS::Queue', {
      VisibilityTimeout: 720,
      RedrivePolicy: Match.objectLike({ maxReceiveCount: 3 }),
    });
    template.hasResourceProperties('AWS::Lambda::EventSourceMapping', {
      FunctionResponseTypes: ['ReportBatchItemFailures'],
      ScalingConfig: { MaximumConcurrency: 2 },
    });
    template.hasResourceProperties('AWS::Lambda::Function', {
      Runtime: 'nodejs24.x',
      Architectures: ['arm64'],
      Timeout: 120,
      Environment: {
        Variables: Match.objectLike({
          DB_NAME: 'lapsnap',
          DB_CLUSTER_ARN: Match.anyValue(),
          DB_SECRET_ARN: Match.anyValue(),
          RAW_PAYLOAD_BUCKET: Match.anyValue(),
        }),
      },
    });
  });

  it('processes photos from SQS with sharp for arm64, reading originals and writing derivatives', () => {
    template.hasResourceProperties('AWS::SQS::Queue', {
      VisibilityTimeout: 360,
      RedrivePolicy: Match.objectLike({ maxReceiveCount: 3 }),
    });
    template.hasResourceProperties('AWS::Lambda::EventSourceMapping', {
      FunctionResponseTypes: ['ReportBatchItemFailures'],
      ScalingConfig: { MaximumConcurrency: 10 },
    });
    template.hasResourceProperties('AWS::Lambda::Function', {
      Architectures: ['arm64'],
      MemorySize: 2048,
      Timeout: 60,
      Environment: {
        Variables: Match.objectLike({
          ORIGINALS_BUCKET: Match.anyValue(),
          DERIVATIVES_BUCKET: Match.anyValue(),
          DEFAULT_TIME_ZONE: 'America/Toronto',
        }),
      },
    });
  });

  it('tags photos in a Python container and solves galleries one at a time (FIFO)', () => {
    template.hasResourceProperties('AWS::SQS::Queue', {
      FifoQueue: true,
      FifoThroughputLimit: 'perMessageGroupId',
      DeduplicationScope: 'messageGroup',
      RedrivePolicy: Match.objectLike({ maxReceiveCount: 3 }),
    });
    template.hasResourceProperties('AWS::Lambda::Function', {
      PackageType: 'Image',
      Architectures: ['arm64'],
      MemorySize: 3008,
      ImageConfig: { Command: ['lapsnap_tagging.handler.tagging_handler'] },
      Environment: {
        Variables: Match.objectLike({
          SOLVE_QUEUE_URL: Match.anyValue(),
          ORIGINALS_BUCKET: Match.anyValue(),
          DB_CLUSTER_ARN: Match.anyValue(),
          KIT_MODELS_DIR: '/opt/kit-models',
        }),
      },
    });
    template.hasResourceProperties('AWS::Lambda::Function', {
      ImageConfig: { Command: ['lapsnap_tagging.handler.solve_handler'] },
    });
    template.hasResourceProperties('AWS::Lambda::EventSourceMapping', {
      FunctionResponseTypes: ['ReportBatchItemFailures'],
      ScalingConfig: { MaximumConcurrency: 20 },
    });
    // Processed photos are handed to plate reading.
    template.hasResourceProperties('AWS::Lambda::Function', {
      MemorySize: 2048,
      Environment: { Variables: Match.objectLike({ TAGGING_QUEUE_URL: Match.anyValue() }) },
    });
    template.hasOutput('SolveQueueUrl', Match.anyValue());
  });

  it('gives the web server a compute role for uploads and the photo queue', () => {
    template.hasResourceProperties('AWS::IAM::Role', {
      AssumeRolePolicyDocument: Match.objectLike({
        Statement: [Match.objectLike({ Principal: { Service: 'amplify.amazonaws.com' } })],
      }),
    });
    template.hasOutput('WebComputeRoleArn', Match.anyValue());
    template.hasOutput('PhotoQueueUrl', Match.anyValue());
  });

  it('deletes expired kit fingerprints daily', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      Description: 'Delete kit fingerprints in galleries published over 30 days ago',
      ImageConfig: { Command: ['lapsnap_tagging.handler.purge_handler'] },
    });
    template.hasResourceProperties('AWS::Events::Rule', {
      ScheduleExpression: 'cron(30 8 * * ? *)',
      State: 'ENABLED',
    });
  });

  it('pays photographers daily from a Lambda with the Stripe key in Secrets Manager', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      Timeout: 300,
      Environment: { Variables: Match.objectLike({ STRIPE_SECRET_ARN: Match.anyValue() }) },
    });
    template.hasResourceProperties('AWS::Events::Rule', {
      ScheduleExpression: 'cron(0 14 * * ? *)',
      State: 'ENABLED',
    });
    template.resourceCountIs('AWS::SecretsManager::Secret', 2);
    template.hasOutput('StripeSecretArn', Match.anyValue());
  });

  it('runs migrations on deploy', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      Environment: { Variables: Match.objectLike({ MIGRATIONS_FOLDER: '/var/task/drizzle' }) },
    });
    template.resourceCountIs('Custom::Trigger', 1);
  });

  it('supports in-app SRP and managed login (code flow, no client secret)', () => {
    // Accounts are for photographers, who get paid: an authenticator app is required.
    template.hasResourceProperties('AWS::Cognito::UserPool', {
      UsernameAttributes: ['email'],
      AutoVerifiedAttributes: ['email'],
      MfaConfiguration: 'ON',
      // Email codes wait for the SES domain (see below).
      EnabledMfas: Match.arrayEquals(['SMS_MFA', 'SOFTWARE_TOKEN_MFA']),
    });
    template.hasResourceProperties('AWS::Cognito::UserPoolClient', {
      GenerateSecret: false,
      ExplicitAuthFlows: Match.arrayWith(['ALLOW_USER_SRP_AUTH']),
      AllowedOAuthFlows: ['code'],
      AllowedOAuthScopes: ['openid', 'email', 'profile'],
      CallbackURLs: ['https://lapsnap.example/auth/callback'],
      LogoutURLs: ['https://lapsnap.example'],
      PreventUserExistenceErrors: 'ENABLED',
    });
    template.resourceCountIs('AWS::Cognito::UserPoolDomain', 1);
  });

  it('grants Lambdas Data API access', () => {
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({ Action: Match.arrayWith(['rds-data:ExecuteStatement']) }),
        ]),
      },
    });
  });
});

it('requires web origins', () => {
  expect(
    () =>
      new LapSnapStack(new App(), 'NoOrigins', {
        stage: 'prod',
        webOrigins: [],
        env: { account: '123456789012', region: 'ca-central-1' },
      }),
  ).toThrow(/webOrigins is required/);
});

it('emails the alert address when anything fails for good', () => {
  const outdir = mkdtempSync(join(tmpdir(), 'lapsnap-cdk-'));
  const stack = new LapSnapStack(new App({ outdir, context: cdkJson.context }), 'WithAlerts', {
    stage: 'dev',
    webOrigins: ['https://lapsnap.example'],
    alertEmail: 'alerts@lapsnap.example',
    env: { account: '123456789012', region: 'ca-central-1' },
  });
  const template = Template.fromStack(stack);
  template.hasResourceProperties('AWS::SNS::Subscription', {
    Protocol: 'email',
    Endpoint: 'alerts@lapsnap.example',
  });
  // A dead-letter alarm per queue, plus the two scheduled jobs.
  template.resourceCountIs('AWS::CloudWatch::Alarm', 6);
  template.hasResourceProperties('AWS::CloudWatch::Alarm', {
    MetricName: 'ApproximateNumberOfMessagesVisible',
    Threshold: 1,
    AlarmActions: [Match.objectLike({ Ref: Match.stringLikeRegexp('Alerts') })],
  });
  template.hasResourceProperties('AWS::CloudWatch::Alarm', { MetricName: 'Errors' });
});

it('sends buyer emails from the SES-verified domain, when one is given', () => {
  const outdir = mkdtempSync(join(tmpdir(), 'lapsnap-cdk-'));
  const stack = new LapSnapStack(new App({ outdir, context: cdkJson.context }), 'WithEmail', {
    stage: 'dev',
    webOrigins: ['https://lapsnap.example'],
    emailDomain: 'lapsnap.example',
    env: { account: '123456789012', region: 'ca-central-1' },
  });
  const template = Template.fromStack(stack);
  template.hasResourceProperties('AWS::SES::EmailIdentity', { EmailIdentity: 'lapsnap.example' });
  template.hasResourceProperties('AWS::IAM::Policy', {
    PolicyDocument: {
      Statement: Match.arrayWith([
        Match.objectLike({ Action: Match.arrayWith(['ses:SendEmail']) }),
      ]),
    },
  });
  template.hasOutput('EmailDkimRecord1', Match.anyValue());
  // Sign-in emails (and email sign-in codes) go through the same domain.
  template.hasResourceProperties('AWS::Cognito::UserPool', {
    MfaConfiguration: 'ON',
    EnabledMfas: Match.arrayEquals(['SMS_MFA', 'SOFTWARE_TOKEN_MFA', 'EMAIL_OTP']),
    EmailConfiguration: Match.objectLike({
      EmailSendingAccount: 'DEVELOPER',
      From: 'LapSnap <no-reply@lapsnap.example>',
    }),
  });
});
