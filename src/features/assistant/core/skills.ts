/**
 * Skills: routines the assistant can be handed with one word. Typing `/` in the box
 * lists them; `/paper <link>` or `/today` sends the full instructions on the owner's
 * behalf, while the conversation shows only what was typed.
 *
 * Some are built in. Any note in the assistant's notebook named `skill-<name>` is one
 * too, so a routine can be written once ("make a skill that…") and reused; a custom
 * skill with a built-in's name replaces it.
 */
import type { AiNote } from '@/core/desktop/aiBridge';

export interface Skill {
  name: string;
  title: string;
  /** What to type after the name, when the skill needs something to work on. */
  takes?: string;
  /** Custom skills are instructions in a notebook file; built-ins carry their own. */
  custom?: true;
}

const BUILT_IN: (Skill & { run: string })[] = [
  {
    name: 'today',
    title: 'Plan my day',
    run: 'Plan my day. Check list_due for the next 3 days, list_habits, the inbox, and recent_activity for the last 3 days. Then give me a short plan: what is overdue or due, the two or three things most worth doing today and why, and which habits are still open. No more than twelve lines. Do not change anything.',
  },
  {
    name: 'triage',
    title: 'Sort my inbox',
    run: 'Sort my inbox. Read list_inbox. For each capture decide what it should become (the node type, areas, a clean title, tags, and fields where obvious; fetch a link if it has one), search first so you do not duplicate, and propose create_node with capture_id so it leaves the inbox. If one is not worth keeping, say so instead of proposing it.',
  },
  {
    name: 'review',
    title: 'Weekly review',
    run: 'Run my weekly review. Use recent_activity for 7 days, list_recent for 7 days, and list_due for 14 days. Tell me: what I actually did (habits kept and missed, focus time and on what, what I added), what slipped, and what next week needs. Be specific and honest, with numbers. Finish with three suggestions at most. Do not change anything.',
  },
  {
    name: 'paper',
    title: 'File a paper',
    takes: 'a link to the paper or its PDF',
    run: 'File this paper. Read it with read_pdf (for arXiv use the /pdf/ address), search my nodes so it is not a duplicate, then propose create_node as a paper with the authors, year, venue, topic, relevance and key insight filled in, a two-sentence summary in your own words, status to_read, and the link in url. Then propose links to the people, projects or papers of mine it clearly relates to.',
  },
  {
    name: 'file',
    title: 'File a link',
    takes: 'a link',
    run: 'File this link. Fetch it, decide what kind of node it should be and which areas it belongs to, search so it is not a duplicate, and propose create_node with a summary in your own words and the type\'s fields filled in. Then propose links to clearly related nodes.',
  },
  {
    name: 'research',
    title: 'Look something up',
    takes: 'a topic or question',
    run: 'Research this for me with deep_research. Give it three or four genuinely different search angles and matching brain_queries when my own context could matter. Read its source excerpts and failure list. Then give me a structured briefing: what is established, what is contested, what remains unknown, and inline [S#] citations plus a Sources list with titles and URLs for web claims; name any Brain items used. Prefer primary sources and do not cite an engine answer as proof. Offer to save it as a note; do not create anything unless I say so.',
  },
  {
    name: 'project',
    title: 'Where a project stands',
    takes: 'the project name',
    run: 'Tell me where this project stands. Find it with search_nodes, read it with get_project, and report: progress, what is open, what was finished recently, whether it has a next step and a target date, and what looks stuck. If the next step is missing, propose one with add_todo.',
  },
  {
    name: 'loose',
    title: 'Tidy loose ends',
    run: 'Find my loose ends. Use list_unlinked, and for up to eight of the most interesting, search for nodes each clearly relates to and propose link_nodes. Mention any that look stale enough to archive, but do not propose archiving unless I ask.',
  },
  {
    name: 'know',
    title: 'Get to know me',
    run: 'Get to know me better. Read your about-owner note if it exists and look at what my nodes say about my goals. Then ask me five short questions about what you still do not know that would help you work for me (ask them all at once). When I answer, write the improved about-owner note.',
  },
];

/** Built-ins, with any `skill-<name>` notebook file added or taking a built-in's place. */
export function allSkills(notes: readonly AiNote[]): Skill[] {
  const custom = notes
    .filter((note) => note.name.startsWith('skill-') && note.name.length > 6)
    .map((note): Skill => ({ name: note.name.slice(6), title: note.title || note.name.slice(6), takes: 'anything it needs (optional)', custom: true }));
  const taken = new Set(custom.map((skill) => skill.name));
  return [...BUILT_IN.filter((skill) => !taken.has(skill.name)).map(({ name, title, takes }): Skill => ({ name, title, ...(takes ? { takes } : {}) })), ...custom];
}

/** What is being typed, as a skill name and the rest; null unless the text starts with `/`. */
export function parseSlash(text: string): { name: string; rest: string; naming: boolean } | null {
  const match = /^\/([a-z0-9-]*)(\s+([\s\S]*))?$/.exec(text);
  if (!match) return null;
  return { name: match[1] ?? '', rest: (match[3] ?? '').trim(), naming: match[2] === undefined };
}

/** The skills a half-typed name could still become. */
export const matchSkills = (skills: readonly Skill[], name: string): Skill[] =>
  skills.filter((skill) => skill.name.startsWith(name)).slice(0, 8);

/** The message the model receives for `/name rest`, or null when no skill has that name. */
export function expandSkill(skills: readonly Skill[], text: string): string | null {
  const slash = parseSlash(text.trim());
  const skill = slash && skills.find((candidate) => candidate.name === slash.name);
  if (!slash || !skill) return null;
  const subject = slash.rest ? `\n\nWhat it is about: ${slash.rest}` : '';
  if (skill.custom) return `Run my skill "${skill.name}". Read your note skill-${skill.name} first and follow its instructions exactly.${subject}`;
  return `${BUILT_IN.find((builtIn) => builtIn.name === skill.name)?.run ?? ''}${subject}`;
}
