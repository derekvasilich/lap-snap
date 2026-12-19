/**
 * LapSnap infrastructure for one stage (dev / prod).
 *
 * Database: Aurora Serverless v2 PostgreSQL with the RDS Data API. Everything talks to it over
 * HTTPS through the Data API, so Lambdas stay out of the VPC (no NAT gateway, no RDS Proxy) and
 * Amplify-hosted pages can reach it too. The VPC exists only because Aurora requires one: it has
 * isolated subnets and no internet path at all.
 */
import { fileURLToPath } from 'node:url';
import {
  CfnOutput,
  Duration,
  RemovalPolicy,
  Stack,
  Tags,
  type StackProps,
  aws_cloudfront as cloudfront,
  aws_cloudwatch as cloudwatch,
  aws_cloudwatch_actions as cwActions,
  aws_cloudfront_origins as origins,
  aws_cognito as cognito,
  aws_ec2 as ec2,
  aws_ecr_assets as ecrAssets,
  aws_events as events,
  aws_events_targets as targets,
  aws_iam as iam,
  aws_lambda as lambda,
  aws_lambda_event_sources as eventSources,
  aws_lambda_nodejs as nodejs,
  aws_logs as logs,
  aws_rds as rds,
  aws_s3 as s3,
  aws_secretsmanager as secretsmanager,
  aws_ses as ses,
  aws_sns as sns,
  aws_sns_subscriptions as subscriptions,
  aws_sqs as sqs,
  triggers,
  Validations,
  type Acknowledgment,
} from 'aws-cdk-lib';
import type { Construct } from 'constructs';

export type Stage = 'dev' | 'prod';

export interface LapSnapStackProps extends StackProps {
  stage: Stage;
  /** Browser origins allowed to upload photos directly to S3 (presigned PUTs). */
  webOrigins: string[];
  /**
   * Domain buyer emails are sent from (e.g. lapsnap.ca). Creates the SES identity; add the DKIM
   * records it outputs to DNS. Optional until the domain is decided.
   */
  emailDomain?: string;
  /** Who's emailed when something fails (an import, upload, tagging run or payout). */
  alertEmail?: string;
}

export interface StageSettings {
  /** 0 lets the database pause when idle (first query after a pause takes ~15 s). */
  minCapacity: number;
  maxCapacity: number;
  autoPause?: Duration;
  protectData: boolean;
  backupDays: number;
}

export const STAGE_SETTINGS: Record<Stage, StageSettings> = {
  dev: {
    minCapacity: 0,
    maxCapacity: 2,
    autoPause: Duration.minutes(10),
    protectData: false,
    backupDays: 1,
  },
  prod: { minCapacity: 0.5, maxCapacity: 8, protectData: true, backupDays: 14 },
};

export const DATABASE_NAME = 'lapsnap';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const ingestHandler = (name: string) =>
  fileURLToPath(new URL(`../../services/ingest/src/handlers/${name}.ts`, import.meta.url));
const taggingDir = fileURLToPath(new URL('../../services/tagging', import.meta.url));
const mediaHandler = (name: string) =>
  fileURLToPath(new URL(`../../services/media/src/handlers/${name}.ts`, import.meta.url));
const paymentsHandler = (name: string) =>
  fileURLToPath(new URL(`../../services/payments/src/handlers/${name}.ts`, import.meta.url));

/** Must match the sharp version in package-lock.json. */
export const SHARP_VERSION = '0.35.6';

/** ESM bundles that still load CommonJS dependencies (pg, drizzle) need a `require`. */
const ESM_BUNDLING: nodejs.BundlingOptions = {
  format: nodejs.OutputFormat.ESM,
  target: 'node24',
  mainFields: ['module', 'main'],
  banner:
    "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  // The runtime provides the AWS SDK; pg-native is an optional pg add-on we don't use.
  externalModules: ['@aws-sdk/*', 'pg-native'],
  sourceMap: true,
};

export class LapSnapStack extends Stack {
  readonly cluster: rds.DatabaseCluster;
  readonly importQueue: sqs.Queue;
  readonly photoQueue: sqs.Queue;
  readonly taggingQueue: sqs.Queue;
  readonly solveQueue: sqs.Queue;

  constructor(scope: Construct, id: string, props: LapSnapStackProps) {
    super(scope, id, props);
    const { stage } = props;
    const settings = STAGE_SETTINGS[stage];
    if (props.webOrigins.length === 0) {
      throw new Error(
        `webOrigins is required for ${stage} (e.g. -c webOrigins=https://lapsnap.ca)`,
      );
    }
    const removalPolicy = settings.protectData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY;
    Tags.of(this).add('project', 'lapsnap');
    Tags.of(this).add('stage', stage);

    // ── Network (Aurora requires a VPC; nothing else lives in it) ──────────────────────────
    const vpc = new ec2.Vpc(this, 'Vpc', {
      maxAzs: 2,
      natGateways: 0,
      subnetConfiguration: [
        { name: 'database', subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 24 },
      ],
    });
    vpc.addFlowLog('FlowLog', {
      destination: ec2.FlowLogDestination.toCloudWatchLogs(
        new logs.LogGroup(this, 'FlowLogs', {
          retention: logs.RetentionDays.ONE_MONTH,
          removalPolicy: RemovalPolicy.DESTROY,
        }),
      ),
    });

    // ── Database ──────────────────────────────────────────────────────────────────────────
    this.cluster = new rds.DatabaseCluster(this, 'Database', {
      engine: rds.DatabaseClusterEngine.auroraPostgres({
        version: rds.AuroraPostgresEngineVersion.VER_17_5,
      }),
      writer: rds.ClusterInstance.serverlessV2('writer'),
      serverlessV2MinCapacity: settings.minCapacity,
      serverlessV2MaxCapacity: settings.maxCapacity,
      serverlessV2AutoPauseDuration: settings.autoPause,
      enableDataApi: true,
      iamAuthentication: true,
      defaultDatabaseName: DATABASE_NAME,
      credentials: rds.Credentials.fromGeneratedSecret('lapsnap_admin'),
      storageEncrypted: true,
      deletionProtection: settings.protectData,
      removalPolicy: settings.protectData ? RemovalPolicy.SNAPSHOT : RemovalPolicy.DESTROY,
      backup: { retention: Duration.days(settings.backupDays) },
      cloudwatchLogsExports: ['postgresql'],
      cloudwatchLogsRetention: logs.RetentionDays.ONE_MONTH,
      vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
    });
    const dbEnv = {
      DB_CLUSTER_ARN: this.cluster.clusterArn,
      DB_SECRET_ARN: this.cluster.secret!.secretArn,
      DB_NAME: DATABASE_NAME,
    };

    // ── Storage ───────────────────────────────────────────────────────────────────────────
    const accessLogs = new s3.Bucket(this, 'AccessLogs', {
      ...privateBucket(removalPolicy),
      lifecycleRules: [{ expiration: Duration.days(90) }],
    });
    const bucket = (id: string, extra: Partial<s3.BucketProps> = {}) =>
      new s3.Bucket(this, id, {
        ...privateBucket(removalPolicy),
        serverAccessLogsBucket: accessLogs,
        serverAccessLogsPrefix: `${id}/`,
        ...extra,
      });

    /** Full-resolution photos. Never public: buyers download through short-lived signed URLs. */
    const originals = bucket('Originals', {
      cors: [
        {
          // PUT: browser uploads. GET: buyers' browsers fetch bought originals (Save to Photos,
          // and Download all, which zips them in the browser).
          allowedMethods: [s3.HttpMethods.PUT, s3.HttpMethods.GET],
          allowedOrigins: props.webOrigins,
          allowedHeaders: ['*'],
          exposedHeaders: ['ETag'],
          maxAge: 3600,
        },
      ],
      lifecycleRules: [
        { abortIncompleteMultipartUploadAfter: Duration.days(2) },
        {
          transitions: [
            {
              storageClass: s3.StorageClass.INTELLIGENT_TIERING,
              transitionAfter: Duration.days(0),
            },
          ],
        },
      ],
    });
    /** Watermarked previews and thumbnails, served through CloudFront. */
    const derivatives = bucket('Derivatives');
    /** Exact copies of every results document we import, so parsers can be re-run. */
    const rawPayloads = bucket('RawPayloads', {
      lifecycleRules: [
        {
          transitions: [
            {
              storageClass: s3.StorageClass.INTELLIGENT_TIERING,
              transitionAfter: Duration.days(0),
            },
          ],
        },
      ],
    });

    const cdn = new cloudfront.Distribution(this, 'DerivativesCdn', {
      comment: `LapSnap ${stage} photo previews`,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(derivatives),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
      },
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
    });

    // ── Results import ────────────────────────────────────────────────────────────────────
    const importTimeout = Duration.minutes(2);
    const importDlq = new sqs.Queue(this, 'ImportDlq', {
      retentionPeriod: Duration.days(14),
      enforceSSL: true,
      encryption: sqs.QueueEncryption.SQS_MANAGED,
    });
    this.importQueue = new sqs.Queue(this, 'ImportQueue', {
      // AWS guidance: at least 6× the consumer's timeout.
      visibilityTimeout: Duration.seconds(importTimeout.toSeconds() * 6),
      deadLetterQueue: { queue: importDlq, maxReceiveCount: 3 },
      enforceSSL: true,
      encryption: sqs.QueueEncryption.SQS_MANAGED,
    });

    const importFn = new nodejs.NodejsFunction(this, 'ImportResults', {
      description:
        'Fetch results from timing platforms, archive raw payloads, persist with race context',
      entry: ingestHandler('import-results'),
      projectRoot: repoRoot,
      depsLockFilePath: `${repoRoot}package-lock.json`,
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 1024,
      timeout: importTimeout,
      environment: {
        ...dbEnv,
        RAW_PAYLOAD_BUCKET: rawPayloads.bucketName,
        NODE_OPTIONS: '--enable-source-maps',
      },
      bundling: ESM_BUNDLING,
      logGroup: new logs.LogGroup(this, 'ImportResultsLogs', {
        retention: logs.RetentionDays.THREE_MONTHS,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
    });
    importFn.addEventSource(
      new eventSources.SqsEventSource(this.importQueue, {
        batchSize: 5,
        reportBatchItemFailures: true,
        // Be gentle with timing platforms and the database.
        maxConcurrency: 2,
      }),
    );
    this.cluster.grantDataApiAccess(importFn);
    rawPayloads.grantPut(importFn);

    // ── Migrations: run on every deploy, before the import Lambda is updated ──────────────
    const migrateFn = new nodejs.NodejsFunction(this, 'Migrate', {
      description: 'Apply database migrations over the Data API',
      entry: ingestHandler('migrate'),
      projectRoot: repoRoot,
      depsLockFilePath: `${repoRoot}package-lock.json`,
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 512,
      timeout: Duration.minutes(5),
      environment: { ...dbEnv, MIGRATIONS_FOLDER: '/var/task/drizzle' },
      bundling: {
        ...ESM_BUNDLING,
        commandHooks: {
          beforeBundling: () => [],
          beforeInstall: () => [],
          afterBundling: (inputDir, outputDir) => [
            `cp -R "${inputDir}/packages/db/drizzle" "${outputDir}/drizzle"`,
          ],
        },
      },
      logGroup: new logs.LogGroup(this, 'MigrateLogs', {
        retention: logs.RetentionDays.THREE_MONTHS,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
    });
    this.cluster.grantDataApiAccess(migrateFn);
    new triggers.Trigger(this, 'MigrateOnDeploy', {
      handler: migrateFn,
      timeout: Duration.minutes(5),
      executeAfter: [this.cluster],
      executeBefore: [importFn],
    });

    // ── Photo processing: EXIF, watermarked previews, thumbnails ───────────────────────────
    const processTimeout = Duration.minutes(1);
    const photoDlq = new sqs.Queue(this, 'PhotoDlq', {
      retentionPeriod: Duration.days(14),
      enforceSSL: true,
      encryption: sqs.QueueEncryption.SQS_MANAGED,
    });
    this.photoQueue = new sqs.Queue(this, 'PhotoQueue', {
      visibilityTimeout: Duration.seconds(processTimeout.toSeconds() * 6),
      deadLetterQueue: { queue: photoDlq, maxReceiveCount: 3 },
      enforceSSL: true,
      encryption: sqs.QueueEncryption.SQS_MANAGED,
    });
    const processFn = new nodejs.NodejsFunction(this, 'ProcessPhoto', {
      description: 'Read photo EXIF, write watermarked previews and thumbnails',
      entry: mediaHandler('process-photo'),
      projectRoot: repoRoot,
      depsLockFilePath: `${repoRoot}package-lock.json`,
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      // Decoding a 45 MP JPEG needs ~600 MB; more memory also means more CPU.
      memorySize: 2048,
      timeout: processTimeout,
      environment: {
        ...dbEnv,
        ORIGINALS_BUCKET: originals.bucketName,
        DERIVATIVES_BUCKET: derivatives.bucketName,
        DEFAULT_TIME_ZONE: 'America/Toronto',
        NODE_OPTIONS: '--enable-source-maps',
      },
      bundling: {
        ...ESM_BUNDLING,
        // sharp is native: install the Linux arm64 build next to the bundle.
        externalModules: [...ESM_BUNDLING.externalModules!, 'sharp'],
        commandHooks: {
          beforeBundling: () => [],
          beforeInstall: () => [],
          afterBundling: (_inputDir, outputDir) => [
            `cd "${outputDir}" && npm install --no-save --no-package-lock --no-audit --no-fund --os=linux --cpu=arm64 --libc=glibc sharp@${SHARP_VERSION}`,
          ],
        },
      },
      logGroup: new logs.LogGroup(this, 'ProcessPhotoLogs', {
        retention: logs.RetentionDays.THREE_MONTHS,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
    });
    processFn.addEventSource(
      new eventSources.SqsEventSource(this.photoQueue, {
        batchSize: 5,
        reportBatchItemFailures: true,
        // A card dump is thousands of photos: cap parallelism to protect the database.
        maxConcurrency: 10,
      }),
    );
    this.cluster.grantDataApiAccess(processFn);
    originals.grantRead(processFn);
    derivatives.grantPut(processFn);

    // ── Tagging (Python container): plate reading in parallel, then per-gallery solves ─────
    // Solves run on a FIFO queue grouped by gallery: never two at once for one gallery, and a
    // solve requested after the last plate read always runs after it.
    const tagTimeout = Duration.minutes(3);
    const taggingDlq = new sqs.Queue(this, 'TaggingDlq', {
      retentionPeriod: Duration.days(14),
      enforceSSL: true,
      encryption: sqs.QueueEncryption.SQS_MANAGED,
    });
    this.taggingQueue = new sqs.Queue(this, 'TaggingQueue', {
      visibilityTimeout: Duration.seconds(tagTimeout.toSeconds() * 6),
      deadLetterQueue: { queue: taggingDlq, maxReceiveCount: 3 },
      enforceSSL: true,
      encryption: sqs.QueueEncryption.SQS_MANAGED,
    });
    const solveDlq = new sqs.Queue(this, 'SolveDlq', {
      fifo: true,
      retentionPeriod: Duration.days(14),
      enforceSSL: true,
      encryption: sqs.QueueEncryption.SQS_MANAGED,
    });
    this.solveQueue = new sqs.Queue(this, 'SolveQueue', {
      fifo: true,
      // Throughput per gallery group rather than per queue.
      fifoThroughputLimit: sqs.FifoThroughputLimit.PER_MESSAGE_GROUP_ID,
      deduplicationScope: sqs.DeduplicationScope.MESSAGE_GROUP,
      visibilityTimeout: Duration.seconds(tagTimeout.toSeconds() * 6),
      deadLetterQueue: { queue: solveDlq, maxReceiveCount: 3 },
      enforceSSL: true,
      encryption: sqs.QueueEncryption.SQS_MANAGED,
    });
    const taggingEnv = {
      ...dbEnv,
      ORIGINALS_BUCKET: originals.bucketName,
      SOLVE_QUEUE_URL: this.solveQueue.queueUrl,
      DEFAULT_TIME_ZONE: 'America/Toronto',
    };
    const taggingImage = (handler: string) =>
      lambda.DockerImageCode.fromImageAsset(taggingDir, {
        platform: ecrAssets.Platform.LINUX_ARM64,
        cmd: [`lapsnap_tagging.handler.${handler}`],
        exclude: [
          '.venv',
          '.cache',
          '.pytest_cache',
          '.ruff_cache',
          'benchmarks',
          'tests',
          '**/__pycache__',
        ],
      });
    const tagFn = new lambda.DockerImageFunction(this, 'TagPhotos', {
      description: "Read plate numbers and fingerprint riders' kit in photos (ONNX on CPU)",
      code: taggingImage('tagging_handler'),
      architecture: lambda.Architecture.ARM_64,
      // OCR and kit models are CPU-bound; Lambda CPU scales with memory.
      memorySize: 3008,
      timeout: tagTimeout,
      // Kit models are baked into the image (see services/tagging/Dockerfile).
      environment: { ...taggingEnv, KIT_MODELS_DIR: '/opt/kit-models' },
      logGroup: new logs.LogGroup(this, 'TagPhotosLogs', {
        retention: logs.RetentionDays.THREE_MONTHS,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
    });
    tagFn.addEventSource(
      new eventSources.SqsEventSource(this.taggingQueue, {
        batchSize: 5,
        maxBatchingWindow: Duration.seconds(10),
        reportBatchItemFailures: true,
        maxConcurrency: 20,
      }),
    );
    const solveFn = new lambda.DockerImageFunction(this, 'SolveGalleries', {
      description: 'Solve camera clocks and spot lags, place tagged photos on laps',
      code: taggingImage('solve_handler'),
      architecture: lambda.Architecture.ARM_64,
      memorySize: 1024,
      timeout: tagTimeout,
      environment: taggingEnv,
      logGroup: new logs.LogGroup(this, 'SolveGalleriesLogs', {
        retention: logs.RetentionDays.THREE_MONTHS,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
    });
    solveFn.addEventSource(
      new eventSources.SqsEventSource(this.solveQueue, {
        batchSize: 10,
        reportBatchItemFailures: true,
      }),
    );
    // Kit fingerprints are only for tagging: deleted 30 days after a gallery is published.
    const purgeFn = new lambda.DockerImageFunction(this, 'PurgeKitFingerprints', {
      description: 'Delete kit fingerprints in galleries published over 30 days ago',
      code: taggingImage('purge_handler'),
      architecture: lambda.Architecture.ARM_64,
      memorySize: 512,
      timeout: Duration.minutes(5),
      environment: taggingEnv,
      logGroup: new logs.LogGroup(this, 'PurgeKitFingerprintsLogs', {
        retention: logs.RetentionDays.THREE_MONTHS,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
    });
    new events.Rule(this, 'DailyKitPurge', {
      description: 'Daily deletion of expired kit fingerprints',
      schedule: events.Schedule.cron({ minute: '30', hour: '8' }),
      targets: [new targets.LambdaFunction(purgeFn)],
    });
    for (const fn of [tagFn, solveFn, purgeFn]) this.cluster.grantDataApiAccess(fn);
    originals.grantRead(tagFn);
    this.solveQueue.grantSendMessages(tagFn);
    this.taggingQueue.grantSendMessages(processFn);
    processFn.addEnvironment('TAGGING_QUEUE_URL', this.taggingQueue.queueUrl);

    // ── Web app (Amplify Hosting SSR compute role) ────────────────────────────────────────
    const webRole = new iam.Role(this, 'WebComputeRole', {
      description: 'LapSnap web server: Data API, presigned uploads, photo processing queue',
      assumedBy: new iam.ServicePrincipal('amplify.amazonaws.com'),
    });
    this.cluster.grantDataApiAccess(webRole);
    // Presigned part uploads are signed with this role: PutObject + multipart, HeadObject, delete.
    originals.grantPut(webRole);
    originals.grantRead(webRole);
    originals.grantDelete(webRole);
    derivatives.grantDelete(webRole);
    rawPayloads.grantPut(webRole);
    this.photoQueue.grantSendMessages(webRole);
    this.importQueue.grantSendMessages(webRole);
    this.solveQueue.grantSendMessages(webRole);

    // ── Buyer emails (order confirmations, "lost your link") ──────────────────────────────
    // A new SES account is in the sandbox (verified recipients only): request production
    // access in the SES console before launch.
    let emailIdentity: ses.EmailIdentity | undefined;
    if (props.emailDomain) {
      const identity = (emailIdentity = new ses.EmailIdentity(this, 'EmailDomain', {
        identity: ses.Identity.domain(props.emailDomain),
      }));
      identity.grantSendEmail(webRole);
      identity.dkimRecords.forEach((record, i) => {
        new CfnOutput(this, `EmailDkimRecord${i + 1}`, {
          value: `${record.name} CNAME ${record.value}`,
        });
      });
    }

    // ── Sign-in: in-app SRP plus managed-login OIDC code flow ──────────────────────────────
    const userPool = new cognito.UserPool(this, 'Users', {
      selfSignUpEnabled: true,
      signInAliases: { email: true },
      autoVerify: { email: true },
      standardAttributes: {
        email: { required: true, mutable: true },
        fullname: { required: false, mutable: true },
        // For text-message sign-in codes, if a photographer picks those.
        phoneNumber: { required: false, mutable: true },
      },
      passwordPolicy: {
        minLength: 10,
        requireLowercase: true,
        requireUppercase: true,
        requireDigits: true,
        requireSymbols: true,
      },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      // Accounts are photographers (who get paid) and admins only: riders never sign in. Every
      // account sets up a second factor at first sign-in, their choice of an authenticator app,
      // a text message or (once the email domain is set up) an email; managed login walks them
      // through it. The app Authenticator handles the same setup in-app. Email codes need
      // Cognito to send through our SES domain.
      mfa: cognito.Mfa.REQUIRED,
      mfaSecondFactor: { otp: true, sms: true, email: !!props.emailDomain },
      ...(props.emailDomain && {
        email: cognito.UserPoolEmail.withSES({
          fromEmail: `no-reply@${props.emailDomain}`,
          fromName: 'LapSnap',
          sesVerifiedDomain: props.emailDomain,
        }),
      }),
      featurePlan: cognito.FeaturePlan.ESSENTIALS,
      deletionProtection: settings.protectData,
      removalPolicy,
    });
    if (emailIdentity) userPool.node.addDependency(emailIdentity);
    const loginDomain = userPool.addDomain('LoginDomain', {
      cognitoDomain: { domainPrefix: `lapsnap-${stage}-${this.account}` },
    });
    const webClient = userPool.addClient('WebClient', {
      // Public client: the web server exchanges codes with PKCE, so no secret to manage.
      generateSecret: false,
      authFlows: { userSrp: true },
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL, cognito.OAuthScope.PROFILE],
        callbackUrls: props.webOrigins.map((origin) => `${origin}/auth/callback`),
        logoutUrls: props.webOrigins,
      },
      supportedIdentityProviders: [cognito.UserPoolClientIdentityProvider.COGNITO],
      preventUserExistenceErrors: true,
      idTokenValidity: Duration.hours(1),
      accessTokenValidity: Duration.hours(1),
      refreshTokenValidity: Duration.days(30),
    });

    // ── Photographer payouts: a daily run of batched Stripe Connect transfers ─────────────
    // Holds the Stripe secret key (or a restricted key with Transfers write access). Created
    // with a random placeholder: put the real key in after deploying. Until then the run
    // does nothing.
    const stripeSecret = new secretsmanager.Secret(this, 'StripeSecretKey', {
      description: 'Stripe secret key for photographer payouts: set the value after deploying',
    });
    const payoutsFn = new nodejs.NodejsFunction(this, 'RunPayouts', {
      description: 'Pay photographers their available balances as Stripe Connect transfers',
      entry: paymentsHandler('run-payouts'),
      projectRoot: repoRoot,
      depsLockFilePath: `${repoRoot}package-lock.json`,
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 512,
      timeout: Duration.minutes(5),
      environment: {
        ...dbEnv,
        STRIPE_SECRET_ARN: stripeSecret.secretArn,
        NODE_OPTIONS: '--enable-source-maps',
      },
      bundling: ESM_BUNDLING,
      logGroup: new logs.LogGroup(this, 'RunPayoutsLogs', {
        retention: logs.RetentionDays.ONE_YEAR,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
    });
    this.cluster.grantDataApiAccess(payoutsFn);
    stripeSecret.grantRead(payoutsFn);
    // 14:00 UTC is 9 or 10 am Eastern. Runs are safe to retry or overlap.
    new events.Rule(this, 'DailyPayouts', {
      description: 'Daily photographer payout run',
      schedule: events.Schedule.cron({ minute: '0', hour: '14' }),
      targets: [new targets.LambdaFunction(payoutsFn)],
    });

    // ── Alerts: anything that failed for good, emailed ────────────────────────────────────
    // Queue messages land in a dead-letter queue after 3 failed tries; scheduled jobs just
    // fail. Either way, someone should look. Confirm the subscription email after deploying.
    const alerts = new sns.Topic(this, 'Alerts', {
      displayName: `LapSnap ${stage} alerts`,
      enforceSSL: true,
    });
    if (props.alertEmail)
      alerts.addSubscription(new subscriptions.EmailSubscription(props.alertEmail));
    const alertAction = new cwActions.SnsAction(alerts);
    const deadLetters: [string, sqs.Queue][] = [
      ['Import', importDlq],
      ['Photo', photoDlq],
      ['Tagging', taggingDlq],
      ['Solve', solveDlq],
    ];
    for (const [name, dlq] of deadLetters) {
      new cloudwatch.Alarm(this, `${name}DeadLetters`, {
        alarmDescription: `${name} messages failed 3 times and are waiting in ${dlq.node.id}`,
        metric: dlq.metricApproximateNumberOfMessagesVisible({ period: Duration.minutes(5) }),
        threshold: 1,
        evaluationPeriods: 1,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      }).addAlarmAction(alertAction);
    }
    const scheduled: [string, lambda.IFunction][] = [
      ['Payouts', payoutsFn],
      ['KitPurge', purgeFn],
    ];
    for (const [name, fn] of scheduled) {
      new cloudwatch.Alarm(this, `${name}Errors`, {
        alarmDescription: `The scheduled ${name} run failed`,
        metric: fn.metricErrors({ period: Duration.minutes(5) }),
        threshold: 1,
        evaluationPeriods: 1,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      }).addAlarmAction(alertAction);
    }

    // ── Outputs ───────────────────────────────────────────────────────────────────────────
    const output = (id: string, value: string) => new CfnOutput(this, id, { value });
    output('DatabaseClusterArn', this.cluster.clusterArn);
    output('DatabaseSecretArn', this.cluster.secret!.secretArn);
    output('OriginalsBucket', originals.bucketName);
    output('DerivativesBucket', derivatives.bucketName);
    output('RawPayloadsBucket', rawPayloads.bucketName);
    output('DerivativesCdnDomain', cdn.distributionDomainName);
    output('ImportQueueUrl', this.importQueue.queueUrl);
    output('ImportFunctionName', importFn.functionName);
    output('PhotoQueueUrl', this.photoQueue.queueUrl);
    output('ProcessPhotoFunctionName', processFn.functionName);
    output('WebComputeRoleArn', webRole.roleArn);
    output('TaggingQueueUrl', this.taggingQueue.queueUrl);
    output('SolveQueueUrl', this.solveQueue.queueUrl);
    output('CognitoIssuer', userPool.userPoolProviderUrl);
    output('CognitoClientId', webClient.userPoolClientId);
    output('CognitoDomain', loginDomain.baseUrl());
    output('StripeSecretArn', stripeSecret.secretArn);
    output('RunPayoutsFunctionName', payoutsFn.functionName);

    this.acknowledgeNagFindings(stage, { accessLogs, cdn, userPool, stripeSecret });
  }

  /** Accepted cdk-nag findings, each with the reason it's acceptable. */
  private acknowledgeNagFindings(
    stage: Stage,
    r: {
      accessLogs: s3.Bucket;
      cdn: cloudfront.Distribution;
      userPool: cognito.UserPool;
      stripeSecret: secretsmanager.Secret;
    },
  ) {
    const ack = (scope: Construct, ...rules: Acknowledgment[]) =>
      Validations.of(scope).acknowledge(...rules);
    ack(
      this,
      {
        id: 'AwsSolutions-IAM4',
        reason:
          'AWSLambdaBasicExecutionRole (CloudWatch Logs only) on our and CDK-provided Lambdas.',
      },
      {
        id: 'AwsSolutions-IAM5',
        reason:
          'Wildcards are CDK grants scoped to one bucket (object keys), one secret, or CDK trigger internals.',
      },
      {
        id: 'AwsSolutions-L1',
        reason:
          'Lambdas run Node 24 to match the repo toolchain (.nvmrc); move with it. CDK-internal functions are managed by CDK.',
      },
    );
    ack(
      this.cluster,
      {
        id: 'AwsSolutions-SMG4',
        reason:
          'Rotation needs a Lambda in the VPC plus a Secrets Manager endpoint (~$15/mo). Revisit before launch.',
      },
      {
        id: 'AwsSolutions-RDS11',
        reason: 'Isolated subnets with no ingress; access is only via the Data API.',
      },
      ...(stage === 'dev'
        ? [{ id: 'AwsSolutions-RDS10', reason: 'Dev database is disposable.' }]
        : []),
    );
    ack(
      r.userPool,
      {
        id: 'AwsSolutions-COG3',
        reason: 'Threat protection needs the Plus plan (per-user cost). Revisit if abuse appears.',
      },
      {
        id: 'AwsSolutions-COG8',
        reason: 'Essentials plan: Plus costs extra per active user. Revisit if abuse appears.',
      },
    );
    ack(r.stripeSecret, {
      id: 'AwsSolutions-SMG4',
      reason: 'A Stripe API key: rolled in the Stripe dashboard, then pasted in here.',
    });
    ack(r.accessLogs, { id: 'AwsSolutions-S1', reason: 'This is the access-log bucket.' });
    ack(
      r.cdn,
      { id: 'AwsSolutions-CFR1', reason: 'Racers and buyers can be anywhere.' },
      { id: 'AwsSolutions-CFR2', reason: 'WAF (~$8/mo) to be added with the public launch.' },
      {
        id: 'AwsSolutions-CFR3',
        reason: 'S3 access logs cover origin reads; CDN logs not needed yet.',
      },
      {
        id: 'AwsSolutions-CFR4',
        reason: 'Default CloudFront certificate until a custom domain is set up (then TLS 1.2+).',
      },
    );
  }
}

function privateBucket(removalPolicy: RemovalPolicy): s3.BucketProps {
  return {
    blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
    encryption: s3.BucketEncryption.S3_MANAGED,
    enforceSSL: true,
    objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
    removalPolicy,
    autoDeleteObjects: removalPolicy === RemovalPolicy.DESTROY,
  };
}
