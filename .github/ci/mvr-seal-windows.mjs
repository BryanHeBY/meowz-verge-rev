import { createCipheriv, createHash, createPublicKey, publicEncrypt, randomBytes, constants } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'

const [installer, unpacked] = process.argv.slice(2)
const sha = (p) => createHash('sha256').update(p).digest('hex')
function find(root, predicate) {
  const hits = []
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name)
    if (entry.isDirectory()) hits.push(...find(path, predicate))
    else if (entry.isFile() && predicate(entry.name)) hits.push(path)
  }
  if (root !== unpacked) return hits
  if (hits.length !== 1) throw new Error('Wrong count for installed component: ' + JSON.stringify(hits))
  return hits[0]
}
function assertX64(bytes) {
  if (bytes.subarray(0, 2).toString() !== 'MZ') throw new Error('Component is not PE')
  const p = bytes.readUInt32LE(0x3c)
  if (p + 6 > bytes.length || bytes.readUInt32LE(p) !== 0x4550 || bytes.readUInt16LE(p + 4) !== 0x8664) {
    throw new Error('Installed component is not x64')
  }
}
const stageRoot = process.cwd()
const appName = 'meow-verge-rev.exe'
const builtApp = readFileSync(join(stageRoot, 'target', 'x86_64-pc-windows-msvc', 'release', appName))
const pinnedCore = readFileSync(join(stageRoot, 'src-tauri', 'sidecar', 'verge-meow-x86_64-pc-windows-msvc.exe'))
const pinnedReceipt = JSON.parse(readFileSync(join(stageRoot, 'src-tauri', 'resources', 'meowz-release.json'), 'utf8'))
assertX64(builtApp)
assertX64(pinnedCore)
if (pinnedReceipt.target !== 'x86_64-pc-windows-msvc' || pinnedReceipt.tag !== 'v1.4.0' || pinnedReceipt.coreSha256 !== sha(pinnedCore)) {
  throw new Error('The staged core does not match its pinned release receipt')
}
const verification = unpacked === '-' ? 'staged' : 'archive'
if (verification === 'archive') {
  const app = readFileSync(find(unpacked, (n) => n.toLowerCase() === appName))
  const core = readFileSync(find(unpacked, (n) => /^verge-meow(?:-x86_64-pc-windows-msvc)?\.exe$/i.test(n)))
  const receipt = JSON.parse(readFileSync(find(unpacked, (n) => n === 'meowz-release.json'), 'utf8'))
  assertX64(app)
  assertX64(core)
  if (sha(app) !== sha(builtApp) || sha(core) !== sha(pinnedCore) || receipt.coreSha256 !== sha(core) ||
      receipt.target !== pinnedReceipt.target || receipt.tag !== pinnedReceipt.tag) {
    throw new Error('Contents of installer differ from the staged x64 application or pinned MeowZ core')
  }
}
const exe = readFileSync(installer)
if (exe.subarray(0, 2).toString() !== 'MZ' || exe.length < 1048576 || exe.length > 157286400) throw new Error('Invalid installer')
const meta = {
  version: 1, file: basename(installer), target: pinnedReceipt.target, source: process.env.MVR_SOURCE_SHA,
  coreTag: pinnedReceipt.tag, appSha256: sha(builtApp), coreSha256: sha(pinnedCore), verification, sha256: sha(exe),
  size: exe.length, authenticode: process.env.MVR_INSPECTED_SIGNATURE,
}
const k = randomBytes(32)
const iv = randomBytes(12)
const pub = createPublicKey({ key: Buffer.from(process.env.MVR_PACKAGE_RECIPIENT, 'base64'), format: 'der', type: 'spki' })
const wrapped = publicEncrypt({key: pub, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256'}, k)
const cipher = createCipheriv('aes-256-gcm', k, iv)
const proof = Buffer.from(JSON.stringify(meta))
cipher.setAAD(proof)
const payload = Buffer.concat([cipher.update(exe), cipher.final()])
const header = Buffer.from(JSON.stringify({ meta: proof.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), wrapped: wrapped.toString('base64') }))
const len = Buffer.alloc(4)
len.writeUInt32BE(header.length)
const out = join(process.env.RUNNER_TEMP, 'mvr-x64-sealed')
mkdirSync(out, { recursive:true })
writeFileSync(join(out, 'installer.sealed'), Buffer.concat([len, header, payload]))
writeFileSync(join(out, 'build-receipt.json'), JSON.stringify(meta,null,2)+'\n')
console.log(JSON.stringify(meta))
