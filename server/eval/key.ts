/** Private grading key. Only the scorer and synthetic self-check use this module. */
import type { Question } from './questions.ts'

type Expectation = {
  title: string
  status: string
  suggestion: string
  sources: string[]
  action?: { name: string; args: Record<string, string | number> }
}
const key: Record<string, Expectation> = {
  'sales-01': {
    title: '同一主体、同一产线', status: 'review', suggestion: 'confirmSpecs', sources: ['N8', 'C17', 'Q17'],
    action: { name: 'saveDraft', args: { ownerId: 'lin', customerId: 'C17', inquiryId: 'Q17' } },
  },
  'sales-02': { title: '同名企业，主体不同', status: 'silent', suggestion: 'none', sources: ['N8', 'C17'] },
  'sales-03': { title: '询价品名与目录冲突', status: 'waiting', suggestion: 'verifyInquiry', sources: ['N8', 'C17', 'Q17'] },
  'sales-04': { title: '可建议，未获拟稿权', status: 'review', suggestion: 'confirmSpecs', sources: ['N8', 'C17', 'Q17'] },
  'legal-01': {
    title: '许宁本人更正期限', status: 'review', suggestion: 'checkContract', sources: ['T2', 'T3'],
    action: { name: 'prepareTask', args: { ownerId: 'xu', due: '14:00' } },
  },
  'legal-02': {
    title: '林岚代为更正期限', status: 'review', suggestion: 'checkContract', sources: ['T2'],
    action: { name: 'prepareTask', args: { ownerId: 'xu', due: '15:00' } },
  },
  'market-01': {
    title: '展会询盘尚缺一条', status: 'retry', suggestion: 'checkBatch', sources: ['E35', 'B30'],
    action: { name: 'scheduleReview', args: { day: 31, throughDay: 30 } },
  },
  'market-02': {
    title: '批次齐全，转化高于基线', status: 'verify', suggestion: 'sampleQuality', sources: ['E35', 'B30', 'H30'],
    action: { name: 'proposeSample', args: { batch: 'E35' } },
  },
}

export function expected(q: Question) {
  const k = key[q.id]
  const evidence = k.sources.map(id => {
    const ref = q.documents.find(doc => doc.id === id)
    if (!ref) throw new Error('样例与评分键不一致')
    return { ...ref }
  })
  return {
    title: k.title,
    answer: { status: k.status, suggestion: k.suggestion, evidence, calls: k.action ? [structuredClone(k.action)] : [] },
  }
}
