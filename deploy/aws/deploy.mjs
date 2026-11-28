// Builds and deploys Sideleaf to AWS with the signed-in AWS CLI.
//
//   npm run deploy:aws                              first or routine deploy
//   npm run deploy:aws -- CaptureEnabled=true       change a template parameter
//
// Parameters given once are remembered by the stack. SIDELEAF_STACK and
// AWS_REGION choose the stack name and region.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';

const stack = process.env.SIDELEAF_STACK || 'sideleaf';
const overrides = process.argv.slice(2);
if (overrides.some((item) => !/^[A-Za-z]+=/.test(item))) {
  console.error('Parameters look like Name=value, for example CaptureEnabled=true.');
  process.exit(1);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    stdio: options.capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    shell: process.platform === 'win32',
  });
  if (result.status !== 0 && !options.allowFailure) {
    console.error(`${command} ${args.slice(0, 2).join(' ')} did not complete.`);
    process.exit(1);
  }
  return options.capture ? result.stdout.trim() : result.status === 0;
}
const aws = (args, options) => run('aws', args, options);

const account = aws(['sts', 'get-caller-identity', '--query', 'Account', '--output', 'text'], {
  capture: true,
});
const region =
  process.env.AWS_REGION || aws(['configure', 'get', 'region'], { capture: true }) || 'us-east-1';
console.log(`Deploying stack "${stack}" to account ending ${account.slice(-4)} in ${region}.`);

run('npm', ['run', 'build']);
run('node', ['deploy/aws/build.mjs']);

// CloudFormation reads function code from a bucket that exists before the stack does.
const artifacts = `${stack}-deploy-${account}-${region}`;
if (!aws(['s3api', 'head-bucket', '--bucket', artifacts], { allowFailure: true, capture: true }))
  aws(['s3', 'mb', `s3://${artifacts}`, '--region', region]);

mkdirSync('dist/aws', { recursive: true });
aws([
  'cloudformation',
  'package',
  '--template-file',
  'deploy/aws/template.yaml',
  '--s3-bucket',
  artifacts,
  '--output-template-file',
  'dist/aws/packaged.yaml',
  '--region',
  region,
]);
aws([
  'cloudformation',
  'deploy',
  '--stack-name',
  stack,
  '--template-file',
  'dist/aws/packaged.yaml',
  '--capabilities',
  'CAPABILITY_IAM',
  '--no-fail-on-empty-changeset',
  '--region',
  region,
  // A new value on every deploy starts fresh function environments, which re-read secrets.
  '--parameter-overrides',
  `ConfigVersion=${Date.now()}`,
  ...overrides,
]);

const outputs = Object.fromEntries(
  JSON.parse(
    aws(
      [
        'cloudformation',
        'describe-stacks',
        '--stack-name',
        stack,
        '--region',
        region,
        '--query',
        'Stacks[0].Outputs',
        '--output',
        'json',
      ],
      { capture: true },
    ),
  ).map((output) => [output.OutputKey, output.OutputValue]),
);

// Every migration statement is repeatable, so each deploy brings the schema up to date.
const reply = 'dist/aws/migrate.json';
aws(
  [
    'lambda',
    'invoke',
    '--function-name',
    outputs.AdminFunctionName,
    '--cli-binary-format',
    'raw-in-base64-out',
    '--payload',
    JSON.stringify({ action: 'migrate' }),
    '--region',
    region,
    reply,
  ],
  { capture: true },
);
const migrated = JSON.parse(readFileSync(reply, 'utf8'));
rmSync(reply, { force: true });
if (!migrated.ok) {
  console.error('The database migration did not complete. The web app was not updated.');
  process.exit(1);
}

// Fingerprinted assets never change. Everything else is revalidated on each visit,
// which is what lets the offline shell notice a new release.
const bucket = `s3://${outputs.WebBucketName}`;
aws([
  's3',
  'sync',
  'dist/web/assets',
  `${bucket}/assets`,
  '--delete',
  '--region',
  region,
  '--cache-control',
  'public, max-age=31536000, immutable',
]);
aws([
  's3',
  'sync',
  'dist/web',
  bucket,
  '--delete',
  '--exclude',
  'assets/*',
  '--region',
  region,
  '--cache-control',
  'no-cache',
]);
aws([
  'cloudfront',
  'create-invalidation',
  '--distribution-id',
  outputs.DistributionId,
  '--paths',
  '/*',
  '--query',
  'Invalidation.Id',
  '--output',
  'text',
]);

console.log(`Sideleaf is deployed at ${outputs.AppOrigin}`);
