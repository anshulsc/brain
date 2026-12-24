import { describe, expect, it } from 'vitest';

import { allSkills, expandSkill, matchSkills, parseSlash } from './skills';

const note = (name: string, title = '') => ({ name, title, chars: 10, updatedAt: 0 });
const skills = allSkills([note('skill-standup', 'Morning standup'), note('skill-today', 'My own morning'), note('about-owner'), note('skill-')]);

describe('skills', () => {
  it('reads what is being typed after a slash', () => {
    expect(parseSlash('/pa')).toEqual({ name: 'pa', rest: '', naming: true });
    expect(parseSlash('/paper  https://x.org/a.pdf ')).toEqual({ name: 'paper', rest: 'https://x.org/a.pdf', naming: false });
    expect(parseSlash('not a skill /paper')).toBeNull();
    expect(parseSlash('/Path/To/File')).toBeNull();
  });

  it('adds notebook skills and lets one replace a built-in of the same name', () => {
    expect(skills.find((skill) => skill.name === 'standup')).toMatchObject({ title: 'Morning standup', custom: true });
    expect(skills.filter((skill) => skill.name === 'today')).toEqual([expect.objectContaining({ title: 'My own morning', custom: true })]);
    expect(skills.some((skill) => skill.name === '' || skill.name === 'about-owner')).toBe(false);
  });

  it('narrows as the name is typed', () => {
    expect(matchSkills(skills, 'p').map((skill) => skill.name)).toEqual(['paper', 'project']);
    expect(matchSkills(skills, 'zz')).toEqual([]);
  });

  it('expands a built-in to its instructions with the subject attached', () => {
    const sent = expandSkill(skills, '/paper https://arxiv.org/abs/1706.03762');
    expect(sent).toContain('read_pdf');
    expect(sent).toContain('What it is about: https://arxiv.org/abs/1706.03762');
  });

  it('sends a custom skill to its note, and leaves anything else alone', () => {
    expect(expandSkill(skills, '/standup')).toBe('Run my skill "standup". Read your note skill-standup first and follow its instructions exactly.');
    expect(expandSkill(skills, '/nonexistent thing')).toBeNull();
    expect(expandSkill(skills, 'plain message')).toBeNull();
  });
});
