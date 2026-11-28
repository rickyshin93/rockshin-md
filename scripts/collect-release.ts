import { createHash, createPublicKey, verify } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import config from '../mygo.config';
import pkg from '../package.json';

const { name, version } = pkg;
const { github, publicKey } = config.updates!;
const tag = process.argv[2];
const target = process.argv[3];
const installers: Record<string, string> = {
  'darwin-arm64': `${name}-${version}-arm64.dmg`,
  'windows-amd64': `${name}-setup-${version}-amd64.exe`,
};

if (!target || !Object.hasOwn(installers, target)) throw new Error(`Unsupported release target: ${target}`);
const directory = join('build', target);
const files = [installers[target]!];
if (tag !== 'build') {
  if (tag !== `v${version}`) throw new Error(`Release tag ${tag} must match v${version}`);
  const manifestName = `update-${target}.json`;
  const archiveName = `${name}-${version}-${target}.tar.gz`;
  const manifest = JSON.parse(readFileSync(join(directory, manifestName), 'utf8'));
  const archive = readFileSync(join(directory, archiveName));
  const url = `https://github.com/${github}/releases/download/${tag}/${archiveName}`;
  if (manifest.version !== version || manifest.url !== url || manifest.size !== archive.byteLength) {
    throw new Error(`Update manifest does not match ${archiveName}`);
  }
  const key = createPublicKey({
    format: 'der',
    type: 'spki',
    key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(publicKey, 'base64')]),
  });
  const hash = createHash('sha256').update(archive).digest();
  if (!verify(null, hash, key, Buffer.from(manifest.signature, 'base64'))) throw new Error(`Invalid signature for ${archiveName}`);
  files.push(manifestName, archiveName);
}

mkdirSync('release-files', { recursive: true });
for (const name of files) copyFileSync(join(directory, name), join('release-files', name));
console.log(`Collected ${target}: ${files.join(', ')}`);
