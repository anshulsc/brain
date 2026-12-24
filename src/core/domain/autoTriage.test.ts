import { describe, expect, it } from 'vitest';

import { classifyCapture } from '@/core/domain/autoTriage';

describe('classifyCapture (autoTriage)', () => {
  it('classifies arXiv URLs and bare arXiv IDs as research papers', () => {
    const byUrl = classifyCapture('https://arxiv.org/abs/2401.12345 FlashAttention-3');
    expect(byUrl.type).toBe('paper');
    expect(byUrl.area).toBe('research');
    expect(byUrl.tags).toContain('arxiv');
    expect(byUrl.cleanTitle).toBe('FlashAttention-3');
    expect(byUrl.confidence).toBe('high');

    const byId = classifyCapture('Read arXiv:2307.09288 Llama 2');
    expect(byId.type).toBe('paper');
    expect(byId.area).toBe('research');
    expect(byId.url).toBe('https://arxiv.org/abs/2307.09288');
  });

  it('classifies DOI links and bare DOIs as research papers with doi field', () => {
    const byUrl = classifyCapture('https://doi.org/10.1145/358916.361990');
    expect(byUrl.type).toBe('paper');
    expect(byUrl.area).toBe('research');
    expect(byUrl.fields?.doi).toBe('10.1145/358916.361990');

    const byBare = classifyCapture('Check paper doi:10.1038/s41586-021-03819-2 AlphaFold');
    expect(byBare.type).toBe('paper');
    expect(byBare.fields?.doi).toBe('10.1038/s41586-021-03819-2');
  });

  it('classifies GitHub PRs/issues as craft tasks and repos as craft links', () => {
    const pr = classifyCapture('https://github.com/org/brain/pull/42 Fix PTY resize');
    expect(pr.type).toBe('task');
    expect(pr.area).toBe('craft');
    expect(pr.tags).toEqual(expect.arrayContaining(['github', 'pr']));
    expect(pr.cleanTitle).toBe('Fix PTY resize');

    const issue = classifyCapture('https://github.com/org/brain/issues/101');
    expect(issue.type).toBe('task');
    expect(issue.area).toBe('craft');
    expect(issue.tags).toContain('issue');

    const repo = classifyCapture('https://github.com/vitejs/vite');
    expect(repo.type).toBe('link');
    expect(repo.area).toBe('craft');
    expect(repo.fields?.kind).toBe('repo');
  });

  it('classifies YouTube links as watch (learning for lectures, culture otherwise)', () => {
    const lecture = classifyCapture(
      'https://www.youtube.com/watch?v=abc123 Stanford CS224N Lecture 5 - YouTube',
    );
    expect(lecture.type).toBe('watch');
    expect(lecture.area).toBe('learning');
    expect(lecture.cleanTitle).toBe('Stanford CS224N Lecture 5');

    const film = classifyCapture('https://youtu.be/xyz789 Dune cinematography breakdown');
    expect(film.type).toBe('watch');
    expect(film.area).toBe('culture');
  });

  it('classifies ISBN and Goodreads captures as books', () => {
    const isbn = classifyCapture('Designing Data-Intensive Applications ISBN 978-1449373320');
    expect(isbn.type).toBe('book');
    expect(isbn.tags).toContain('isbn');

    const gr = classifyCapture('https://www.goodreads.com/book/show/40961427-1984');
    expect(gr.type).toBe('book');
  });

  it('classifies action tasks, ideas, inline tags, and screen context gracefully', () => {
    const task = classifyCapture('TODO: Pay quarterly tax invoice #finance');
    expect(task.type).toBe('task');
    expect(task.area).toBe('money');
    expect(task.tags).toContain('finance');
    expect(task.cleanTitle).toBe('Pay quarterly tax invoice');

    const idea = classifyCapture('Idea: Local Merkle repo index for agents');
    expect(idea.type).toBe('idea');
    expect(idea.cleanTitle).toBe('Local Merkle repo index for agents');

    const withContext = classifyCapture('', {
      context: {
        sourceApp: 'Safari',
        windowTitle: 'Scaling Laws for Neural Language Models - arXiv',
        browserUrl: 'https://arxiv.org/abs/2001.08361',
      },
    });
    expect(withContext.type).toBe('paper');
    expect(withContext.cleanTitle).toBe('Scaling Laws for Neural Language Models');
  });
});
