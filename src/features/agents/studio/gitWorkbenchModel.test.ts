import { describe, expect, it } from 'vitest';
import {
  formatBugBotFindingPrompt,
  formatFailedCheckPrompt,
  formatPrReviewThreadPrompt,
} from './gitWorkbenchModel';

describe('Git workbench agent handoff prompts', () => {
  it('formats a BugBot finding with its anchor, rationale, and suggested fix', () => {
    const prompt = formatBugBotFindingPrompt({
      file: 'src/example.ts',
      line: 17,
      severity: 'high',
      title: 'Empty input crashes',
      explanation: 'The first item is read before checking the array length.',
      suggestedFix: 'Return early for an empty array.',
    });
    expect(prompt).toContain('src/example.ts:17');
    expect(prompt).toContain('high-severity');
    expect(prompt).toContain('Return early for an empty array.');
    expect(prompt).toContain('smallest correct change');
  });

  it('keeps failed CI logs and run identity in the agent handoff', () => {
    const prompt = formatFailedCheckPrompt('Tests', '12345', 'AssertionError: expected true\n');
    expect(prompt).toContain('Actions run 12345');
    expect(prompt).toContain('AssertionError: expected true');
    expect(prompt).toContain('reproduce the failure');
  });

  it('formats all unresolved review comments without pretending resolution happened', () => {
    const prompt = formatPrReviewThreadPrompt({
      id: 'thread-1',
      isResolved: false,
      path: 'src/example.ts',
      line: 9,
      comments: [
        { author: 'first', body: 'Handle null.', path: 'src/example.ts', line: 9 },
        { author: 'second', body: 'Add a regression test.', path: 'src/example.ts', line: 9 },
      ],
    });
    expect(prompt).toContain('src/example.ts:9');
    expect(prompt).toContain('@first');
    expect(prompt).toContain('Handle null.');
    expect(prompt).toContain('@second');
    expect(prompt).toContain('do not merely mark the thread resolved');
  });
});
