// Bundles the three Lambda functions into dist/lambda/<name>/, each a
// self-contained directory that CloudFormation packaging can zip as is.
import { build } from 'esbuild';
import { existsSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { cp, mkdir, readFile, rm } from 'node:fs/promises';

const out = 'dist/lambda';
await rm(out, { recursive: true, force: true });

for (const name of ['api', 'admin', 'watchdog']) {
  await build({
    entryPoints: [`server/aws/${name}.ts`],
    outfile: `${out}/${name}/index.mjs`,
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    // Several dependencies are CommonJS and expect require() to exist.
    banner: {
      js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
    },
    // The embedded development database and optional native drivers never run here.
    external: [
      '@electric-sql/pglite',
      'drizzle-orm/pglite',
      'proper-lockfile',
      'pg-native',
      'bufferutil',
      'utf-8-validate',
    ],
    legalComments: 'none',
    logLevel: 'warning',
  });
}

// Lambda has no node_modules. A package left as a top-level import would stop
// the function from loading at all, so only Node's own modules may appear there.
for (const name of ['api', 'admin', 'watchdog']) {
  const code = await readFile(`${out}/${name}/index.mjs`, 'utf8');
  const missing = [...code.matchAll(/^import\b[^;]*?\bfrom\s*["']([^"']+)["']/gm)]
    .map((match) => match[1])
    .filter((source) => !isBuiltin(source));
  if (missing.length)
    throw new Error(`The ${name} bundle imports unbundled packages: ${missing.join(', ')}`);
}

const certificate = 'server/certs/aws-rds-global-bundle.pem';
// The runtime connection URL names its trust bundle relative to the function root.
await mkdir(`${out}/api/server/certs`, { recursive: true });
await cp(certificate, `${out}/api/${certificate}`);

await mkdir(`${out}/admin/certs`, { recursive: true });
await cp(certificate, `${out}/admin/certs/aws-rds-global-bundle.pem`);
await mkdir(`${out}/admin/migrations`, { recursive: true });
for (const file of ['hosted_010_schema.sql', '001_notebook.sql', 'hosted_020_access.sql'])
  await cp(`server/migrations/${file}`, `${out}/admin/migrations/${file}`);
// Present only until the data has moved from the previous database.
if (existsSync('deploy/aws/cutover'))
  await cp('deploy/aws/cutover', `${out}/admin/cutover`, { recursive: true });

console.log(`Lambda bundles are ready in ${out}.`);
