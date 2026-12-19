// Bump the WP plugin's version by 0.01 (1.01, 1.02, ...) and zip it for upload.
// Usage: npm run wp:release
// Writes wordpress-plugin/gcdoc-member-hours-<version>.zip; never deletes or overwrites an existing zip.
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const pluginDir = path.join(root, 'wordpress-plugin')
const slug = 'gcdoc-member-hours'
const mainFile = path.join(pluginDir, slug, `${slug}.php`)

const source = readFileSync(mainFile, 'utf8')
const match = source.match(/^(\s*\*\s*Version:\s*)(\S+)/m)
if (!match) throw new Error(`No "Version:" line in ${mainFile}`)

// Work in hundredths so 1.09 -> 1.10 and 1.99 -> 2.00 without float drift; 1.0.0 -> 1.01
const [major, minor = '0'] = match[2].split('.')
const current = Number(major) * 100 + Number(minor.padEnd(2, '0').slice(0, 2))
const next = current + 1
const version = `${Math.floor(next / 100)}.${String(next % 100).padStart(2, '0')}`

// Every release keeps its own zip - old zips are never deleted or overwritten (owner's rule)
const zipFile = path.join(pluginDir, `${slug}-${version}.zip`)
if (existsSync(zipFile)) throw new Error(`${path.basename(zipFile)} already exists - not overwriting it.`)

writeFileSync(mainFile, source.replace(match[0], `${match[1]}${version}`))

// The plugin folder must be at the zip's root so WordPress replaces it on upload.
// Windows' own tar.exe writes zips with forward-slash paths (PowerShell 5's Compress-Archive doesn't).
if (process.platform === 'win32') {
  const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
  execFileSync(tar, ['-a', '-cf', zipFile, '-C', pluginDir, slug], { stdio: 'inherit' })
} else {
  execFileSync('zip', ['-r', '-q', zipFile, slug], { cwd: pluginDir, stdio: 'inherit' })
}

console.log(`${slug} ${match[2]} -> ${version}`)
console.log(`Zipped: ${path.relative(root, zipFile)}`)
