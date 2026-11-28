import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';

const root = import.meta.dir + '/..';
if (existsSync(`${root}/.tools/go/bin/go`)) process.exit(0);
if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('工具链脚本仅支持 macOS Apple Silicon，其他平台请自行安装 Go >= 1.27.3。');
await mkdir(`${root}/.tools`, { recursive: true }); await mkdir(`${root}/.artifacts`, { recursive: true });
const name = 'go1.27.4.darwin-arm64.tar.gz';
let data: Uint8Array | undefined;
for (const host of ['https://go.dev/dl', 'https://golang.google.cn/dl', 'https://mirrors.aliyun.com/golang']) {
  const response = await fetch(`${host}/${name}`).catch(() => undefined);
  if (response?.ok) { data = new Uint8Array(await response.arrayBuffer()); break; }
}
if (!data) throw new Error('Go 下载失败。');
if (createHash('sha256').update(data).digest('hex') !== '91a44a2b8a716600ad94a4f143e156116620db8828086a6e3602291be9bd0bb4') throw new Error('Go 工具链校验失败。');
await Bun.write(`${root}/.artifacts/${name}`, data);
const child = Bun.spawn(['tar', '-xzf', `${root}/.artifacts/${name}`, '-C', `${root}/.tools`], { stdout: 'inherit', stderr: 'inherit' });
process.exit(await child.exited);
