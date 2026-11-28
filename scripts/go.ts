import { existsSync } from 'node:fs';
import { delimiter, resolve } from 'node:path';

const root = resolve(import.meta.dir, '..');
const local = resolve(root, '.tools/go/bin/go');
export const goEnv = {
  ...process.env,
  PATH: `${root}/.tools/go/bin${delimiter}${process.env.PATH}`,
  GOPATH: `${root}/.tools/gopath`, GOCACHE: `${root}/.tools/go-cache`,
  GOTOOLCHAIN: 'local', GOENV: 'off',
  // macOS needs a little Objective-C for window zooming (internal/windowchrome); the rest is pure Go.
  CGO_ENABLED: process.platform === 'darwin' ? '1' : '0',
  GOPROXY: process.env.GOPROXY || 'https://goproxy.cn,https://proxy.golang.org,direct',
};
if (import.meta.main) {
  const child = Bun.spawn([existsSync(local) ? local : 'go', ...process.argv.slice(2)], { cwd: root, env: goEnv, stdout: 'inherit', stderr: 'inherit', stdin: 'inherit' });
  process.exit(await child.exited);
}
