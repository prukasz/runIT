// `npm run sync` (and before dev, build, test, app): templates/sync.py with the Python of the repository's .venv, else
// `python`. The descriptors in generated/ are made here, never kept in git.
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const venv = ['.venv/Scripts/python.exe', '.venv/bin/python'].map((p) => root + p).find(existsSync)
const run = spawnSync(process.env.PYTHON ?? venv ?? 'python', [root + 'templates/sync.py', ...process.argv.slice(2)], { cwd: root, stdio: 'inherit' })
process.exit(run.status ?? 1)
