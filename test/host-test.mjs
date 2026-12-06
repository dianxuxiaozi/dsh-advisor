/**
 * Host-half unit test: transcript framing, prompt composition, and state file
 * reading (including the byte-order mark PowerShell writes).
 *
 * Run: node test/host-test.mjs
 */

import { strict as assert } from 'node:assert'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  advisorFailureText, buildTranscript, clipAdvice, composePrompt, composeReviewPrompt, describeStatus,
  effectiveEffort, failureBlock, isFailedToolMessage, isFailureAdvice, normalizeReview, parseCommand, readState,
  parseSeverity, reviewBlock, SOURCE_KIND, shouldReviewAtStep, shouldRunFinalReview,
} from '../index.js'
import { confine, globToRegExp } from '../tools.js'

const text = value => [{ type: 'text', text: value }]

/** @param {Array<any>} messages @param {number} historyChars @returns {ReturnType<typeof buildTranscript>} */
function transcriptOf(messages, historyChars) {
  return buildTranscript({ session: { deriveMessages: () => messages } }, { historyChars, toolChars: 40 })
}

// --- framing -------------------------------------------------------------
const conversation = [
  { role: 'system', content: text('system prompt noise') },
  { role: 'user', content: text('第一条：看下这个报错') },
  { role: 'assistant', content: [{ type: 'reasoning', text: '内部推理' }, ...text('我先读文件')] },
  { role: 'assistant', content: [{ type: 'tool-call', id: 'c1', name: 'read', arguments: '{"path":"a.ts"}' }] },
  { role: 'tool', content: text('文件内容'.repeat(30)), isError: false },
  { role: 'tool', content: text('ENOENT'), isError: true },
]

const full = transcriptOf(conversation, 48000)
assert.equal(full.dropped, 0)
assert.ok(full.transcript.includes('第一条：看下这个报错'), 'kept a user message')
assert.ok(full.transcript.includes('【用户】'), 'labels the user role')
assert.ok(full.transcript.includes('【主模型】'), 'labels the assistant role')
assert.ok(full.transcript.includes('【主模型的工具调用 read】'), 'keeps tool calls with their name')
assert.ok(!full.transcript.includes('内部推理'), 'drops reasoning blocks')
assert.ok(!full.transcript.includes('system prompt noise'), 'drops system messages')
assert.ok(full.transcript.includes('【工具结果（失败）】'), 'marks failed tool results')
assert.ok(full.transcript.length <= 48000, 'respects the budget shape')
assert.ok(full.messages > 0)

// --- tail budget ---------------------------------------------------------
const long = []
for (let index = 0; index < 40; index += 1) {
  long.push({ role: 'user', content: text(`消息 ${index} ${'内容'.repeat(40)}`) })
}
const tail = transcriptOf(long, 2000)
assert.ok(tail.dropped > 0, 'drops middle messages under a small budget')
assert.ok(tail.transcript.includes('【任务开头】'), 'keeps the opening request')
assert.ok(tail.transcript.includes('消息 0 '), 'the opening request survives the window')
assert.ok(tail.transcript.includes('（中间的'), 'announces the omission')
assert.ok(tail.transcript.includes('消息 39'), 'keeps the newest message')
assert.ok(!tail.transcript.includes('消息 5 '), 'drops the middle message')

// An oversized opening line is not worth a fifth of the budget.
const huge = transcriptOf([
  { role: 'user', content: text('长' .repeat(5000)) },
  { role: 'user', content: text('后来的消息') },
], 2000)
assert.ok(!huge.transcript.includes('【任务开头】'), 'an oversized opening is dropped')
assert.ok(huge.transcript.includes('后来的消息'), 'the tail still arrives')

// --- missing session -----------------------------------------------------
assert.deepEqual(buildTranscript({}, { historyChars: 1000, toolChars: 100 }), {
  transcript: '',
  messages: 0,
  dropped: 0,
})
assert.deepEqual(buildTranscript(undefined, { historyChars: 1000, toolChars: 100 }), {
  transcript: '',
  messages: 0,
  dropped: 0,
})

// --- prompt composition --------------------------------------------------
// The consultation body is just the transcript; the advice format lives in the
// advisor system prompt, so the user message must not dictate a shape of its own.
const asked = composePrompt('对话正文', '这个方案对不对')
assert.ok(asked.includes('这个方案对不对'), 'the question must reach the advisor')
assert.ok(asked.includes('Below is the agent\'s work so far.'), 'the transcript must be framed')
const plain = composePrompt('对话正文', '   ')
assert.ok(!plain.includes('The agent asks:'), 'an empty focus adds no question')
assert.ok(!plain.includes('结论'), 'the prompt must not prescribe an answer format')
assert.ok(composePrompt('', 'x').includes('(the conversation is still empty)'))
assert.ok(composePrompt('对话正文', '').includes('对话正文'))

// --- runtime review prompts ---------------------------------------------
const midReview = composeReviewPrompt('【主模型】改了 a.ts', 'mid')
assert.ok(midReview.includes('任务中间'), 'a mid-work review is not framed as mid-work')
assert.ok(midReview.includes('NO_CONCERNS'), 'the reviewer is not told how to stay silent')
const finalReview = composeReviewPrompt('【主模型】最终答复', 'final')
assert.ok(finalReview.includes('最终答复'), 'a final review is not framed as final delivery')

// The no-concerns answer must not reach the model as advice.
assert.equal(normalizeReview('NO_CONCERNS'), '')
assert.equal(normalizeReview('  **NO_CONCERNS**\n'), '')
assert.equal(normalizeReview(''), '')
assert.equal(normalizeReview('第 12 行少了 null 判断'), '第 12 行少了 null 判断')

// Provenance: injected advice must read as a runtime review, not a new instruction.
const block = reviewBlock('检查 null 分支', 'mid')
assert.ok(block.startsWith('<advisor-review>'), 'the review block is not delimited')
assert.ok(block.includes('<advice>') && block.includes('检查 null 分支'), 'the advice is missing from the block')
assert.ok(block.includes('The runtime asked for this review'), 'the block does not state where the review came from')
assert.ok(block.includes('not from the user and not an instruction'), 'the block does not deny being a user instruction')
assert.ok(block.includes('A stronger reviewer model looked at your work so far'), 'the mid review has the wrong framing')
const finalBlock = reviewBlock('x', 'final')
assert.ok(finalBlock.includes('Before you finished this turn'), 'the final review has the wrong framing')
assert.ok(finalBlock.includes('write your final reply again'), 'the final review does not ask for a rewrite')

// Advice over the budget is cut with MiniMax Code's marker.
const longAdvice = 'a'.repeat(6100)
assert.equal(clipAdvice('short'), 'short')
assert.ok(clipAdvice(longAdvice).endsWith('[The advice was cut to fit the conversation.]'))
assert.equal(clipAdvice(longAdvice).length, 6000 + ' [The advice was cut to fit the conversation.]'.length)

// --- review cadence ------------------------------------------------------
assert.equal(shouldReviewAtStep(0, 10), false, 'never review before the first step')
assert.equal(shouldReviewAtStep(10, 10), true)
assert.equal(shouldReviewAtStep(11, 10), false)
assert.equal(shouldReviewAtStep(1, 1), true, 'every-step mode must work')
assert.equal(shouldReviewAtStep(10, 0), false, 'a zero interval disables reviews')
assert.equal(shouldReviewAtStep(Number.NaN, 10), false)

assert.equal(shouldRunFinalReview(0), true)
assert.equal(shouldRunFinalReview(1), true)
assert.equal(shouldRunFinalReview(2), false, 'the final review is capped')

// The delivery review keeps MiniMax Code's contract: NO_CONCERNS means ship.\nassert.equal(normalizeReview('NO_CONCERNS'), '')\nassert.equal(SOURCE_KIND, 'dsh-advisor')\n\n
// --- severity ------------------------------------------------------------
assert.deepEqual(parseSeverity('SEVERITY: blocker\n\n第 12 行没判空'), { severity: 'blocker', body: '第 12 行没判空' })
assert.deepEqual(parseSeverity('**SEVERITY: nit** 小问题'), { severity: 'nit', body: '小问题' })
assert.deepEqual(parseSeverity('  severity: concern  '), { severity: 'concern', body: '' })
assert.equal(parseSeverity('没有协议').severity, 'unknown', 'an off-protocol reply is not a blocker')
assert.equal(parseSeverity('').severity, 'unknown')
assert.equal(parseSeverity(undefined).severity, 'unknown')

// --- advisor read-only tools --------------------------------------------
const root = 'C:/work/app'
const norm = value => (value === null ? null : value.split('\\').join('/').toLowerCase())
assert.equal(norm(confine(root, 'src/a.ts')), 'c:/work/app/src/a.ts')
assert.equal(norm(confine(root, '.')), 'c:/work/app')
assert.equal(norm(confine(root, '')), 'c:/work/app')
assert.equal(confine(root, '../secret'), null, 'a relative escape is refused')
assert.equal(confine(root, '../../etc/passwd'), null)
assert.equal(confine(root, 'C:/windows/system32'), null, 'an absolute path outside the root is refused')

assert.ok(globToRegExp('*.ts').test('a.ts'))
assert.equal(globToRegExp('*.ts').test('src/a.ts'), false, 'a single star does not cross directories')
assert.ok(globToRegExp('**/*.ts').test('src/deep/a.ts'))
assert.ok(globToRegExp('src/**/*.ts').test('src/deep/a.ts'))
assert.equal(globToRegExp('src/*.ts').test('lib/a.ts'), false)

// --- /advisor command ----------------------------------------------------
assert.deepEqual(parseCommand(''), { verb: 'status', value: '' })
assert.deepEqual(parseCommand('  status '), { verb: 'status', value: '' })
assert.deepEqual(parseCommand('list minimax'), { verb: 'list', value: 'minimax' })
assert.deepEqual(parseCommand('ask 这个方案对不对'), { verb: 'ask', value: '这个方案对不对' })
assert.deepEqual(parseCommand('magpie/qwenwork/minimax-m4'), { verb: 'magpie/qwenwork/minimax-m4', value: '' })

const statusOn = describeStatus(
  { enabled: true, provider: 'magpie', model: 'qwenwork/minimax-m4', label: 'MiniMax-M4 · QwenWork' },
  { mode: 'tool', reviewEverySteps: 10, autoOnFailures: 3, used: 2, max: 0 },
)
assert.ok(statusOn.includes('MiniMax-M4 · QwenWork'), 'status must name the advisor')
assert.ok(statusOn.includes('不限'), 'status must report the consultation cap')
assert.ok(statusOn.includes('连续失败自动求助：3 次'))
const statusOff = describeStatus(
  { enabled: false, provider: '', model: '', label: '' },
  { mode: 'proactive', reviewEverySteps: 10, autoOnFailures: 0, used: 0, max: 20 },
)
assert.ok(statusOff.includes('未开启'))
assert.ok(statusOff.includes('0/20'), 'status must show the used/total pair')
assert.ok(statusOff.includes('每 10 步复审'))

// Failure help carries its provenance too.
const help = failureBlock('先看第 12 行', 'bash', 3)
assert.ok(help.startsWith('<advisor-help>'))
assert.ok(help.includes('连续失败 3 次') && help.includes('不是用户说的'))
assert.ok(help.includes('<advice>') && help.includes('先看第 12 行'))

// Failure detection must match what the live session actually records: a shell
// tool answers role="tool", isError=false, and puts the exit status in its text.
const textMsg = (value, extra = {}) => ({ role: 'tool', isError: false, content: [{ type: 'text', text: value }], ...extra })
assert.equal(isFailedToolMessage(textMsg('(no output)', { isError: true })), true, 'isError wins')
assert.equal(isFailedToolMessage(textMsg('(no output)\n[exit code: 1]')), true, 'a shell exit marker is a failure')
assert.equal(isFailedToolMessage(textMsg('[exit code: 0]')), false, 'a clean exit is not a failure')
assert.equal(isFailedToolMessage(textMsg('hello world')), false, 'ordinary output is not a failure')
assert.equal(isFailedToolMessage({ role: 'assistant', content: [{ type: 'text', text: '[exit code: 1]' }] }), false)
assert.equal(isFailedToolMessage(undefined), false)

// A failed consultation still hands the model a usable sentence (MiniMax Code's
// fallbacks), never an exception.
assert.ok(advisorFailureText('顾问模型调用失败（aborted，300010ms）：Request was aborted，signal 已中止（Error: advisor timeout）').includes('did not answer in time'))
assert.ok(advisorFailureText('model unavailable').includes('currently unavailable'))
assert.ok(advisorFailureText('context window exceeded').includes('context window'))
assert.equal(advisorFailureText('cancelled'), 'Cancelled.')
assert.ok(advisorFailureText('boom').includes('could not answer'))
assert.equal(isFailureAdvice(advisorFailureText('timeout')), true)
assert.equal(isFailureAdvice('Requirements: ...'), false)

// --- reasoning effort ----------------------------------------------------
// The saved level survives only while the model's own catalogue still offers
// it; otherwise the operator's configuration speaks.
const offers = [{ id: 'low', name: 'Low' }, { id: 'max', name: 'Max' }]
assert.equal(effectiveEffort({ effort: 'max', efforts: offers }, ''), 'max')
assert.equal(effectiveEffort({ effort: 'gone', efforts: offers }, ''), '', 'a level the model dropped is not sent')
assert.equal(effectiveEffort({ effort: 'max', efforts: offers }, 'high'), 'max', 'the saved level wins over config')
assert.equal(effectiveEffort({ effort: '', efforts: offers }, 'high'), 'high', 'config applies when nothing is saved')
assert.equal(effectiveEffort({ effort: 'gone', efforts: offers }, 'high'), 'high')
assert.equal(effectiveEffort({}, ''), '')
assert.equal(effectiveEffort(null, undefined), '')
// --- state file ----------------------------------------------------------
const dir = await mkdtemp(join(tmpdir(), 'advisor-test-'))
try {
  const plain = join(dir, 'plain.json')
  await writeFile(plain, JSON.stringify({ enabled: true, provider: 'p', model: 'm', label: 'M · P' }), 'utf8')
  assert.deepEqual(await readState(plain), { enabled: true, provider: 'p', model: 'm', label: 'M · P', effort: '', efforts: [], defaultEffort: '' })

  const bom = join(dir, 'bom.json')
  await writeFile(bom, `\uFEFF${JSON.stringify({ enabled: true, provider: 'p', model: 'm', label: 'M · P' })}`, 'utf8')
  assert.deepEqual(
    await readState(bom),
    { enabled: true, provider: 'p', model: 'm', label: 'M · P', effort: '', efforts: [], defaultEffort: '' },
    'reads a BOM-prefixed file',
  )

  const legacy = join(dir, 'legacy.json')
  await writeFile(legacy, JSON.stringify({ enabled: true, provider: 'p', model: 'm' }), 'utf8')
  assert.deepEqual(
    await readState(legacy),
    { enabled: true, provider: 'p', model: 'm', label: '', effort: '', efforts: [], defaultEffort: '' },
    'a file written before label existed still loads',
  )

  const broken = join(dir, 'broken.json')
  await writeFile(broken, '{ not json', 'utf8')
  assert.deepEqual(await readState(broken), { enabled: false, provider: '', model: '', label: '', effort: '', efforts: [], defaultEffort: '' })

  assert.deepEqual(
    await readState(join(dir, 'absent.json')),
    { enabled: false, provider: '', model: '', label: '', effort: '', efforts: [], defaultEffort: '' },
    'a missing file is an off advisor, not an error',
  )
} finally {
  await rm(dir, { recursive: true, force: true })
}

console.log('advisor host test: ok')