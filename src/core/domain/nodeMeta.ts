import {
  BookOpen,
  CheckSquare,
  Target,
  Lightbulb,
  Book,
  Film,
  Rocket,
  StickyNote,
  User,
  GraduationCap,
  FileSearch,
  FileText,
  Link2,
  CalendarClock,
  Layers,
  type LucideIcon,
} from 'lucide-react';

import type { NodeType } from '@/types/node';

/**
 * Type → label and icon. DATAMODEL.md §2: type is encoded by shape and icon,
 * area by colour — never both by colour. This is the shape half.
 *
 * Kept in lib rather than beside a component so files that render nodes export
 * only components (Fast Refresh).
 */
export const TYPE_META: Record<NodeType, { label: string; plural: string; icon: LucideIcon }> = {
  course: { label: 'Course', plural: 'Courses', icon: BookOpen },
  task: { label: 'Task', plural: 'Tasks', icon: CheckSquare },
  habit: { label: 'Habit', plural: 'Habits', icon: Target },
  idea: { label: 'Idea', plural: 'Ideas', icon: Lightbulb },
  book: { label: 'Book', plural: 'Books', icon: Book },
  watch: { label: 'Watch', plural: 'Watching', icon: Film },
  project: { label: 'Project', plural: 'Projects', icon: Rocket },
  note: { label: 'Note', plural: 'Notes', icon: StickyNote },
  person: { label: 'Person', plural: 'People', icon: User },
  application: { label: 'Application', plural: 'Applications', icon: GraduationCap },
  paper: { label: 'Paper', plural: 'Papers', icon: FileSearch },
  document: { label: 'Document', plural: 'Documents', icon: FileText },
  link: { label: 'Link', plural: 'Links', icon: Link2 },
  ritual: { label: 'Ritual', plural: 'Weekly plan', icon: CalendarClock },
  area: { label: 'Area', plural: 'Areas', icon: Layers },
};

/** The order types are listed in. Roughly "things I act on" before "things I keep". */
export const TYPE_ORDER: NodeType[] = [
  'task',
  'project',
  'course',
  'paper',
  'application',
  'person',
  'document',
  'idea',
  'note',
  'link',
  'book',
  'watch',
  'habit',
  'ritual',
  'area',
];
