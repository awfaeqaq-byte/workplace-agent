import test from 'node:test'
import assert from 'node:assert/strict'
import { numberValue, dateValue, formatKind, plainText, table } from '../src/workbook-values.ts'
import { readTable } from '../shared/monitor.mjs'

test('1900 with leap day anomaly, alternate 1904 origin, dates with no timezone conversion', () => {
  const date = (serial: string, use1904 = false) => numberValue(serial, 'date', use1904)
  assert.equal(date('1'), '1900-01-01')
  assert.equal(date('59'), '1900-02-28')
  assert.equal(date('61'), '1900-03-01')
  assert.equal(date('0', true), '1904-01-01')
  assert.equal(date('46357'), '2026-12-01')
  assert.equal(date('44895', true), '2026-12-01')
  assert.equal(dateValue('2026-12-02T00:00:00.000'), '2026-12-02')
  assert.equal(dateValue('2026-12-02T00:00:00.000Z'), '2026-12-02')
  assert.equal(dateValue('2026-12-02T00:00:00Z'), '2026-12-02')
  assert.throws(() => dateValue('2026-12-02T00:00:00.001Z'))
  assert.throws(() => dateValue('2026-12-02T01:00:00Z'))
  assert.throws(() => date('0.0000000000000000000001', true))
  assert.throws(() => date('61.000000000000000000001'))
  for (const bad of ['60','0','-1','1.5','5000000']) assert.throws(() => date(bad))
  for (const bad of ['1900-02-29','2025-02-29','2025-13-39','2026-12-02T06:00:00']) assert.throws(() => dateValue(bad))
})

test('recognizes known formats and does not discard scaling, rounding or currency units', () => {
  for (const mask of ['yyyy-mm-dd','[$-804]yyyy"年"m"月"d"日"', 'm/d/yy', 'dd/mm/yyyy', 'yyyy\\-mm\\-dd', 'yyyy/mm/dd hh:mm:ss']) {
    assert.equal(formatKind(164, mask), 'date', mask)
  }
  for (const mask of ['0.00%', '0.0%', '0%', '#,##0.##%']) assert.equal(formatKind(164, mask), 'percent')
  for (const mask of ['#,##0.00', '0', '0.000#']) assert.equal(formatKind(164, mask), 'number')
  for (const mask of [';;;', '0.00"%"', '#,##0,', '0000', '$0.00', 'mm-dd', 'mmm-yy', '[h]:mm:ss', '0.0"万元"']) {
    assert.equal(formatKind(164, mask), 'unsupported', mask)
  }
  assert.equal(formatKind(10), 'percent')
  assert.equal(formatKind(14), 'date')
  assert.equal(formatKind(30), 'date')
  assert.equal(formatKind(27), 'unsupported')
  assert.equal(formatKind(165), 'unsupported')
  assert.equal(numberValue('0.29', 'percent'), '29%')
  assert.equal(numberValue('0.9998', 'percent'), '99.98%')
  assert.equal(numberValue('0', 'percent'), '0%')
  assert.equal(numberValue('-1.42e5', 'number'), '-142000')
  assert.equal(numberValue('0.0000001', 'number'), '0.0000001')
  assert.equal(numberValue('', 'number'), '')
  assert.equal(numberValue('    ', 'percent'), '')
  for (const bad of ['NaN', '0x1', '1e-999', '123456789012345678', 'Inf', 'https://example.test']) {
    assert.throws(() => numberValue(bad, 'number'))
  }
})

test('CSV preserves sparse data, Unicode and quoted fields through the actual monitor', () => {
  const grid = [['设备','停机分钟','备注'],['A,"乙"','','有\n换行'],['机型二','0']]
  const result = table(grid)
  const parsed = readTable(result.csv)
  assert.deepEqual(parsed.cols, grid[0])
  assert.deepEqual(parsed.rows, [grid[1], ['机型二','0','']])
  assert.equal(result.blanks, 2)
  assert.deepEqual(result.rows, [grid[0], ...parsed.rows])
  for (const broken of [[['A','A'],['x','2']],[['A',''],['x','2']],[['A','B'],['x','2','z']],[['A','B']]]) {
    assert.throws(() => table(broken))
  }
})

test('interpretable expressions, hidden controls and suspicious display text fail closed', () => {
  for (const raw of ['=1+1','@sum(a)','+cmd',' -a','＠run','\n=cmd','x\u202e1','_x000D_foo','a'.repeat(2049)]) {
    assert.throws(() => plainText(raw))
  }
  for (const raw of ['-5','+12.00', '-2%', '-', '--', 'AX-20', '000007']) assert.equal(plainText(raw), raw)
})
