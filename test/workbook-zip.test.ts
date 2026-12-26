import test from 'node:test'
import assert from 'node:assert/strict'
import { openPackage } from '../src/workbook-zip.ts'
import { zip } from './workbook-fixture.ts'

const example = { path: 'xl/worksheets/sheet1.xml', data: '<表格>生产线</表格>' }

test('stored, raw deflate and signed descriptors can be read selectively', async () => {
  for (const opt of [{}, { store: true }, { trailer: true }]) {
    const pkg = await openPackage(zip([{ ...example, ...opt }, { ...example, path: 'hidden.xml', crc: 0 }]))
    assert.equal(await pkg.text(example.path), example.data)
    assert.equal(pkg.has('hidden.xml'), true)
    await assert.rejects(pkg.text('absent.xml'), /缺少/)
    await assert.rejects(pkg.text('hidden.xml'), /校验/)
  }
})

test('rejects fake XLSX, encrypted containers and mismatched local records', async () => {
  await assert.rejects(openPackage(zip([example], 'demo.xlsm')), /\.xlsx/)
  await assert.rejects(openPackage(new File(['X'.repeat(100)], 'test.xlsx')), /损坏/)
  await assert.rejects(openPackage(zip([{ ...example, data: 'X'.repeat(2100000), store: true }])), /2 MiB/)
  for (const index of [0, 6, 18, 31]) {
    const fake = new Uint8Array(await zip([example]).arrayBuffer())
    fake[index] ^= 1
    await assert.rejects(openPackage(new File([fake], 'test.xlsx')))
  }
})

test('rejects ambiguous paths, duplicate entries and oversized directories', async () => {
  for (const path of ['../sheet.xml', '/other.xml', 'xl//dir.xml', 'xl\\file', 'a%2Fb', 'file://host/share', example.path.toUpperCase()]) {
    await assert.rejects(openPackage(zip([example, { ...example, path }])))
  }
  await assert.rejects(openPackage(zip(Array.from({ length: 257 }, (_, i) => ({ ...example, path: i + '.xml' })))), /256/)
})

test('rejects declared and actual inflated limits, corrupt CRC, cancellation', async () => {
  await assert.rejects(openPackage(zip([{ ...example, size: 5_000_000 }])), /4 MiB/)
  await assert.rejects(openPackage(zip(Array.from({length: 4}, (_, i) => ({ ...example, path: i+'.xml', size: 4_000_000 })))), /12 MiB/)
  const pkg = await openPackage(zip([{ ...example, size: 12, data: 'X'.repeat(6_000_000) }]))
  await assert.rejects(pkg.text(example.path), /展开/)
  const signal = AbortSignal.abort()
  await assert.rejects(openPackage(zip([example]), signal), {name: 'AbortError'})
  await assert.rejects(pkg.text(example.path, signal), {name: 'AbortError'})
})
