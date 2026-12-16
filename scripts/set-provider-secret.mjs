// Saves one provider credential to Sideleaf's AWS Secrets Manager secret.
// Uses the AWS credentials already configured on this computer. The value is
// typed with hidden input and sent over TLS; no secret file is created.
import { emitKeypressEvents } from 'node:readline';
import { CloudFormationClient, DescribeStacksCommand } from '@aws-sdk/client-cloudformation';
import {
  GetSecretValueCommand,
  PutSecretValueCommand,
  SecretsManagerClient,
} from '@aws-sdk/client-secrets-manager';

const allowed = new Set([
  'OPENAI_API_KEY',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'GOOGLE_CLIENT_SECRET',
]);
const name = process.argv[2];
const stack = process.argv[3] || process.env.SIDELEAF_STACK || 'sideleaf';
if (!allowed.has(name) || !process.stdin.isTTY) {
  console.error(
    'Run in an interactive terminal: node scripts/set-provider-secret.mjs OPENAI_API_KEY',
  );
  process.exit(1);
}

let secretId;
try {
  const { Stacks } = await new CloudFormationClient({}).send(
    new DescribeStacksCommand({ StackName: stack }),
  );
  secretId = Stacks?.[0]?.Outputs?.find(
    (output) => output.OutputKey === 'ProviderSecretArn',
  )?.OutputValue;
} catch {
  secretId = undefined;
}
if (!secretId) {
  console.error(
    `The "${stack}" stack was not found. Check that the AWS CLI is signed in and the region is set.`,
  );
  process.exit(1);
}

process.stdout.write(`Paste ${name} and press Enter. Input stays hidden: `);
emitKeypressEvents(process.stdin);
process.stdin.setRawMode(true);
let value = await new Promise((resolve) => {
  let input = '';
  function listener(text, key) {
    if (key?.ctrl && key.name === 'c') process.exit(130);
    if (key?.name === 'return' || key?.name === 'enter') {
      process.stdin.removeListener('keypress', listener);
      process.stdin.setRawMode(false);
      process.stdin.pause();
      resolve(input.trim());
    } else if (key?.name === 'backspace') input = input.slice(0, -1);
    else if (text && !key?.ctrl && !key?.meta) input += text;
  }
  process.stdin.on('keypress', listener);
});
process.stdout.write('\n');
if (!value || /[\r\n]/.test(value)) process.exit(1);

try {
  const secrets = new SecretsManagerClient({});
  const current = await secrets.send(new GetSecretValueCommand({ SecretId: secretId }));
  const values = JSON.parse(current.SecretString || '{}');
  values[name] = value;
  await secrets.send(
    new PutSecretValueCommand({ SecretId: secretId, SecretString: JSON.stringify(values) }),
  );
} catch {
  console.error(`AWS could not save ${name}. Check that the AWS CLI is signed in, then retry.`);
  process.exit(1);
} finally {
  value = '';
}
console.log(`${name} was saved to AWS Secrets Manager. No secret file was created.`);
console.log('Run "npm run deploy:aws" so the running app starts using it.');
