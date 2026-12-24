import { AgentStudio } from '@/features/agents/studio/AgentStudio';

export default function Agents() {
  if (import.meta.env.VITE_DESKTOP !== 'true') {
    return (
      <div className="mx-auto max-w-xl px-6 py-16">
        <h1 className="font-display text-2xl text-ink-hi">Agent Studio on your Mac</h1>
        <p className="mt-3 text-sm text-ink-lo">
          Run Kimi, Claude Code, Codex, Gemini CLI, and OpenCode workers with isolated git worktrees
          and diff review inside the Brain macOS app.
        </p>
      </div>
    );
  }
  return <AgentStudio />;
}
