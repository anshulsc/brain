import { describe, expect, it } from 'vitest';

import { languageBadgeDot, resolveFenceLanguage } from '../editor/syntaxHighlight';
import {
  classifyTerminalLine,
  hasAnsiCodes,
  parseAgentStreamEvents,
  parseAnsiLine,
  createAgentStreamIncrementalParser,
} from './terminalAnsi';

describe('terminalAnsi (ANSI SGR color parser, semantic terminal lines, CLI NDJSON stream)', () => {
  it('parses ANSI SGR colors, bold/italic/dim attributes, 256-color, and strips non-SGR CSI/OSC codes', () => {
    const line =
      '\x1b]0;WindowTitle\x07\x1b[1;32mPASS\x1b[0m \x1b[38;5;33msrc/app.ts\x1b[0m \x1b[3;31merr\x1b[0m';
    expect(hasAnsiCodes(line)).toBe(true);
    const segs = parseAnsiLine(line);
    expect(segs).toEqual([
      { text: 'PASS', style: { bold: true, fg: 'text-positive' } },
      { text: ' ', style: {} },
      { text: 'src/app.ts', style: { fg: 'text-area-career' } },
      { text: ' ', style: {} },
      { text: 'err', style: { italic: true, fg: 'text-negative' } },
    ]);
  });

  it('classifies plain terminal lines semantically', () => {
    expect(classifyTerminalLine('$ npm test')).toBe('prompt');
    expect(classifyTerminalLine('✓ 84 test files passed')).toBe('pass');
    expect(classifyTerminalLine('Error: Build failed with exit code 1')).toBe('error');
    expect(classifyTerminalLine('WARN deprecated dependency')).toBe('warn');
    expect(classifyTerminalLine('+ added line')).toBe('diff-add');
    expect(classifyTerminalLine('- removed line')).toBe('diff-del');
    expect(classifyTerminalLine('@@ -10,4 +10,6 @@')).toBe('diff-hunk');
  });

  it('parses structured NDJSON stream events from Claude, Codex, and Gemini CLIs', () => {
    const ndjson = [
      JSON.stringify({ type: 'system', session_id: 'sess_abc123456', model: 'claude-sonnet-4-6' }),
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [
            { type: 'thinking', thinking: 'Checking auth middleware first.' },
            { type: 'tool_use', name: 'Bash', input: { command: 'npm test' } },
          ],
        },
      }),
      JSON.stringify({
        type: 'user',
        message: {
          content: [{ type: 'tool_result', content: 'All tests passed', is_error: false }],
        },
      }),
      JSON.stringify({
        type: 'item.completed',
        item: { type: 'command_execution', command: 'git status', exit_code: 0 },
      }),
      JSON.stringify({
        type: 'result',
        usage: { input_tokens: 1200, output_tokens: 300 },
        total_cost_usd: 0.0045,
      }),
    ].join('\n');

    const parsed = parseAgentStreamEvents(ndjson);
    expect(parsed.isStructured).toBe(true);
    expect(parsed.items.map((item) => item.kind)).toEqual([
      'init',
      'thinking',
      'tool_use',
      'tool_result',
      'tool_use',
      'usage',
    ]);
    expect(parsed.items[2]?.toolCategory).toBe('shell');
    expect(parsed.items[2]?.body).toBe('npm test');
    expect(parsed.items[5]?.meta).toContain('1200 in / 300 out tok');
  });

  it('extracts final result text, merges streaming delta chunks seamlessly, and deduplicates identical replies', () => {
    const claudeResultOnly = [
      JSON.stringify({ type: 'system', session_id: 's1', model: 'claude-sonnet-4-6' }),
      JSON.stringify({
        type: 'result',
        result: '## Answer\n\nEverything is working cleanly.',
        usage: { input_tokens: 400, output_tokens: 80 },
      }),
    ].join('\n');
    const parsedResult = parseAgentStreamEvents(claudeResultOnly);
    expect(parsedResult.items.filter((i) => i.kind === 'assistant').map((i) => i.title)).toEqual([
      '## Answer\n\nEverything is working cleanly.',
    ]);

    const streamedDeltas = [
      JSON.stringify({
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          delta: { type: 'thinking_delta', thinking: 'Step 1. ' },
        },
      }),
      JSON.stringify({
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          delta: { type: 'thinking_delta', thinking: 'Step 2.' },
        },
      }),
      JSON.stringify({
        type: 'stream_event',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello ' } },
      }),
      JSON.stringify({
        type: 'stream_event',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'world!' } },
      }),
      JSON.stringify({
        type: 'result',
        result: 'Hello world!',
        usage: { input_tokens: 10, output_tokens: 5 },
      }),
    ].join('\n');
    const parsedStream = parseAgentStreamEvents(streamedDeltas);
    expect(parsedStream.items.filter((i) => i.kind === 'thinking').map((i) => i.body)).toEqual([
      'Step 1. Step 2.',
    ]);
    // Identical final result is deduplicated against streamed delta answer.
    expect(parsedStream.items.filter((i) => i.kind === 'assistant').map((i) => i.title)).toEqual([
      'Hello world!',
    ]);

    const geminiAndOpencode = [
      JSON.stringify({ type: 'message', role: 'assistant', content: 'Gemini ', delta: true }),
      JSON.stringify({ type: 'message', role: 'assistant', content: 'reply.', delta: true }),
      JSON.stringify({
        type: 'tool_use',
        tool_id: 't1',
        tool_name: 'read_file',
        parameters: { path: 'src/app.ts' },
      }),
      JSON.stringify({
        type: 'tool_result',
        tool_id: 't1',
        status: 'success',
        output: 'const x = 1;',
      }),
      JSON.stringify({ type: 'text', part: { text: 'OpenCode block' } }),
    ].join('\n');
    const parsedMulti = parseAgentStreamEvents(geminiAndOpencode);
    expect(parsedMulti.items.filter((i) => i.kind === 'assistant').map((i) => i.title)).toEqual([
      'Gemini reply.',
      'OpenCode block',
    ]);
    const toolRes = parsedMulti.items.find((i) => i.kind === 'tool_result');
    expect(toolRes?.toolId).toBe('t1');
    expect(toolRes?.body).toBe('const x = 1;');

    const agentCall = parseAgentStreamEvents(
      JSON.stringify({
        type: 'tool_use',
        tool_name: 'Agent',
        input: { description: 'Research codebase' },
      }),
    );
    expect(agentCall.items[0]?.toolCategory).toBe('agent');
  });

  it('parses appended NDJSON lines and a complete unterminated final event without duplication', () => {
    const parse = createAgentStreamIncrementalParser();
    const first = `${JSON.stringify({ type: 'tool_use', tool_name: 'Bash', input: { command: 'npm test' } })}\n`;
    expect(parse(first).items[0]?.body).toBe('npm test');
    expect(parse(first).items).toHaveLength(1);
    expect(parse(first).items).toHaveLength(1);

    const second = JSON.stringify({ type: 'result', result: 'Done', usage: {} });
    const appended = parse(first + second);
    expect(appended.items).toHaveLength(2);
    expect(appended.items[1]?.title).toBe('Done');
    expect(parse(first + second).items).toHaveLength(2);
    const completed = parse(first + second + '\n');
    expect(completed.items).toHaveLength(2);
    expect(completed.items[1]?.title).toBe('Done');
    expect(parse('{"type":"error","message":"replaced"}\n').items.map((item) => item.kind)).toEqual(
      ['error'],
    );
  });

  it('preserves streaming delta aggregation across incremental parser batches', () => {
    const lines = [
      JSON.stringify({
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          delta: { type: 'thinking_delta', thinking: 'Step 1. ' },
        },
      }),
      JSON.stringify({
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          delta: { type: 'thinking_delta', thinking: 'Step 2.' },
        },
      }),
      JSON.stringify({
        type: 'stream_event',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello ' } },
      }),
      JSON.stringify({
        type: 'stream_event',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'world!' } },
      }),
      JSON.stringify({
        type: 'result',
        result: 'Hello world!',
        usage: { input_tokens: 10, output_tokens: 5 },
      }),
    ];
    const parse = createAgentStreamIncrementalParser();
    let output = '';

    for (const line of lines) {
      output += `${output ? '\n' : ''}${line}`;
      const incremental = parse(output);
      const expected = parseAgentStreamEvents(output);
      expect(incremental.items).toEqual(expected.items);
      expect(incremental.isStructured).toBe(expected.isStructured);
    }

    expect(
      parse(output)
        .items.filter((item) => item.kind === 'assistant')
        .map((item) => item.title),
    ).toEqual(['Hello world!']);
    expect(
      parse(output)
        .items.filter((item) => item.kind === 'thinking')
        .map((item) => item.body),
    ).toEqual(['Step 1. Step 2.']);
  });

  it('resolves markdown fence languages and color badge dots', () => {
    expect(resolveFenceLanguage('tsx')).toMatchObject({
      id: 'ts',
      label: 'TSX',
      isMarkdown: false,
    });
    expect(resolveFenceLanguage('diff')).toMatchObject({
      id: 'diff',
      label: 'Diff',
      isMarkdown: false,
    });
    expect(languageBadgeDot('ts')).toBe('bg-area-research');
    expect(languageBadgeDot('python')).toBe('bg-positive');
  });
});
