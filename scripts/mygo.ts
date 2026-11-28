import { goEnv } from './go';

const child = Bun.spawn(['bun', 'x', '--no-install', 'mygo', ...process.argv.slice(2)], { cwd: import.meta.dir + '/..', env: goEnv, stdout: 'inherit', stderr: 'inherit', stdin: 'inherit' });
process.exit(await child.exited);
