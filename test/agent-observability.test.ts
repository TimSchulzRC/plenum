import assert from 'node:assert/strict'
import { test } from 'node:test'
import { aiEventProperties, aiToolName } from '../src/main/agent/observability'

test('aiToolName keeps Claude Code and Plenum tools and hides other MCP servers', () => {
  assert.equal(aiToolName('Bash'), 'Bash')
  assert.equal(aiToolName('WebFetch'), 'WebFetch')
  assert.equal(aiToolName('mcp__plenum__draft_mail'), 'mcp__plenum__draft_mail')
  assert.equal(aiToolName('mcp__acme-crm__find_customer'), 'mcp')
  assert.equal(aiToolName('mcp__plenumx__list'), 'mcp')
  assert.equal(aiToolName('weird name with spaces'), 'other')
})

test('aiEventProperties drops content and renames tool spans', () => {
  const props = aiEventProperties({
    $ai_model: 'claude-haiku-4-5',
    $ai_input_tokens: 12,
    $ai_input: [{ role: 'user', content: 'secret' }],
    $ai_output_choices: [{ role: 'assistant', content: 'secret' }],
    $ai_input_state: { command: 'secret' },
    $ai_output_state: 'secret',
    $ai_tools: [{ name: 'x' }],
    $ai_span_type: 'tool',
    $ai_span_name: 'mcp__private-server__lookup'
  })
  assert.deepEqual(props, { $ai_model: 'claude-haiku-4-5', $ai_input_tokens: 12, $ai_span_type: 'tool', $ai_span_name: 'mcp' })
  assert.ok(!JSON.stringify(props).includes('secret'))
})

test('aiEventProperties leaves generation span names alone', () => {
  assert.equal(aiEventProperties({ $ai_span_name: 'generation_1' }).$ai_span_name, 'generation_1')
})
