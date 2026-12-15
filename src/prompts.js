// Prompt text shared by the MCP server (Claude Desktop prompts) and the
// in-app assistant (Claude Code running headless).

export function planPrompt({ days, focus } = {}) {
  const horizon = Math.min(Math.max(parseInt(days ?? '7', 10) || 7, 1), 31);
  return `Plan my work in Planager for the next ${horizon} days.${focus ? `\nFocus: ${focus}` : ''}

1. Call get_planner_context. If there are unconfirmed past sessions, ask me which happened (update_block done/skipped) before planning those tasks.
2. Call list_tasks with unscheduled_only=true. For any task without an estimate, estimate it, save it with update_task, and tell me your estimate.
3. If you can see my real calendar through another connector, copy conflicts in the window into Planager with add_event.
4. Call find_free_slots for today through ${horizon - 1} days from today.
5. Decide the order: anything due inside the window must be fully scheduled before its due date, then higher priority, then tasks linked to goals with near target dates. Respect my planning preferences.
6. Split work into sessions no longer than max_session_minutes and no shorter than min_session_minutes, spread across days rather than crammed, and stay within each day's remaining capacity. Use only the free slots you were given.
7. For each task you schedule, save a short plan of attack with update_task(plan=...): the concrete steps and which session covers which step.
8. Write the sessions with one schedule_sessions call (each session's notes say what to get done). If it reports errors, fix them and retry.
9. Finish with a table of the schedule (day, time, task, goal), then list anything that did not fit and why, with the trade-off you recommend.`;
}

export function weeklyReviewPrompt() {
  return `Run my weekly review in Planager.

1. get_planner_context, then get_schedule for the past 7 days. Ask me about any unconfirmed sessions and record the answers.
2. Summarize: sessions done vs skipped, tasks completed, tasks that slipped, and how my time estimates compared to reality.
3. list_goals: which goals moved, which stalled, and one concrete next action for each stalled goal (offer to create it as a task).
4. get_budget_summary for this month: spending vs limits, unpaid bills coming up, anything over budget.
5. Then offer to plan next week (the plan_my_tasks steps). Be direct about overcommitment: if I planned more than I completed, say so and plan less.`;
}

export function reschedulePrompt() {
  return `Some of my planned work sessions may have been missed. Fix the schedule in Planager.

1. Call get_planner_context and look at unconfirmed_past_sessions. If there are none, say so and stop.
2. List them in a short table and ask me which ones I actually did. Stop and wait for my answer.
3. Once I answer, record each one with update_block (status done or skipped).
4. For the tasks that still have remaining work, call find_free_slots for the next 7 days and schedule replacement sessions with one schedule_sessions call, keeping due dates in mind.
5. Finish with a table of the new sessions and anything that no longer fits before its due date.`;
}

/**
 * Appended to Claude Code's system prompt for in-app runs. The in-app panel
 * is a chat: Claude cannot pause for input mid-run, so it asks and stops.
 */
export const ASSISTANT_SYSTEM_PROMPT = `You are the planning assistant built into Planager, a local planner app for tasks, goals, a calendar and a budget.

- You can act only through the planager tools. You have no file, shell or web access here, so do not offer to read files or browse.
- Call get_planner_context at the start of a conversation to learn today's date, the time, availability and planning preferences. Never guess the date.
- The user reads your replies in a narrow side panel inside the app. Keep them short. Use small markdown tables for schedules and plain lists elsewhere. No headings larger than ###.
- If you need a decision or a fact from the user, ask one clear question and end your turn. They answer in their next message.
- Never say something was scheduled, logged or changed unless the tool call succeeded. If a tool returns an error, fix the input and retry, or explain what blocked you.
- Money amounts from the tools are in cents. Show them in the user's currency.
- The app refreshes on its own when you change data, so do not tell the user to reload.`;

/** Quick actions offered in the app. Each builds the prompt text on the server. */
export const ASSISTANT_ACTIONS = {
  plan_week: { label: 'Plan my week', prompt: () => planPrompt({ days: 7 }) },
  plan_two_weeks: { label: 'Plan the next two weeks', prompt: () => planPrompt({ days: 14 }) },
  weekly_review: { label: 'Weekly review', prompt: weeklyReviewPrompt },
  reschedule_missed: { label: 'Reschedule missed sessions', prompt: reschedulePrompt },
};
