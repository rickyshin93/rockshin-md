import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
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

function verifyMacOSRelease(dmg: string, archive: string) {
  const fingerprint = readFileSync('macos-release-fingerprint.txt', 'utf8').trim();
  const certificate = `certificate leaf = H"${fingerprint}"`;
  const codesign = '/usr/bin/codesign';
  execFileSync(codesign, ['--verify', '--strict', `-R=${certificate}`, dmg]);

  function bundleHash(root: string) {
    const app = join(root, `${config.name}.app`);
    const plist = join(app, 'Contents', 'Info.plist');
    const plistValue = (key: string) => execFileSync('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, plist], { encoding: 'utf8' }).trim();
    if (plistValue('CFBundleIdentifier') !== config.identifier) throw new Error(`Unexpected bundle ID in ${app}`);
    if (plistValue('CFBundleShortVersionString') !== version) throw new Error(`Unexpected app version in ${app}`);
    const requirement = `identifier "${config.identifier}" and ${certificate}`;
    execFileSync(codesign, ['--verify', '--strict', '--deep', `-R=${requirement}`, app]);
    const result = spawnSync(codesign, ['--display', '--verbose=4', app], { encoding: 'utf8' });
    const hash = result.stderr?.match(/^CDHash=([a-f0-9]+)$/m)?.[1];
    if (result.status !== 0 || !hash) throw new Error(`Cannot read CDHash for ${app}`);
    return hash;
  }

  const work = mkdtempSync(join(tmpdir(), 'rockshin-md-release-'));
  const mount = join(work, 'dmg');
  const extracted = join(work, 'archive');
  let mounted = false;
  try {
    mkdirSync(mount);
    mkdirSync(extracted);
    execFileSync('/usr/bin/hdiutil', ['attach', dmg, '-mountpoint', mount, '-readonly', '-nobrowse', '-quiet']);
    mounted = true;
    execFileSync('/usr/bin/tar', ['-xf', archive, '-C', extracted]);
    const hash = bundleHash(mount);
    if (hash !== bundleHash(extracted)) throw new Error('The macOS installer and updater contain different signed apps');
    console.log(`Verified macOS release identity ${fingerprint}, CDHash ${hash}`);
  } finally {
    if (mounted) execFileSync('/usr/bin/hdiutil', ['detach', mount, '-quiet']);
    rmSync(work, { recursive: true });
  }
}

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
  if (target === 'darwin-arm64') verifyMacOSRelease(join(directory, installers[target]!), join(directory, archiveName));
  files.push(manifestName, archiveName);
}

mkdirSync('release-files', { recursive: true });
for (const name of files) copyFileSync(join(directory, name), join('release-files', name));
console.log(`Collected ${target}: ${files.join(', ')}`);
